mod agent_actions;
mod backup_cancellation;
mod backup_file;
mod checkpoint;
mod cloud;
mod commands;
mod compare;
mod credentials;
mod db;
mod drivers;
mod error;
mod export;
mod mcp;
mod model;
mod query_cancellation;
mod restore_cancellation;
mod state;

use state::AppState;
use tauri::Emitter;

fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[allow(clippy::expect_used)]
pub fn run() {
    let app_state = AppState::new();

    let mcp_state = app_state.clone();
    tauri::async_runtime::spawn(async move {
        let port = match commands::settings::load_settings_internal().await {
            Ok(s) => s.mcp_port,
            Err(_) => 3456,
        };
        mcp::serve(mcp_state, port).await;
    });

    let context = app_context();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());

    if commands::app_lifecycle::has_updater_config(context.config()) {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    #[cfg(debug_assertions)]
    {
        builder = builder
            .plugin(tauri_plugin_wdio_webdriver::init())
            .plugin(tauri_plugin_wdio::init());
    }

    builder = builder.on_window_event(|window, event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if window.label() == "main" && !commands::app_lifecycle::is_exit_confirmed() {
                api.prevent_close();
                let _ = window.emit("request-exit-confirm", ());
            }
        }
    });

    let app = builder
        .manage(app_state.clone())
        .invoke_handler(tauri::generate_handler![
            commands::connection::save_connection,
            commands::connection::save_connection_with_status,
            commands::connection::load_saved_connections,
            commands::connection::load_saved_connections_with_status,
            commands::connection::delete_saved_connection,
            commands::connection::connect,
            commands::connection::test_connection,
            commands::connection::disconnect,
            commands::connection::list_connections,
            commands::connection::switch_mongo_db,
            commands::schema::list_databases,
            commands::schema::list_schemas,
            commands::schema::list_tables,
            commands::schema::list_table_listing,
            commands::schema::list_catalog,
            commands::schema::describe_table,
            commands::schema::describe_schema,
            commands::schema::list_indexes,
            commands::schema::list_foreign_keys,
            commands::schema::list_all_foreign_keys,
            commands::schema::load_er_layout,
            commands::schema::save_er_layout,
            commands::schema::open_er_popout_window,
            commands::schema::get_refactor_preview,
            commands::schema::execute_refactor,
            commands::schema::execute_schema_script,
            commands::schema::clear_table,
            commands::schema::drop_table,
            commands::compare_sync::compare_db_schemas,
            commands::compare_sync::generate_schema_sync_script,
            commands::compare_sync::compare_db_table_data,
            commands::compare_sync::generate_data_sync_script,
            commands::compare_sync::execute_sync_sql,
            commands::query::run_query,
            commands::query::run_console_query,
            commands::query::cancel_console_query,
            commands::query::run_read_only_query,
            commands::query::explain_query,
            commands::query::count_rows,
            commands::query::apply_batch_edits,
            commands::row_changes::preview_row_changes,
            commands::row_changes::apply_row_changes,
            commands::edit::insert_row,
            commands::edit::update_row,
            commands::edit::delete_row,
            commands::query::insert_document,
            commands::query::update_documents,
            commands::query::delete_documents,
            commands::query::replace_document,
            commands::query::query_collection,
            commands::query::count_documents,
            commands::settings::load_settings,
            commands::settings::save_settings,
            commands::settings::save_to_file,
            commands::ai::generate_sql,
            commands::ai::explain_sql,
            commands::ai::complete_sql,
            commands::ai::fix_sql_error,
            commands::ai::generate_filters,
            commands::ai::check_ollama,
            commands::ai::ai_arrange_er_layout,
            commands::ai::agent_chat,
            commands::ai::cancel_agent_chat,
            commands::ai::fetch_provider_models,
            commands::ai::test_ai_model_profile,
            commands::ai::open_agent_popout_window,
            commands::saved_queries::list_saved_queries,
            commands::saved_queries::create_saved_query,
            commands::saved_queries::update_saved_query,
            commands::saved_queries::delete_saved_query,
            commands::audit::get_audit_log,
            commands::audit::export_audit_log,
            mcp::approval::list_mcp_approvals,
            mcp::access_commands::get_mcp_connection_read_only,
            mcp::approval::resolve_mcp_approval,
            commands::backup_import::import_csv_data,
            commands::backup_import::import_json_data,
            commands::backup_import::create_database_backup,
            commands::backup_import::cancel_database_backup,
            commands::backup_import::start_database_backup,
            commands::backup_import::start_database_restore,
            commands::backup_import::cancel_database_restore,
            commands::backup_import::restore_database_backup,
            commands::backup_import::get_csv_headers,
            commands::backup_import::get_json_keys,
            commands::backup_import::get_csv_headers_from_string,
            commands::backup_import::get_json_keys_from_string,
            commands::backup_import::import_raw_csv_data,
            commands::backup_import::import_raw_json_data,
            commands::export::start_table_export,
            commands::export::cancel_export,
            commands::checkpoint::list_checkpoints,
            commands::checkpoint::add_checkpoint,
            commands::checkpoint::link_checkpoint,
            commands::checkpoint::update_checkpoint,
            commands::checkpoint::delete_checkpoint,
            commands::cloud_backup::save_s3_secret,
            commands::cloud_backup::has_s3_secret,
            commands::cloud_backup::test_s3_connection,
            commands::cloud_backup::list_s3_backups,
            commands::cloud_backup::new_s3_staging_path,
            commands::cloud_backup::start_s3_upload,
            commands::cloud_backup::start_s3_download,
            commands::cloud_backup::cancel_s3_transfer,
            commands::cloud_backup::delete_s3_backup,
            commands::cloud_backup::discard_staging_file,
            commands::mock::generate_mock_data,
            commands::app_lifecycle::is_updater_configured,
            commands::app_lifecycle::set_update_exit_bypass,
            commands::app_lifecycle::restart_app,
            commands::app_lifecycle::exit_app,
        ])
        .build(context)
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            if !commands::app_lifecycle::is_exit_confirmed() {
                api.prevent_exit();
                let _ = app_handle.emit("request-exit-confirm", ());
            }
        }
    });
}

#[cfg(test)]
mod capability_tests {
    #[test]
    fn agent_popout_can_listen_and_unlisten_without_granting_other_windows() {
        let mut context = super::app_context();
        let authority = context.runtime_authority_mut();
        for command in ["plugin:event|listen", "plugin:event|unlisten"] {
            assert!(authority
                .resolve_access(
                    command,
                    "agent-popout",
                    "agent-popout",
                    &tauri::ipc::Origin::Local
                )
                .is_some());
            assert!(authority
                .resolve_access(
                    command,
                    "unrelated",
                    "unrelated",
                    &tauri::ipc::Origin::Local
                )
                .is_none());
        }
    }
}
