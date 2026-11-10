use super::*;

// ── Query implementations ─────────────────────────────────────────────────────

pub(super) async fn tool_run_query(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let sql = args["sql"].as_str().ok_or("Missing sql")?;
    let namespace = extract_namespace(&args);

    ensure_connection_mcp_allowed(conn_id).await?;
    ensure_query_not_blacklisted(sql).await?;

    let is_read = request_driver(state, conn_id, authorization)?.is_read_only_query(sql);

    if is_read {
        check_query_permission(conn_id).await?;
    } else {
        ensure_authorized(authorization)?;
        check_write_permission(state, conn_id).await?;
    }

    let driver = request_driver(state, conn_id, authorization)?;
    let query = execute_classified_query(driver.as_ref(), namespace.as_deref(), sql, is_read);
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, query)
        .await
        .map_err(|_| format!("Query timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_mongo_query(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    check_query_permission(conn_id).await?;
    ensure_table_not_blacklisted(collection).await?;

    let filter_json = args
        .get("filter_json")
        .and_then(|v| v.as_str())
        .unwrap_or("{}");
    let project_json = args.get("projection_json").and_then(|v| v.as_str());
    let sort_json = args.get("sort_json").and_then(|v| v.as_str());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_i64())
        .unwrap_or(MCP_MAX_ROWS as i64)
        .min(MCP_MAX_ROWS as i64);
    let skip = args.get("skip").and_then(|v| v.as_u64()).unwrap_or(0);

    let driver = request_driver(state, conn_id, authorization)?;
    let result = tokio::time::timeout(
        MCP_QUERY_TIMEOUT,
        driver.query_collection_in(
            namespace.as_deref(),
            collection,
            filter_json,
            project_json,
            sort_json,
            None,
            true,
            limit,
            skip,
        ),
    )
    .await
    .map_err(|_| format!("Query timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
    .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_mongo_count(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    check_query_permission(conn_id).await?;
    ensure_table_not_blacklisted(collection).await?;

    let filter_json = args
        .get("filter_json")
        .and_then(|v| v.as_str())
        .unwrap_or("{}");

    let driver = request_driver(state, conn_id, authorization)?;
    let count = driver
        .count_documents_in(namespace.as_deref(), collection, filter_json)
        .await
        .map_err(|e| e.0)?;
    Ok(json!({ "collection": collection, "document_count": count }).to_string())
}

// ── SQL Mutation implementations ──────────────────────────────────────────────

pub(super) async fn tool_insert_row(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    let values_obj = args.get("values").ok_or("Missing values object")?;
    let values = serde_json::from_value(values_obj.clone())
        .map_err(|e| format!("Invalid values object: {e}"))?;

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = InsertRowInput {
        table: table.to_string(),
        namespace,
        values,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.insert_row(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_update_row(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    let pk_columns: Vec<String> = args
        .get("pk_columns")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid pk_columns array: {e}"))?
        .unwrap_or_default();
    let pk_values: Vec<Value> = args
        .get("pk_values")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid pk_values array: {e}"))?
        .unwrap_or_default();
    let (pk_column, pk_value) = if pk_columns.is_empty() && pk_values.is_empty() {
        let col = args["pk_column"]
            .as_str()
            .ok_or("Missing pk_column")?
            .to_string();
        let val = args.get("pk_value").cloned().ok_or("Missing pk_value")?;
        (col, val)
    } else {
        (
            args["pk_column"].as_str().unwrap_or_default().to_string(),
            args.get("pk_value").cloned().unwrap_or(Value::Null),
        )
    };
    let values_obj = args.get("values").ok_or("Missing values object")?;
    let values = serde_json::from_value(values_obj.clone())
        .map_err(|e| format!("Invalid values object: {e}"))?;

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = UpdateRowInput {
        table: table.to_string(),
        namespace,
        pk_column,
        pk_value,
        pk_columns,
        pk_values,
        values,
        expected: serde_json::Map::new(),
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.update_row(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_delete_row(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    let pk_columns: Vec<String> = args
        .get("pk_columns")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid pk_columns array: {e}"))?
        .unwrap_or_default();
    let pk_values: Vec<Value> = args
        .get("pk_values")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid pk_values array: {e}"))?
        .unwrap_or_default();
    let (pk_column, pk_value) = if pk_columns.is_empty() && pk_values.is_empty() {
        let col = args["pk_column"]
            .as_str()
            .ok_or("Missing pk_column")?
            .to_string();
        let val = args.get("pk_value").cloned().ok_or("Missing pk_value")?;
        (col, val)
    } else {
        (
            args["pk_column"].as_str().unwrap_or_default().to_string(),
            args.get("pk_value").cloned().unwrap_or(Value::Null),
        )
    };

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = DeleteRowInput {
        table: table.to_string(),
        namespace,
        pk_column,
        pk_value,
        pk_columns,
        pk_values,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.delete_row(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_apply_batch_edits(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);

    let updates: Vec<UpdateRowInput> = args
        .get("updates")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid updates array: {e}"))?
        .unwrap_or_default();
    let inserts: Vec<InsertRowInput> = args
        .get("inserts")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid inserts array: {e}"))?
        .unwrap_or_default();
    let deletes: Vec<DeleteRowInput> = args
        .get("deletes")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid deletes array: {e}"))?
        .unwrap_or_default();

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = BatchEditInput {
        table: table.to_string(),
        namespace,
        updates,
        inserts,
        deletes,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.apply_batch_edits(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

// ── MongoDB Mutation implementations ─────────────────────────────────────────

pub(super) async fn tool_mongo_insert_document(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let doc_obj = args.get("document").ok_or("Missing document object")?;
    let document = serde_json::from_value(doc_obj.clone())
        .map_err(|e| format!("Invalid document object: {e}"))?;

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(collection).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = InsertDocumentInput {
        collection: collection.to_string(),
        namespace,
        document,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.insert_document(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_mongo_update_documents(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let filter_obj = args.get("filter").ok_or("Missing filter object")?;
    let update_obj = args.get("update").ok_or("Missing update object")?;
    let filter = serde_json::from_value(filter_obj.clone())
        .map_err(|e| format!("Invalid filter object: {e}"))?;
    let update = serde_json::from_value(update_obj.clone())
        .map_err(|e| format!("Invalid update object: {e}"))?;
    let upsert = args.get("upsert").and_then(|v| v.as_bool());

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(collection).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = UpdateDocumentInput {
        collection: collection.to_string(),
        namespace,
        filter,
        update,
        upsert,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.update_documents(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_mongo_delete_documents(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let filter_obj = args.get("filter").ok_or("Missing filter object")?;
    let filter = serde_json::from_value(filter_obj.clone())
        .map_err(|e| format!("Invalid filter object: {e}"))?;

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(collection).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = DeleteDocumentInput {
        collection: collection.to_string(),
        namespace,
        filter,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.delete_documents(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) fn pipeline_has_write_stage(pipeline_json: &str) -> bool {
    if let Ok(Value::Array(stages)) = serde_json::from_str::<Value>(pipeline_json) {
        for stage in stages {
            if let Value::Object(map) = stage {
                if map.contains_key("$out") || map.contains_key("$merge") {
                    return true;
                }
            }
        }
        false
    } else {
        pipeline_json.contains("$out") || pipeline_json.contains("$merge")
    }
}

pub(super) async fn tool_mongo_aggregate(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let pipeline_json = args["pipeline_json"]
        .as_str()
        .ok_or("Missing pipeline_json")?;

    ensure_connection_mcp_allowed(conn_id).await?;
    check_query_permission(conn_id).await?;
    ensure_table_not_blacklisted(collection).await?;
    ensure_query_not_blacklisted(pipeline_json).await?;
    if pipeline_has_write_stage(pipeline_json) {
        ensure_authorized(authorization)?;
        check_write_permission(state, conn_id).await?;
    }

    let driver = request_driver(state, conn_id, authorization)?;
    let result = tokio::time::timeout(
        MCP_QUERY_TIMEOUT,
        driver.aggregate_in(namespace.as_deref(), collection, pipeline_json),
    )
    .await
    .map_err(|_| {
        format!(
            "Aggregation timed out after {}s",
            MCP_QUERY_TIMEOUT.as_secs()
        )
    })?
    .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_mongo_replace_document(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let filter_obj = args.get("filter").ok_or("Missing filter object")?;
    let replacement_obj = args
        .get("replacement")
        .ok_or("Missing replacement object")?;

    let filter = serde_json::from_value(filter_obj.clone())
        .map_err(|e| format!("Invalid filter object: {e}"))?;
    let replacement = serde_json::from_value(replacement_obj.clone())
        .map_err(|e| format!("Invalid replacement object: {e}"))?;
    let upsert = args.get("upsert").and_then(|v| v.as_bool());

    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;
    ensure_table_not_blacklisted(collection).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let input = ReplaceDocumentInput {
        collection: collection.to_string(),
        namespace,
        filter,
        replacement,
        upsert,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.replace_document(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_set_database(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let database = args["database"].as_str().ok_or("Missing database")?;

    ensure_connection_mcp_allowed(conn_id).await?;
    check_query_permission(conn_id).await?;

    let driver = request_driver(state, conn_id, authorization)?;
    driver.set_database(database).await.map_err(|e| e.0)?;

    Ok(json!({
        "conn_id": conn_id,
        "active_database": database,
        "status": "switched"
    })
    .to_string())
}

pub(super) async fn tool_redis_command(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let command = args["command"].as_str().ok_or("Missing command")?;
    let namespace = extract_namespace(&args);

    ensure_connection_mcp_allowed(conn_id).await?;
    ensure_query_not_blacklisted(command).await?;

    let is_read = crate::drivers::is_read_only_redis_command(command);
    if is_read {
        check_query_permission(conn_id).await?;
    } else {
        ensure_authorized(authorization)?;
        check_write_permission(state, conn_id).await?;
    }

    let driver = request_driver(state, conn_id, authorization)?;
    let query = execute_classified_query(driver.as_ref(), namespace.as_deref(), command, is_read);
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, query)
        .await
        .map_err(|_| format!("Command timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_explain_query(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let sql = args["sql"].as_str().ok_or("Missing sql")?;
    let namespace = extract_namespace(&args);
    let analyze = args
        .get("analyze")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    ensure_connection_mcp_allowed(conn_id).await?;
    check_query_permission(conn_id).await?;
    ensure_query_not_blacklisted(sql).await?;

    let driver = request_driver(state, conn_id, authorization)?;
    let plan = crate::agent_actions::explain::plan_explain(driver.as_ref(), sql, analyze)
        .map_err(|e| e.0)?;
    if plan.requires_write_permission() {
        ensure_authorized(authorization)?;
        check_write_permission(state, conn_id).await?;
    }

    let result = tokio::time::timeout(
        MCP_QUERY_TIMEOUT,
        execute_classified_query(
            driver.as_ref(),
            namespace.as_deref(),
            &plan.explain_sql,
            !plan.requires_write_permission(),
        ),
    )
    .await
    .map_err(|_| format!("Query timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
    .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

pub(super) async fn tool_create_checkpoint(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let name = args["name"].as_str().ok_or("Missing name")?;
    let note = args.get("note").and_then(|v| v.as_str()).unwrap_or("");
    let namespace = extract_namespace(&args);

    ensure_connection_mcp_allowed(conn_id).await?;
    ensure_authorized(authorization)?;
    check_write_permission(state, conn_id).await?;

    let root = crate::checkpoint::store::CheckpointStore::default_root().map_err(|e| e.0)?;
    let data_dir = root.join("data");
    std::fs::create_dir_all(&data_dir)
        .map_err(|e| format!("Failed to create checkpoint directory: {e}"))?;

    let timestamp = chrono::Utc::now().format("%Y%m%d_%H%M%S");
    let safe_conn = conn_id.replace(|c: char| !c.is_alphanumeric(), "_");
    let filename = format!("{}_{}.dump", safe_conn, timestamp);
    let file_path = data_dir.join(filename);

    let driver = request_driver(state, conn_id, authorization)?;
    crate::backup_file::write_backup(driver.as_ref(), namespace.as_deref(), &file_path)
        .await
        .map_err(|e| e.0)?;

    let store = crate::checkpoint::store::CheckpointStore::new(root);
    let engine = state.db_type(conn_id).unwrap_or_else(|_| "sql".to_string());
    let manifest_namespace = namespace
        .or_else(|| driver.current_namespace())
        .unwrap_or_else(|| "default".to_string());
    let manifest = crate::checkpoint::CheckpointManifest {
        id: uuid::Uuid::new_v4().to_string(),
        engine,
        namespace: manifest_namespace,
        name: name.to_string(),
        note: note.to_string(),
        file_path: file_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        remote_key: None,
        remote_bucket: None,
        linked: false,
        connection_id: conn_id.to_string(),
    };

    let saved = store.add(manifest).map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&saved).unwrap_or_default())
}

pub(super) async fn tool_list_checkpoints(
    args: Value,
    _state: &AppState,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    ensure_connection_mcp_allowed(conn_id).await?;
    check_schema_permission(conn_id).await?;

    let entries = crate::commands::checkpoint::list_checkpoints(conn_id.to_string(), None)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&entries).unwrap_or_default())
}

pub(super) async fn tool_list_saved_queries() -> Result<String, String> {
    let queries = crate::commands::saved_queries::list_saved_queries()
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&queries).unwrap_or_default())
}

pub(super) async fn tool_compare_schemas(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let source_id = args["source_conn_id"]
        .as_str()
        .ok_or("Missing source_conn_id")?;
    let target_id = args["target_conn_id"]
        .as_str()
        .ok_or("Missing target_conn_id")?;

    ensure_connection_mcp_allowed(source_id).await?;
    ensure_connection_mcp_allowed(target_id).await?;
    check_schema_permission(source_id).await?;
    check_schema_permission(target_id).await?;

    let source = request_driver(state, source_id, authorization)?;
    let target = request_driver(state, target_id, authorization)?;

    let source_engine = authorization
        .and_then(|context| context.engine(source_id))
        .ok_or("MCP source connection was not authorized")?
        .to_owned();
    let target_engine = authorization
        .and_then(|context| context.engine(target_id))
        .ok_or("MCP target connection was not authorized")?
        .to_owned();

    if source_engine != target_engine {
        return Err(format!(
            "Cannot compare schemas of different engine types: {source_engine} vs {target_engine}"
        ));
    }

    let blacklist = load_table_blacklist().await?;
    let source_namespace = args["source_namespace"]
        .as_str()
        .ok_or("Missing bound source namespace")?;
    let target_namespace = args["target_namespace"]
        .as_str()
        .ok_or("Missing bound target namespace")?;
    let mut source_schema = source
        .describe_schema_in(Some(source_namespace))
        .await
        .map_err(|e| e.0)?;
    let mut target_schema = target
        .describe_schema_in(Some(target_namespace))
        .await
        .map_err(|e| e.0)?;
    source_schema.retain(|t| !is_table_blacklisted(&blacklist, &t.table_name));
    target_schema.retain(|t| !is_table_blacklisted(&blacklist, &t.table_name));

    let diff = crate::compare::schema::compare_schemas(
        source_schema,
        target_schema,
        source_engine,
        target_engine,
    );

    let ddl = crate::compare::schema::generate_schema_ddl(
        &diff,
        &crate::model::SchemaSyncOptions::default(),
    );

    Ok(json!({
        "differences": diff,
        "sync_ddl": ddl,
    })
    .to_string())
}

// ── Shared Result Renderer ───────────────────────────────────────────────────

/// Compact JSON for MCP clients; rows beyond `max_rows` are dropped and flagged.
pub(super) fn render_query_result(result: &QueryResult, max_rows: usize) -> Result<String, String> {
    let total = result.rows.len();
    let shown = &result.rows[..total.min(max_rows)];
    let body = json!({
        "columns": result.columns,
        "rows": shown,
        "rows_affected": result.rows_affected,
        "row_count": total,
        "truncated": total > max_rows,
    });
    serde_json::to_string(&body).map_err(|e| format!("Failed to serialize query result: {e}"))
}
