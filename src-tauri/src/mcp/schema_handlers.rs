use super::*;

pub(super) async fn tool_list_databases(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    check_schema_permission(conn_id).await?;
    let driver = request_driver(state, conn_id, authorization)?;
    let dbs = driver.list_databases().await.map_err(|e| e.0)?;
    Ok(serde_json::to_string(&dbs).unwrap_or_default())
}

pub(super) async fn tool_list_schemas(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    let driver = request_driver(state, conn_id, authorization)?;
    let schemas = driver
        .list_schemas_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
    let names: Vec<&str> = schemas.iter().map(|s| s.name.as_str()).collect();
    Ok(serde_json::to_string(&names).unwrap_or_default())
}

pub(super) async fn tool_list_tables(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    let blacklist = load_table_blacklist().await?;
    let driver = request_driver(state, conn_id, authorization)?;
    let mut listing = driver
        .list_table_listing_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
    listing
        .tables
        .retain(|t| !is_table_blacklisted(&blacklist, &t.name));
    Ok(table_listing_json(&listing))
}

/// The plain name array, or an object with a note when the engine capped the list so the
/// caller does not treat a partial list as complete.
pub(super) fn table_listing_json(listing: &crate::model::TableListing) -> String {
    let names: Vec<&str> = listing.tables.iter().map(|t| t.name.as_str()).collect();
    let value = if listing.truncated {
        json!({
            "tables": names,
            "truncated": true,
            "note": format!("Only the first {} names are listed; more exist.", names.len()),
        })
    } else {
        json!(names)
    };
    value.to_string()
}

pub(super) async fn tool_describe_table(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = request_driver(state, conn_id, authorization)?;

    let columns = driver
        .describe_table_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    let cols: Vec<Value> = columns
        .into_iter()
        .map(|c| {
            json!({
                "name":     c.name,
                "type":     c.data_type,
                "nullable": c.nullable,
                "is_pk":    c.is_pk,
            })
        })
        .collect();

    Ok(serde_json::to_string_pretty(&cols).unwrap_or_default())
}

pub(super) async fn tool_describe_schema(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    let blacklist = load_table_blacklist().await?;
    let driver = request_driver(state, conn_id, authorization)?;
    let mut schema = driver
        .describe_schema_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
    schema.retain(|t| !is_table_blacklisted(&blacklist, &t.table_name));
    Ok(serde_json::to_string_pretty(&schema).unwrap_or_default())
}

pub(super) async fn tool_list_indexes(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = request_driver(state, conn_id, authorization)?;
    let indexes = driver
        .list_indexes_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&indexes).unwrap_or_default())
}

pub(super) async fn tool_list_foreign_keys(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let blacklist = load_table_blacklist().await?;
    let driver = request_driver(state, conn_id, authorization)?;
    let mut fks = driver
        .list_foreign_keys_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    fks.retain(|fk| !is_table_blacklisted(&blacklist, &fk.referenced_table));
    Ok(serde_json::to_string_pretty(&fks).unwrap_or_default())
}

pub(super) async fn tool_count_rows(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_query_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = request_driver(state, conn_id, authorization)?;
    let count = driver
        .count_rows_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    Ok(json!({ "table": table, "row_count": count }).to_string())
}
