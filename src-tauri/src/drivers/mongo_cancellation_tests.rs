#![allow(clippy::expect_used)]

use super::*;
use mongodb::bson::doc;

#[tokio::test]
#[ignore = "requires a disposable MongoDB in TOOLSQL_TEST_MONGO_URI"]
async fn cancellable_mql_matches_the_normal_path_when_not_stopped() {
    let uri = std::env::var("TOOLSQL_TEST_MONGO_URI").expect("test MongoDB URI");
    let options = crate::db::mongo_options(&uri).await.expect("options");
    let client = mongodb::Client::with_options(options.clone()).expect("client");
    let prefix = format!("ed_cancel_equiv_{}", uuid::Uuid::new_v4().simple());
    let normal_db = format!("{prefix}_normal");
    let cancel_db = format!("{prefix}_cancel");
    let driver = MongoDriver::with_cancellation_options(client.clone(), normal_db.clone(), options);
    let queries = [
        r#"db.createCollection("items")"#,
        r#"db.items.insertOne({"_id":1,"value":1})"#,
        r#"db.items.insertOne({"_id":2,"value":2})"#,
        r#"db.items.updateOne({"_id":1},{"$set":{"value":3}})"#,
        r#"db.items.updateMany({},{"$inc":{"value":1}})"#,
        r#"db.items.find({},{"_id":1,"value":1}).sort({"_id":1}).limit(2)"#,
        r#"SELECT * FROM "items" ORDER BY "value" DESC LIMIT 1"#,
        r#"db.items.countDocuments({"value":{"$gte":3}})"#,
        r#"db.items.deleteOne({"_id":1})"#,
        r#"db.items.deleteMany({})"#,
        r#"db.items.drop()"#,
    ];
    for query in queries {
        let normal = driver
            .run_query_in(Some(&normal_db), query)
            .await
            .expect(query);
        let (_sender, receiver) = tokio::sync::watch::channel(false);
        let cancellable = driver
            .run_cancellable_query_in(
                Some(&cancel_db),
                query,
                false,
                receiver,
                Arc::new(|error| panic!("{error}")),
            )
            .await
            .expect(query);
        assert_eq!(
            serde_json::to_value(normal).expect("normal result"),
            serde_json::to_value(cancellable).expect("cancellable result"),
            "{query}"
        );
    }
    client
        .database(&normal_db)
        .drop()
        .await
        .expect("cleanup normal");
    client
        .database(&cancel_db)
        .drop()
        .await
        .expect("cleanup cancellable");
}

#[tokio::test]
#[ignore = "requires disposable MongoDB with enableTestCommands=1 in TOOLSQL_TEST_MONGO_URI"]
async fn stop_interrupts_find_without_affecting_other_sessions() {
    let uri = std::env::var("TOOLSQL_TEST_MONGO_URI").expect("test MongoDB URI");
    let options = crate::db::mongo_options(&uri).await.expect("options");
    let client = mongodb::Client::with_options(options.clone()).expect("client");
    let db = format!("ed_cancel_{}", uuid::Uuid::new_v4().simple());
    let collection = client.database(&db).collection::<Document>("items");
    collection
        .insert_one(doc! { "value": 1 })
        .await
        .expect("insert");
    let driver = Arc::new(MongoDriver::with_cancellation_options(
        client.clone(),
        db.clone(),
        options,
    ));
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task_driver = driver.clone();
    let task = tokio::spawn(async move {
        task_driver
            .run_cancellable_query_in(
                None,
                r#"db.items.find({"$where":"sleep(15000); return true;"})"#,
                true,
                receiver,
                Arc::new(|error| panic!("{error}")),
            )
            .await
    });
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let current = client
                .database("admin")
                .run_command(doc! { "currentOp": 1, "$ownOps": true, "command.find": "items" })
                .await
                .expect("currentOp");
            if !current.get_array("inprog").expect("inprog").is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("query starts");
    sender.send(true).expect("request stop");
    let result = tokio::time::timeout(std::time::Duration::from_secs(8), task)
        .await
        .expect("query stops")
        .expect("join");
    assert!(result.is_err(), "query unexpectedly completed");
    assert_eq!(
        collection
            .count_documents(doc! {})
            .await
            .expect("other operation"),
        1
    );
    client
        .database("admin")
        .run_command(doc! {
            "configureFailPoint": "failCommand", "mode": { "times": 1 },
            "data": { "failCommands": ["update"], "blockConnection": true, "blockTimeMS": 2000 }
        })
        .await
        .expect("enable update failpoint (requires enableTestCommands=1)");
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task_driver = driver.clone();
    let task = tokio::spawn(async move {
        task_driver
            .run_cancellable_query_in(
                None,
                r#"db.items.updateMany({}, {"$set":{"value":2}})"#,
                false,
                receiver,
                Arc::new(|error| panic!("{error}")),
            )
            .await
    });
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let current = client
                .database("admin")
                .run_command(doc! { "currentOp": 1, "$ownOps": true, "command.update": "items" })
                .await
                .expect("currentOp");
            if !current.get_array("inprog").expect("inprog").is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("update starts");
    sender.send(true).expect("request stop");
    let result = tokio::time::timeout(std::time::Duration::from_secs(8), task)
        .await
        .expect("update stops")
        .expect("join");
    assert!(
        matches!(result, Err(error) if error.to_string().contains("changes may already have been applied"))
    );
    assert_eq!(
        collection
            .count_documents(doc! {})
            .await
            .expect("other operation"),
        1
    );
    client.database(&db).drop().await.expect("cleanup");
}

#[tokio::test]
#[ignore = "requires a disposable MongoDB in TOOLSQL_TEST_MONGO_URI"]
async fn refactor_renames_field_and_collection_on_both_paths() {
    let uri = std::env::var("TOOLSQL_TEST_MONGO_URI").expect("test MongoDB URI");
    let options = crate::db::mongo_options(&uri).await.expect("options");
    let client = mongodb::Client::with_options(options.clone()).expect("client");
    let db = format!("ed_refactor_{}", uuid::Uuid::new_v4().simple());
    let driver = MongoDriver::with_cancellation_options(client.clone(), db.clone(), options);
    client
        .database(&db)
        .collection::<Document>("audit.logs")
        .insert_one(doc! { "old": 1 })
        .await
        .expect("seed");

    let field = driver
        .get_refactor_preview("audit.logs", Some("old"), "new")
        .await
        .expect("field preview");
    driver
        .execute_schema_script_in(Some(&db), &field.generated_ddl)
        .await
        .expect("field rename");
    let renamed = client
        .database(&db)
        .collection::<Document>("audit.logs")
        .find_one(doc! {})
        .await
        .expect("find")
        .expect("document");
    assert_eq!(renamed.get_i32("new").expect("renamed field"), 1);
    assert!(renamed.get("old").is_none());

    let coll = driver
        .get_refactor_preview("audit.logs", None, "audit.archive")
        .await
        .expect("collection preview");
    driver
        .execute_schema_script_in(Some(&db), &coll.generated_ddl)
        .await
        .expect("collection rename");

    let (_sender, receiver) = tokio::sync::watch::channel(false);
    driver
        .run_cancellable_query_in(
            Some(&db),
            r#"db.getCollection("audit.archive").renameCollection("final")"#,
            false,
            receiver,
            Arc::new(|error| panic!("{error}")),
        )
        .await
        .expect("cancellable rename");
    let names = client
        .database(&db)
        .list_collection_names()
        .await
        .expect("list collections");
    assert_eq!(names, vec!["final".to_string()]);
    client.database(&db).drop().await.expect("cleanup");
}
