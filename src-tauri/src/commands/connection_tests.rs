use super::*;

fn test_config() -> ConnectionConfig {
    ConnectionConfig {
        id: "test-id-1".into(),
        name: "Test Connection".into(),
        db_type: "postgres".into(),
        host: "localhost".into(),
        port: 5432,
        database: "testdb".into(),
        username: "testuser".into(),
        password: "testpass".into(),
        connection_string: String::new(),
        ssh_tunnel: None,
        ssl: None,
        advanced: None,
        schema_filter: None,
        group: None,
    }
}

fn test_config2() -> ConnectionConfig {
    ConnectionConfig {
        id: "test-id-2".into(),
        name: "Test Connection 2".into(),
        db_type: "mysql".into(),
        host: "localhost".into(),
        port: 3306,
        database: "testdb2".into(),
        username: "testuser2".into(),
        password: "testpass2".into(),
        connection_string: String::new(),
        ssh_tunnel: None,
        ssl: None,
        advanced: None,
        schema_filter: None,
        group: None,
    }
}

#[test]
fn masks_database_and_ssh_secrets_without_changing_empty_fields() {
    let mut config = test_config();
    config.ssh_tunnel = Some(crate::model::SshTunnelConfig {
        password: Some("HEX:736563726574".into()),
        key_passphrase: Some("passphrase".into()),
        ..Default::default()
    });
    mask_connection_secrets(&mut config);
    let ssh = config.ssh_tunnel.unwrap();
    assert_eq!(config.password, "KEYCHAIN_STORED");
    assert_eq!(ssh.password.as_deref(), Some("KEYCHAIN_STORED"));
    assert_eq!(ssh.key_passphrase.as_deref(), Some("KEYCHAIN_STORED"));

    let mut empty = test_config();
    empty.password.clear();
    empty.ssh_tunnel = Some(Default::default());
    mask_connection_secrets(&mut empty);
    assert!(empty.password.is_empty());
    assert!(empty.ssh_tunnel.unwrap().password.is_none());
}

#[test]
fn legacy_connection_secret_decoding_rejects_invalid_data() {
    assert_eq!(decode_connection_secret("HEX:74657374").unwrap(), "test");
    assert!(decode_connection_secret("HEX:zz").is_err());
    assert!(decode_connection_secret("HEX:é").is_err());
}

#[test]
fn ignores_unused_legacy_mongodb_default_without_accessing_keychain() {
    for engine in ["postgres", "mysql"] {
        let mut config = test_config();
        config.db_type = engine.into();
        config.password.clear();
        config.connection_string = "mongodb://localhost:27017".into();
        let existing = config.clone();
        secure_connection(&mut config, Some(&existing), true, &|_| {
            Err(AppError::new("keychain unavailable"))
        })
        .unwrap();
        assert!(config.connection_string.is_empty());
    }
}

#[test]
fn sql_connections_do_not_resolve_an_unused_saved_uri() {
    for engine in ["postgres", "mysql"] {
        let mut config = test_config();
        config.db_type = engine.into();
        config.connection_string = "KEYCHAIN_STORED".into();
        resolve_connection_string(&mut config).unwrap();
        assert!(config.connection_string.is_empty());
    }
}

#[test]
fn stages_legacy_secrets_and_preserves_original_on_failure() {
    let mut original = test_config();
    original.db_type = "mongodb".into();
    original.password = "HEX:7465737470617373".into();
    original.connection_string = "mongodb://user:secret@host/db".into();
    let mut candidate = original.clone();
    let calls = std::cell::Cell::new(0);
    let fail_on_second = |_: &str| {
        calls.set(calls.get() + 1);
        if calls.get() == 2 {
            Err(AppError::new("keychain unavailable"))
        } else {
            Ok("KEYCHAIN_REF:00000000-0000-0000-0000-000000000001".into())
        }
    };
    assert!(secure_connection(&mut candidate, Some(&original), true, &fail_on_second).is_err());
    assert_eq!(original.password, "HEX:7465737470617373");
    assert_eq!(original.connection_string, "mongodb://user:secret@host/db");

    let store = |value: &str| Ok(format!("stored:{value}"));
    let mut migrated = original.clone();
    secure_connection(&mut migrated, Some(&original), true, &store).unwrap();
    assert_eq!(migrated.password, "stored:testpass");
    assert_eq!(
        migrated.connection_string,
        "stored:mongodb://user:secret@host/db"
    );
    assert_eq!(
        stage_secret_with("HEX:6162", None, false, &store).unwrap(),
        "stored:HEX:6162"
    );
}

#[test]
fn unused_legacy_uri_is_preserved_and_reported_until_keychain_recovers() {
    let mut original = test_config();
    original.password.clear();
    original.connection_string = "postgres://user:secret@host/db".into();
    let mut candidate = original.clone();
    let deferred = secure_connection(&mut candidate, Some(&original), true, &|_| {
        Err(AppError::new("keychain unavailable"))
    })
    .unwrap();
    assert!(deferred);
    assert_eq!(candidate.connection_string, original.connection_string);
    let persisted = serde_json::to_string(&candidate).unwrap();
    mask_connection_secrets(&mut candidate);
    assert_eq!(candidate.connection_string, "KEYCHAIN_STORED");
    assert!(!serde_json::to_string(&candidate)
        .unwrap()
        .contains("secret"));
    assert!(persisted.contains("secret"));

    let mut retry = original.clone();
    let deferred = secure_connection(&mut retry, Some(&original), true, &|_| {
        Ok("KEYCHAIN_REF:00000000-0000-0000-0000-000000000001".into())
    })
    .unwrap();
    assert!(!deferred);
    assert!(crate::credentials::is_reference(&retry.connection_string));
    assert!(!serde_json::to_string(&retry).unwrap().contains("secret"));
}

#[test]
fn unused_legacy_uri_can_be_preserved_while_saving_without_keychain() {
    for engine in ["postgres", "mysql"] {
        let mut previous = test_config();
        previous.db_type = engine.into();
        previous.password.clear();
        previous.connection_string = "postgres://user:secret@host/db".into();
        let mut edited = previous.clone();
        edited.connection_string = "KEYCHAIN_STORED".into();
        let deferred = secure_connection(&mut edited, Some(&previous), false, &|_| {
            Err(AppError::new("keychain unavailable"))
        })
        .unwrap();
        assert!(deferred);
        assert_eq!(edited.connection_string, previous.connection_string);
    }
}

#[test]
fn newly_supplied_unused_uri_is_not_written_unencrypted() {
    let mut config = test_config();
    config.password.clear();
    config.connection_string = "postgres://user:secret@host/db".into();
    assert!(secure_connection(&mut config, None, false, &|_| {
        Err(AppError::new("keychain unavailable"))
    })
    .is_err());
}

#[test]
fn invalid_unused_legacy_uri_is_preserved_and_reported() {
    let mut original = test_config();
    original.password.clear();
    original.connection_string = "HEX:invalid".into();
    let mut candidate = original.clone();
    let deferred = secure_connection(&mut candidate, Some(&original), true, &|_| {
        panic!("invalid legacy data must not reach the keychain")
    })
    .unwrap();
    assert!(deferred);
    assert_eq!(candidate.connection_string, "HEX:invalid");
}

#[tokio::test]
async fn save_load_delete() {
    // Use a test-specific directory in the project
    let test_dir = std::env::current_dir()
        .unwrap()
        .join("target")
        .join("test-connections");
    let test_path = test_dir.to_str().unwrap().to_string();

    // Clean up before test
    let _ = fs::remove_file(test_dir.join("connections.json"));

    // Set the environment variable to use the test directory
    std::env::set_var("TOOLSQL_TEST_CONFIG_DIR", &test_path);

    // Save a connection
    let mut config = test_config();
    config.password.clear();
    let saved = save_connection(config.clone())
        .await
        .expect("save should succeed");
    assert_eq!(saved.id, "test-id-1");
    assert!(saved.password.is_empty());

    // Load saved connections - should have the one we saved
    let loaded = load_saved_connections().await.expect("load should succeed");
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].id, "test-id-1");
    assert_eq!(loaded[0].name, "Test Connection");
    assert!(loaded[0].password.is_empty());
    save_connection(loaded[0].clone())
        .await
        .expect("save masked config");

    // Save another connection
    let mut config2 = test_config2();
    config2.password.clear();
    save_connection(config2.clone())
        .await
        .expect("save should succeed");

    // Load again - should have two connections
    let loaded = load_saved_connections().await.expect("load should succeed");
    assert_eq!(loaded.len(), 2);

    // Delete one connection
    delete_saved_connection("test-id-1".into())
        .await
        .expect("delete should succeed");

    // Load again - should have one connection left
    let loaded = load_saved_connections().await.expect("load should succeed");
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].id, "test-id-2");

    // Delete the other connection
    delete_saved_connection("test-id-2".into())
        .await
        .expect("delete should succeed");

    // Load again - should be empty
    let loaded = load_saved_connections().await.expect("load should succeed");
    assert_eq!(loaded.len(), 0);

    let mut legacy = test_config();
    legacy.password = "HEX:7465737470617373".into();
    fs::write(
        test_dir.join("connections.json"),
        serde_json::to_string(&vec![legacy]).unwrap(),
    )
    .unwrap();
    let guard = crate::credentials::lock_config().unwrap();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (result_tx, result_rx) = std::sync::mpsc::channel();
    let reader = std::thread::spawn(move || {
        started_tx.send(()).unwrap();
        result_tx
            .send(retrieve_secret("test-id-1", "KEYCHAIN_STORED"))
            .unwrap();
    });
    started_rx.recv().unwrap();
    assert!(result_rx
        .recv_timeout(std::time::Duration::from_millis(50))
        .is_err());
    drop(guard);
    assert_eq!(result_rx.recv().unwrap().unwrap(), "testpass");
    reader.join().unwrap();

    // Clean up
    let _ = fs::remove_file(test_dir.join("connections.json"));
    std::env::remove_var("TOOLSQL_TEST_CONFIG_DIR");
}

#[test]
fn test_legacy_connection_deserialization() {
    let legacy_json = r#"[
            {
                "id": "legacy-id",
                "name": "Legacy DB",
                "db_type": "postgres",
                "host": "localhost",
                "port": 5432,
                "database": "mydb",
                "username": "postgres",
                "password": "secret"
            }
        ]"#;

    let parsed: Result<Vec<ConnectionConfig>, _> = serde_json::from_str(legacy_json);
    assert!(
        parsed.is_ok(),
        "Legacy payload without new fields must parse successfully"
    );
    let list = parsed.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, "legacy-id");
    assert!(list[0].ssh_tunnel.is_none());
    assert!(list[0].ssl.is_none());
    assert!(list[0].advanced.is_none());
    assert!(list[0].schema_filter.is_none());
}

#[test]
fn test_rewrite_uri_host_port_for_ssh_tunnel() {
    assert_eq!(
        rewrite_uri_host_port(
            "mongodb://user:pass@mongo.internal:27017/mydb?authSource=admin",
            "127.0.0.1",
            54321
        ),
        "mongodb://user:pass@127.0.0.1:54321/mydb?authSource=admin"
    );
    assert_eq!(
        rewrite_uri_host_port("mongodb://mongo.internal/mydb", "127.0.0.1", 54321),
        "mongodb://127.0.0.1:54321/mydb"
    );
    assert_eq!(
        rewrite_uri_host_port("redis://:secret@redis.internal:6379/0", "127.0.0.1", 55000),
        "redis://:secret@127.0.0.1:55000/0"
    );
    assert_eq!(
        rewrite_uri_host_port("redis://redis.internal:6379", "127.0.0.1", 55000),
        "redis://127.0.0.1:55000"
    );
    assert_eq!(
        extract_uri_host_port("mongodb://[2001:db8::1]:27017/mydb", 27017),
        Some(("2001:db8::1".to_string(), 27017))
    );
    assert_eq!(
        extract_uri_host_port("redis://[::1]/0", 6379),
        Some(("::1".to_string(), 6379))
    );
}
