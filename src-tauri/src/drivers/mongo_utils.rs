use crate::error::AppError;
use crate::model::QueryResult;
use mongodb::bson::{Bson, Document};
use serde_json::{json, Map, Value};

/// Convert serde_json::Value to Bson
pub fn json_to_bson(value: &Value) -> Bson {
    match value {
        Value::Null => Bson::Null,
        Value::Bool(b) => Bson::Boolean(*b),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Bson::Int64(i)
            } else if let Some(f) = n.as_f64() {
                Bson::Double(f)
            } else {
                Bson::Double(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => Bson::String(s.clone()),
        Value::Array(arr) => {
            let elements: Vec<Bson> = arr.iter().map(json_to_bson).collect();
            Bson::Array(elements)
        }
        Value::Object(map) => {
            // Check for MongoDB Extended JSON constructs
            if map.len() == 1 {
                if let Some(Value::String(oid_str)) = map.get("$oid") {
                    if let Ok(oid) = mongodb::bson::oid::ObjectId::parse_str(oid_str) {
                        return Bson::ObjectId(oid);
                    }
                }
                if let Some(Value::String(date_str)) = map.get("$date") {
                    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(date_str) {
                        return Bson::DateTime(mongodb::bson::DateTime::from_system_time(
                            dt.into(),
                        ));
                    }
                    if let Ok(dt) =
                        chrono::DateTime::parse_from_str(date_str, "%Y-%m-%dT%H:%M:%S%.fZ")
                    {
                        return Bson::DateTime(mongodb::bson::DateTime::from_system_time(
                            dt.into(),
                        ));
                    }
                }
                if let Some(Value::String(long_str)) = map.get("$numberLong") {
                    if let Ok(val) = long_str.parse::<i64>() {
                        return Bson::Int64(val);
                    }
                }
                if let Some(Value::String(int_str)) = map.get("$numberInt") {
                    if let Ok(val) = int_str.parse::<i32>() {
                        return Bson::Int32(val);
                    }
                }
                if let Some(Value::String(double_str)) = map.get("$numberDouble") {
                    if let Ok(val) = double_str.parse::<f64>() {
                        return Bson::Double(val);
                    }
                }
                if let Some(Value::String(dec_str)) = map.get("$numberDecimal") {
                    if let Ok(val) =
                        <mongodb::bson::Decimal128 as std::str::FromStr>::from_str(dec_str)
                    {
                        return Bson::Decimal128(val);
                    }
                }
                if let Some(Value::String(uuid_str)) = map.get("$uuid") {
                    if let Ok(uuid) = uuid::Uuid::parse_str(uuid_str) {
                        return Bson::Binary(mongodb::bson::Binary {
                            subtype: mongodb::bson::spec::BinarySubtype::Uuid,
                            bytes: uuid.as_bytes().to_vec(),
                        });
                    }
                }
            } else if map.len() == 2 {
                if let (Some(Value::String(pat)), Some(Value::String(opts))) =
                    (map.get("$regex"), map.get("$options"))
                {
                    return Bson::RegularExpression(mongodb::bson::Regex {
                        pattern: pat.clone(),
                        options: opts.clone(),
                    });
                }
            }

            let doc: Document = map
                .iter()
                .map(|(k, v)| (k.clone(), json_to_bson(v)))
                .collect();
            Bson::Document(doc)
        }
    }
}

/// Grid rows carry `_id` as the hex string form of an ObjectId
/// (see docs_to_result). Convert it back so PK filters actually match.
/// Collections whose `_id` is a genuine 24-hex *string* lose to the
/// ObjectId interpretation — the overwhelmingly common case wins.
pub fn coerce_pk_bson(pk_column: &str, value: Bson) -> Bson {
    if pk_column == "_id" {
        if let Bson::String(s) = &value {
            if let Ok(oid) = mongodb::bson::oid::ObjectId::parse_str(s) {
                return Bson::ObjectId(oid);
            }
        }
    }
    value
}

/// Convert serde_json::Map to Bson Document
pub fn json_map_to_doc(map: &Map<String, Value>) -> Result<Document, AppError> {
    let mut doc = Document::new();
    for (key, value) in map {
        let bson_val = json_to_bson(value);
        let coerced = if key == "_id" {
            coerce_pk_bson(key, bson_val)
        } else {
            bson_val
        };
        doc.insert(key.clone(), coerced);
    }
    Ok(doc)
}

pub fn bson_to_json(bson: &Bson) -> Value {
    match bson {
        Bson::Null => Value::Null,
        Bson::Boolean(b) => Value::Bool(*b),
        Bson::Int32(n) => json!(n),
        Bson::Int64(n) => json!(n),
        Bson::Double(f) => json!(f),
        Bson::String(s) => Value::String(s.clone()),
        Bson::ObjectId(oid) => Value::String(oid.to_hex()),
        Bson::DateTime(dt) => Value::String(dt.to_string()),
        Bson::Array(arr) => {
            let elements: Vec<Value> = arr.iter().map(bson_to_json).collect();
            Value::Array(elements)
        }
        Bson::Document(doc) => {
            let mut map = serde_json::Map::new();
            for (k, v) in doc {
                map.insert(k.clone(), bson_to_json(v));
            }
            Value::Object(map)
        }
        other => Value::String(other.to_string()),
    }
}

/// Convert fetched documents into a QueryResult (columns = union of field
/// names across docs, `_id` first; Bson maps recursively to JSON).
pub fn docs_to_result(all_docs: Vec<Document>) -> QueryResult {
    if all_docs.is_empty() {
        return QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: None,
            execution_log: None,
        };
    }

    let mut field_set: std::collections::LinkedList<String> = std::collections::LinkedList::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    // _id always first
    if seen.insert("_id".to_string()) {
        field_set.push_back("_id".to_string());
    }
    for doc in &all_docs {
        for key in doc.keys() {
            if key != "_id" && seen.insert(key.to_string()) {
                field_set.push_back(key.to_string());
            }
        }
    }
    let columns: Vec<String> = field_set.into_iter().collect();

    let rows = all_docs
        .iter()
        .map(|doc| {
            columns
                .iter()
                .map(|col| doc.get(col.as_str()).map_or(Value::Null, bson_to_json))
                .collect()
        })
        .collect();

    QueryResult {
        columns,
        rows,
        rows_affected: None,
        execution_log: None,
    }
}

/// Parse a simple SELECT generated by loadTableData:
/// SELECT * FROM "col" [WHERE ...] [ORDER BY "f" ASC|DESC] LIMIT n OFFSET n
pub struct ParsedMongo {
    pub collection: String,
    pub limit: u32,
    pub skip: u32,
    pub sort_field: Option<String>,
    pub sort_asc: bool,
}

pub fn parse_mongo_select(sql: &str) -> Option<ParsedMongo> {
    let upper = sql.to_uppercase();
    // Collection name after FROM
    let from_idx = upper.find("FROM ")? + 5;
    let after_from = sql[from_idx..].trim();
    let collection = if let Some(stripped) = after_from.strip_prefix('"') {
        let end = stripped.find('"')?;
        stripped[..end].to_string()
    } else {
        after_from.split_whitespace().next()?.to_string()
    };

    // LIMIT
    let limit = upper
        .find("LIMIT ")
        .map(|pos| {
            sql[pos + 6..]
                .split_whitespace()
                .next()
                .and_then(|s| s.parse().ok())
                .unwrap_or(50)
        })
        .unwrap_or(50);

    // OFFSET
    let skip = upper
        .find("OFFSET ")
        .map(|pos| {
            sql[pos + 7..]
                .split_whitespace()
                .next()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
        })
        .unwrap_or(0);

    // ORDER BY
    let (sort_field, sort_asc) = if let Some(pos) = upper.find("ORDER BY ") {
        let after = sql[pos + 9..].trim();
        let field = if let Some(stripped) = after.strip_prefix('"') {
            stripped.find('"').map(|end| stripped[..end].to_string())
        } else {
            None
        };
        let asc = !upper.contains(" DESC");
        (field, asc)
    } else {
        (None, true)
    };

    Some(ParsedMongo {
        collection,
        limit,
        skip,
        sort_field,
        sort_asc,
    })
}

/// Cap applied to console MQL find() queries that don't specify .limit(n).
pub const DEFAULT_MQL_LIMIT: i64 = 100;

/// Default page size for grid/SELECT reads when no positive limit is given.
pub const DEFAULT_COLLECTION_PAGE_LIMIT: i64 = 50;

/// Hard cap on documents returned by a single find(). MongoDB treats `limit(0)`
/// as "no limit", so non-positive values fall back to `default` instead.
pub const MAX_FIND_LIMIT: i64 = 5000;

/// Clamp a user-supplied find() limit into `1..=MAX_FIND_LIMIT`.
#[must_use]
pub fn clamp_find_limit(limit: i64, default: i64) -> i64 {
    if limit <= 0 {
        default
    } else {
        limit.min(MAX_FIND_LIMIT)
    }
}

/// One parsed call in a `db.<coll>.method(args).method(args)` chain.
pub struct MqlCall {
    pub method: String,
    pub args: String, // raw text between the parens
}

/// A supported MongoDB console operation.
#[derive(Debug)]
pub enum MqlOp {
    Find {
        collection: String,
        filter: Document,
        projection: Option<Document>,
        sort: Option<Document>,
        limit: i64,
        skip: u64,
    },
    Count {
        collection: String,
        filter: Document,
    },
    Insert {
        collection: String,
        document: Document,
    },
    CreateCollection {
        collection: String,
    },
    DropCollection {
        collection: String,
    },
    UpdateOne {
        collection: String,
        filter: Document,
        update: Document,
    },
    UpdateMany {
        collection: String,
        filter: Document,
        update: Document,
    },
    DeleteOne {
        collection: String,
        filter: Document,
    },
    DeleteMany {
        collection: String,
        filter: Document,
    },
}

/// Extract the contents of a balanced `(...)` that `s` starts with.
/// Returns (inner, rest_after_closing_paren). Respects strings and nesting.
pub fn extract_parens(s: &str) -> Option<(String, &str)> {
    let bytes = s.as_bytes();
    if bytes.first() != Some(&b'(') {
        return None;
    }
    let mut depth: i32 = 0;
    let mut in_str: Option<u8> = None;
    let mut escaped = false;
    for (i, &b) in bytes.iter().enumerate() {
        if let Some(q) = in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                in_str = None;
            }
            continue;
        }
        match b {
            b'"' | b'\'' => in_str = Some(b),
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => {
                depth -= 1;
                if depth == 0 && b == b')' {
                    return Some((s[1..i].trim().to_string(), &s[i + 1..]));
                }
                if depth < 0 {
                    return None;
                }
            }
            _ => {}
        }
    }
    None
}

/// Parse `db.<collection>.method(args)[.method(args)...]` (trailing `;` ok).
pub fn parse_mql_chain(input: &str) -> Option<(String, Vec<MqlCall>)> {
    let s = input.trim().trim_end_matches(';').trim();
    let rest = s.strip_prefix("db.")?;
    let first_paren = rest.find('(')?;
    let dot = rest[..first_paren].rfind('.')?;
    let collection = rest[..dot].trim().to_string();
    if collection.is_empty() {
        return None;
    }
    let mut rest = &rest[dot + 1..];
    let mut calls = Vec::new();
    loop {
        let paren = rest.find('(')?;
        let method = rest[..paren].trim().to_string();
        if method.is_empty() || !method.chars().all(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        let (args, after) = extract_parens(&rest[paren..])?;
        calls.push(MqlCall { method, args });
        let after = after.trim_start();
        if after.is_empty() {
            break;
        }
        rest = after.strip_prefix('.')?;
    }
    Some((collection, calls))
}

/// Split `find(filter, projection)` args at top-level commas only.
pub fn split_top_level_comma(s: &str) -> Vec<String> {
    let bytes = s.as_bytes();
    let mut depth: i32 = 0;
    let mut in_str: Option<u8> = None;
    let mut escaped = false;
    let mut parts = Vec::new();
    let mut start = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        if let Some(q) = in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                in_str = None;
            }
            continue;
        }
        match b {
            b'"' | b'\'' => in_str = Some(b),
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => depth -= 1,
            b',' if depth == 0 => {
                parts.push(s[start..i].trim().to_string());
                start = i + 1;
            }
            _ => {}
        }
    }
    parts.push(s[start..].trim().to_string());
    parts
}

/// Parse a JSON object argument ("" -> empty doc). Strict JSON: keys must be
/// double-quoted; the error message says so.
pub fn parse_json_doc(raw: &str) -> Result<Document, AppError> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(Document::new());
    }
    let value: Value = serde_json::from_str(raw).map_err(|e| {
        AppError::new(format!(
            "Invalid JSON in MongoDB query (keys and strings must be double-quoted): {e}"
        ))
    })?;
    match value {
        Value::Object(map) => json_map_to_doc(&map),
        _ => Err(AppError::new(
            "MongoDB query argument must be a JSON object",
        )),
    }
}

/// Parse a JSON array of documents for aggregation pipeline.
pub fn parse_json_docs_array(raw: &str) -> Result<Vec<Document>, AppError> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let value: Value = serde_json::from_str(raw).map_err(|e| {
        AppError::new(format!(
            "Invalid JSON in MongoDB aggregation pipeline (must be valid JSON array): {e}"
        ))
    })?;
    match value {
        Value::Array(arr) => {
            let mut docs = Vec::new();
            for item in arr {
                match item {
                    Value::Object(map) => docs.push(json_map_to_doc(&map)?),
                    _ => {
                        return Err(AppError::new(
                            "Each stage in MongoDB aggregation pipeline must be a JSON object",
                        ))
                    }
                }
            }
            Ok(docs)
        }
        Value::Object(map) => Ok(vec![json_map_to_doc(&map)?]),
        _ => Err(AppError::new(
            "MongoDB aggregation pipeline must be a JSON array of objects",
        )),
    }
}

pub fn parse_mql(input: &str) -> Result<MqlOp, AppError> {
    let unsupported = || {
        AppError::new(
            "Unsupported MongoDB query. Supported: db.<collection>.find({filter}, {projection}?)\
         .sort({...})?.limit(n)?.skip(n)? and db.<collection>.countDocuments({filter}?)",
        )
    };
    let s = input.trim().trim_end_matches(';').trim();
    if let Some(after) = s.strip_prefix("db.createCollection") {
        let (args, rem) = extract_parens(after.trim_start()).ok_or_else(unsupported)?;
        if !rem.trim().is_empty() {
            return Err(unsupported());
        }
        let coll: String = serde_json::from_str(&args).map_err(|e| {
            AppError::new(format!(
                "db.createCollection expects a double-quoted string: {e}"
            ))
        })?;
        if coll.trim().is_empty() {
            return Err(AppError::new("Collection name cannot be empty"));
        }
        return Ok(MqlOp::CreateCollection { collection: coll });
    }

    let (collection, calls) = parse_mql_chain(input).ok_or_else(unsupported)?;
    let first = calls.first().ok_or_else(unsupported)?;

    match first.method.as_str() {
        "createCollection" => {
            if calls.len() > 1 {
                return Err(unsupported());
            }
            Ok(MqlOp::CreateCollection { collection })
        }
        "drop" => {
            if calls.len() > 1 {
                return Err(unsupported());
            }
            Ok(MqlOp::DropCollection { collection })
        }
        "insert" | "insertOne" => {
            if calls.len() > 1 {
                return Err(unsupported());
            }
            let doc = parse_json_doc(&first.args)?;
            Ok(MqlOp::Insert {
                collection,
                document: doc,
            })
        }
        "updateOne" | "updateMany" => {
            if calls.len() > 1 {
                return Err(unsupported());
            }
            let parts = split_top_level_comma(&first.args);
            if parts.len() < 2 {
                return Err(AppError::new(
                    "updateOne/updateMany requires (filter, update) JSON objects",
                ));
            }
            let filter = parse_json_doc(&parts[0])?;
            let update = parse_json_doc(&parts[1])?;
            if first.method == "updateOne" {
                Ok(MqlOp::UpdateOne {
                    collection,
                    filter,
                    update,
                })
            } else {
                Ok(MqlOp::UpdateMany {
                    collection,
                    filter,
                    update,
                })
            }
        }
        "deleteOne" | "deleteMany" => {
            if calls.len() > 1 {
                return Err(unsupported());
            }
            let filter = parse_json_doc(&first.args)?;
            if first.method == "deleteOne" {
                Ok(MqlOp::DeleteOne { collection, filter })
            } else {
                Ok(MqlOp::DeleteMany { collection, filter })
            }
        }
        "countDocuments" | "count" => {
            if calls.len() > 1 {
                return Err(unsupported());
            }
            Ok(MqlOp::Count {
                collection,
                filter: parse_json_doc(&first.args)?,
            })
        }
        "find" | "findOne" => {
            let parts = split_top_level_comma(&first.args);
            if parts.len() > 2 {
                return Err(unsupported());
            }
            let filter = parse_json_doc(&parts[0])?;
            let projection = match parts.get(1) {
                Some(p) if !p.is_empty() => Some(parse_json_doc(p)?),
                _ => None,
            };
            let mut sort = None;
            let mut limit = if first.method == "findOne" {
                1
            } else {
                DEFAULT_MQL_LIMIT
            };
            let mut skip = 0u64;
            for call in &calls[1..] {
                match call.method.as_str() {
                    "sort" => sort = Some(parse_json_doc(&call.args)?),
                    "limit" => {
                        limit = call
                            .args
                            .trim()
                            .parse::<i64>()
                            .map_err(|_| AppError::new("limit(n) expects an integer"))?
                    }
                    "skip" => {
                        skip = call
                            .args
                            .trim()
                            .parse::<u64>()
                            .map_err(|_| AppError::new("skip(n) expects an integer"))?
                    }
                    _ => return Err(unsupported()),
                }
            }
            Ok(MqlOp::Find {
                collection,
                filter,
                projection,
                sort,
                limit: clamp_find_limit(limit, DEFAULT_MQL_LIMIT),
                skip,
            })
        }
        _ => Err(unsupported()),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use mongodb::bson::Bson;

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
        let op =
            parse_mql(r#"db.users.insert({"name": "Alice", "age": 30})"#).expect("parse failed");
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
}
