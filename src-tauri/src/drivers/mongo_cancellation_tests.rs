#![allow(clippy::expect_used)]

use super::*;
use mongodb::bson::doc;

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
