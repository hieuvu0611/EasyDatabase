use super::*;
use mongodb::bson::Bson;
use serde_json::json;

#[test]
fn coerces_hex_id_string_to_object_id() {
    let coerced = coerce_pk_bson("_id", Bson::String("507f1f77bcf86cd799439011".into()));
    assert!(matches!(coerced, Bson::ObjectId(_)));
    // non-hex strings and non-_id columns pass through untouched
    assert!(matches!(
        coerce_pk_bson("_id", Bson::String("abc".into())),
        Bson::String(_)
    ));
    assert!(matches!(
        coerce_pk_bson("email", Bson::String("507f1f77bcf86cd799439011".into())),
        Bson::String(_)
    ));
}

#[test]
fn parses_plain_find() {
    let op = parse_mql(r#"db.users.find({})"#).expect("parse failed");
    match op {
        MqlOp::Find {
            collection,
            filter,
            limit,
            skip,
            ..
        } => {
            assert_eq!(collection, "users");
            assert!(filter.is_empty());
            assert_eq!(limit, DEFAULT_MQL_LIMIT);
            assert_eq!(skip, 0);
        }
        _ => panic!("expected Find"),
    }
}

#[test]
fn parses_find_with_filter_sort_limit_skip() {
    let op = parse_mql(r#"db.orders.find({"status": "paid", "total": {"$gt": 10}}).sort({"created_at": -1}).limit(20).skip(40);"#)
            .expect("parse failed");
    match op {
        MqlOp::Find {
            collection,
            filter,
            sort,
            limit,
            skip,
            ..
        } => {
            assert_eq!(collection, "orders");
            assert_eq!(filter.get_str("status").unwrap(), "paid");
            assert!(sort.is_some());
            assert_eq!(limit, 20);
            assert_eq!(skip, 40);
        }
        _ => panic!("expected Find"),
    }
}

#[test]
fn parses_find_with_projection() {
    let op = parse_mql(r#"db.users.find({"age": {"$gte": 18}}, {"name": 1, "email": 1})"#)
        .expect("parse failed");
    match op {
        MqlOp::Find { projection, .. } => assert!(projection.is_some()),
        _ => panic!("expected Find"),
    }
}

#[test]
fn find_one_defaults_to_limit_1() {
    let op = parse_mql(r#"db.users.findOne({"email": "a@b.c"})"#).expect("parse failed");
    match op {
        MqlOp::Find { limit, .. } => assert_eq!(limit, 1),
        _ => panic!("expected Find"),
    }
}

#[test]
fn parses_insert() {
    let op = parse_mql(r#"db.users.insert({"name": "Alice", "age": 30})"#).expect("parse failed");
    match op {
        MqlOp::Insert {
            collection,
            document,
        } => {
            assert_eq!(collection, "users");
            assert_eq!(document.get_str("name").unwrap(), "Alice");
            assert_eq!(document.get_i64("age").unwrap(), 30);
        }
        _ => panic!("expected Insert"),
    }
}

#[test]
fn parses_insert_many_and_array_insert() {
    let op = parse_mql(
        r#"db.users.insertMany([{"name": "Alice"}, {"name": "Bob"}], {"ordered": false})"#,
    )
    .expect("parse insertMany failed");
    match op {
        MqlOp::InsertMany {
            collection,
            documents,
        } => {
            assert_eq!(collection, "users");
            assert_eq!(documents.len(), 2);
            assert_eq!(documents[0].get_str("name").unwrap(), "Alice");
            assert_eq!(documents[1].get_str("name").unwrap(), "Bob");
        }
        _ => panic!("expected InsertMany"),
    }

    let op_arr = parse_mql(r#"db.getCollection("audit.logs").insert([{"event": "login"}])"#)
        .expect("parse array insert failed");
    match op_arr {
        MqlOp::InsertMany {
            collection,
            documents,
        } => {
            assert_eq!(collection, "audit.logs");
            assert_eq!(documents.len(), 1);
            assert_eq!(documents[0].get_str("event").unwrap(), "login");
        }
        _ => panic!("expected InsertMany"),
    }
}

#[test]
fn format_mongo_dump_insert_round_trips_extjson_and_escapes_collection() {
    use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime};
    let oid = ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
    let dt = BsonDateTime::parse_rfc3339_str("2026-07-09T18:00:00Z").unwrap();
    let doc =
        doc! { "_id": oid, "created_at": dt, "i32_val": 5_i32, "i64_val": 5_i64, "name": "Alice" };

    let simple = format_mongo_dump_insert("users", &doc);
    assert!(simple.starts_with("db.users.insert("));
    match parse_mql(simple.trim()).expect("simple dump insert must parse") {
        MqlOp::Insert {
            collection,
            document,
        } => {
            assert_eq!(collection, "users");
            assert_eq!(document.get_object_id("_id").unwrap(), oid);
            assert_eq!(document.get_datetime("created_at").unwrap(), &dt);
            assert_eq!(document.get("i32_val"), Some(&Bson::Int32(5)));
            assert_eq!(document.get("i64_val"), Some(&Bson::Int64(5)));
        }
        _ => panic!("expected Insert"),
    }

    let dotted = format_mongo_dump_insert("audit.logs-2026", &doc);
    assert!(dotted.starts_with(r#"db.getCollection("audit.logs-2026").insert("#));
    match parse_mql(dotted.trim()).expect("escaped dump insert must parse") {
        MqlOp::Insert {
            collection,
            document,
        } => {
            assert_eq!(collection, "audit.logs-2026");
            assert_eq!(document.get_object_id("_id").unwrap(), oid);
        }
        _ => panic!("expected Insert"),
    }
}

#[test]
fn parses_count_documents() {
    let op = parse_mql(r#"db.users.countDocuments({"active": true})"#).expect("parse failed");
    match op {
        MqlOp::Count { collection, filter } => {
            assert_eq!(collection, "users");
            assert!(filter.get_bool("active").unwrap());
        }
        _ => panic!("expected Count"),
    }
}

#[test]
fn parses_rename_collection_with_escaped_names() {
    let op = parse_mql(r#"db.getCollection("audit.logs").renameCollection("audit \"old\"");"#)
        .expect("parse failed");
    match op {
        MqlOp::RenameCollection {
            collection,
            new_name,
        } => {
            assert_eq!(collection, "audit.logs");
            assert_eq!(new_name, "audit \"old\"");
        }
        _ => panic!("expected RenameCollection"),
    }
    assert!(parse_mql(r#"db.users.renameCollection(people)"#).is_err());
    assert!(parse_mql(r#"db.users.renameCollection("")"#).is_err());
}

#[test]
fn refactor_mql_round_trips_through_parser() {
    let field = parse_mql(&refactor_mql(
        "audit.logs",
        Some("old \"name\""),
        "new.name",
    ))
    .expect("field rename must parse");
    match field {
        MqlOp::UpdateMany {
            collection,
            filter,
            update,
        } => {
            assert_eq!(collection, "audit.logs");
            assert!(filter.is_empty());
            let rename = update.get_document("$rename").unwrap();
            assert_eq!(rename.get_str("old \"name\"").unwrap(), "new.name");
        }
        _ => panic!("expected UpdateMany"),
    }
    let coll = parse_mql(&refactor_mql("users", None, "people")).expect("rename must parse");
    assert!(matches!(
        coll,
        MqlOp::RenameCollection { ref collection, ref new_name }
            if collection == "users" && new_name == "people"
    ));
}

#[test]
fn rename_collection_command_targets_same_database() {
    let cmd = rename_collection_command("app", "users", "people");
    assert_eq!(cmd.get_str("renameCollection").unwrap(), "app.users");
    assert_eq!(cmd.get_str("to").unwrap(), "app.people");
}

#[test]
fn rejects_unquoted_keys_with_clear_message() {
    let err = parse_mql(r#"db.users.find({name: "x"})"#).unwrap_err();
    assert!(err.0.contains("double-quoted"));
}

#[test]
fn rejects_unsupported_method() {
    assert!(parse_mql(r#"db.users.mapReduce()"#).is_err());
    assert!(parse_mql(r#"SELECT 1"#).is_err());
}

#[test]
fn parses_sync_mutations_create_drop_update_delete() {
    assert!(matches!(
        parse_mql(r#"db.createCollection("users");"#).unwrap(),
        MqlOp::CreateCollection { ref collection } if collection == "users"
    ));
    assert!(matches!(
        parse_mql(r#"db.users.drop();"#).unwrap(),
        MqlOp::DropCollection { ref collection } if collection == "users"
    ));
    assert!(matches!(
        parse_mql(r#"db.users.updateOne({"_id": 1}, {"$set": {"name": "Alice"}});"#).unwrap(),
        MqlOp::UpdateOne { ref collection, .. } if collection == "users"
    ));
    assert!(matches!(
        parse_mql(r#"db.users.deleteOne({"_id": 1});"#).unwrap(),
        MqlOp::DeleteOne { ref collection, .. } if collection == "users"
    ));
    assert!(matches!(
        parse_mql(r#"db.getCollection("audit.logs").drop();"#).unwrap(),
        MqlOp::DropCollection { ref collection } if collection == "audit.logs"
    ));
    assert!(matches!(
        parse_mql(r#"db.getCollection("evil\").drop(); db.users").drop();"#).unwrap(),
        MqlOp::DropCollection { ref collection } if collection == "evil\").drop(); db.users"
    ));
    assert!(matches!(
        parse_mql(r#"db.getCollection("users").createIndex({"email": 1}, {"name": "idx_email", "unique": true});"#).unwrap(),
        MqlOp::CreateIndex { ref collection, ref name, unique: true, .. }
            if collection == "users" && name.as_deref() == Some("idx_email")
    ));
    assert!(matches!(
        parse_mql(r#"db.getCollection("users").dropIndex("idx_email");"#).unwrap(),
        MqlOp::DropIndex { ref collection, ref name }
            if collection == "users" && name == "idx_email"
    ));
}

#[test]
fn handles_strings_containing_braces_and_parens() {
    let op = parse_mql(r#"db.users.find({"note": "weird ) } value"})"#).expect("parse failed");
    match op {
        MqlOp::Find { filter, .. } => {
            assert_eq!(filter.get_str("note").unwrap(), "weird ) } value")
        }
        _ => panic!("expected Find"),
    }
}

#[test]
#[allow(clippy::approx_constant)]
fn parses_extended_json_correctly() {
    let raw = r#"{"_id": {"$oid": "507f1f77bcf86cd799439011"}, "date": {"$date": "2026-07-09T18:00:00Z"}, "long": {"$numberLong": "1234567890"}, "int": {"$numberInt": "42"}, "double": {"$numberDouble": "3.14159"}, "regex": {"$regex": "abc", "$options": "i"}}"#;
    let doc = parse_json_doc(raw).expect("parse failed");

    assert!(matches!(doc.get("_id").unwrap(), Bson::ObjectId(_)));
    assert!(matches!(doc.get("date").unwrap(), Bson::DateTime(_)));
    assert_eq!(doc.get_i64("long").unwrap(), 1234567890);
    assert_eq!(doc.get_i32("int").unwrap(), 42);
    assert_eq!(doc.get_f64("double").unwrap(), 3.14159);

    if let Bson::RegularExpression(regex) = doc.get("regex").unwrap() {
        assert_eq!(regex.pattern, "abc");
        assert_eq!(regex.options, "i");
    } else {
        panic!("expected RegularExpression");
    }
}

#[test]
fn clamp_find_limit_defaults_non_positive_and_caps_large() {
    assert_eq!(clamp_find_limit(0, DEFAULT_MQL_LIMIT), DEFAULT_MQL_LIMIT);
    assert_eq!(
        clamp_find_limit(-5, DEFAULT_COLLECTION_PAGE_LIMIT),
        DEFAULT_COLLECTION_PAGE_LIMIT
    );
    assert_eq!(clamp_find_limit(20, DEFAULT_MQL_LIMIT), 20);
    assert_eq!(
        clamp_find_limit(MAX_FIND_LIMIT, DEFAULT_MQL_LIMIT),
        MAX_FIND_LIMIT
    );
    assert_eq!(
        clamp_find_limit(1_000_000, DEFAULT_MQL_LIMIT),
        MAX_FIND_LIMIT
    );
}

#[test]
fn parse_mql_clamps_zero_negative_and_huge_limits() {
    let cases = [
        ("db.users.find({}).limit(0)", DEFAULT_MQL_LIMIT),
        ("db.users.find({}).limit(-3)", DEFAULT_MQL_LIMIT),
        ("db.users.find({}).limit(999999)", MAX_FIND_LIMIT),
    ];
    for (input, expected) in cases {
        match parse_mql(input).expect("parse failed") {
            MqlOp::Find { limit, .. } => assert_eq!(limit, expected, "input: {input}"),
            _ => panic!("expected Find for {input}"),
        }
    }
}

#[test]
fn docs_to_result_aligns_cells_with_union_columns() {
    use mongodb::bson::doc;
    let docs = vec![doc! { "_id": 1, "a": "x" }, doc! { "_id": 2, "b": true }];

    let res = docs_to_result(docs);

    assert_eq!(res.columns, vec!["_id", "a", "b"]);
    assert_eq!(
        res.rows,
        vec![
            vec![json!(1), json!("x"), Value::Null],
            vec![json!(2), Value::Null, json!(true)],
        ]
    );
}
