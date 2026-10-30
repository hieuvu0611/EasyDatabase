use crate::error::AppError;
use crate::model::QueryResult;
use mongodb::bson::{
    oid::ObjectId, spec::BinarySubtype, Binary, Bson, DateTime as BsonDateTime, Decimal128,
    Document, JavaScriptCodeWithScope, Regex as BsonRegex, Timestamp,
};
use serde_json::{json, Map, Number, Value};
use std::str::FromStr;

/// Maximum integer magnitude representable without precision loss in IEEE-754 double (`2^53 - 1`).
pub const MAX_JS_SAFE_INT: i64 = 9_007_199_254_740_991;

const BASE64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(char::from(BASE64_TABLE[((triple >> 18) & 0x3f) as usize]));
        out.push(char::from(BASE64_TABLE[((triple >> 12) & 0x3f) as usize]));
        if chunk.len() > 1 {
            out.push(char::from(BASE64_TABLE[((triple >> 6) & 0x3f) as usize]));
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(char::from(BASE64_TABLE[(triple & 0x3f) as usize]));
        } else {
            out.push('=');
        }
    }
    out
}

fn base64_decode_char(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

fn base64_decode(input: &str) -> Result<Vec<u8>, AppError> {
    let filtered: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if filtered.is_empty() {
        return Ok(Vec::new());
    }
    if filtered.len() % 4 != 0 {
        return Err(AppError::new("Invalid base64 length in $binary value"));
    }
    let mut out = Vec::with_capacity((filtered.len() / 4) * 3);
    for chunk in filtered.chunks_exact(4) {
        let c0 = base64_decode_char(chunk[0])
            .ok_or_else(|| AppError::new("Invalid base64 character in $binary value"))?;
        let c1 = base64_decode_char(chunk[1])
            .ok_or_else(|| AppError::new("Invalid base64 character in $binary value"))?;
        let c2 = if chunk[2] == b'=' {
            0
        } else {
            base64_decode_char(chunk[2])
                .ok_or_else(|| AppError::new("Invalid base64 character in $binary value"))?
        };
        let c3 = if chunk[3] == b'=' {
            0
        } else {
            base64_decode_char(chunk[3])
                .ok_or_else(|| AppError::new("Invalid base64 character in $binary value"))?
        };
        let triple =
            (u32::from(c0) << 18) | (u32::from(c1) << 12) | (u32::from(c2) << 6) | u32::from(c3);
        out.push(((triple >> 16) & 0xff) as u8);
        if chunk[2] != b'=' {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if chunk[3] != b'=' {
            out.push((triple & 0xff) as u8);
        }
    }
    Ok(out)
}

fn format_bson_double(f: f64) -> String {
    if f.is_nan() {
        "NaN".to_string()
    } else if f == f64::INFINITY {
        "Infinity".to_string()
    } else if f == f64::NEG_INFINITY {
        "-Infinity".to_string()
    } else if f == 0.0 && f.is_sign_negative() {
        "-0.0".to_string()
    } else {
        format!("{f:?}")
    }
}

fn parse_bson_double_value(val: &Value) -> Result<f64, AppError> {
    match val {
        Value::Number(n) => n
            .as_f64()
            .ok_or_else(|| AppError::new(format!("Invalid $numberDouble value: {val}"))),
        Value::String(s) => match s.trim() {
            "Infinity" | "+Infinity" | "inf" | "+inf" => Ok(f64::INFINITY),
            "-Infinity" | "-inf" => Ok(f64::NEG_INFINITY),
            "NaN" | "nan" => Ok(f64::NAN),
            other => other
                .parse::<f64>()
                .map_err(|_| AppError::new(format!("Invalid $numberDouble value: {s}"))),
        },
        _ => Err(AppError::new(format!("Invalid $numberDouble value: {val}"))),
    }
}

fn parse_bson_i64_value(val: &Value, tag: &str) -> Result<i64, AppError> {
    match val {
        Value::Number(n) => n
            .as_i64()
            .ok_or_else(|| AppError::new(format!("Invalid {tag} value: {val}"))),
        Value::String(s) => s
            .trim()
            .parse::<i64>()
            .map_err(|_| AppError::new(format!("Invalid {tag} value: {s}"))),
        _ => Err(AppError::new(format!("Invalid {tag} value: {val}"))),
    }
}

fn parse_bson_u32_value(val: &Value, tag: &str) -> Result<u32, AppError> {
    match val {
        Value::Number(n) => n
            .as_u64()
            .and_then(|u| u32::try_from(u).ok())
            .ok_or_else(|| AppError::new(format!("Invalid {tag} value: {val}"))),
        Value::String(s) => s
            .trim()
            .parse::<u32>()
            .map_err(|_| AppError::new(format!("Invalid {tag} value: {s}"))),
        _ => Err(AppError::new(format!("Invalid {tag} value: {val}"))),
    }
}

fn parse_bson_date_value(val: &Value) -> Result<BsonDateTime, AppError> {
    match val {
        Value::String(date_str) => {
            let trimmed = date_str.trim();
            if let Ok(dt) = BsonDateTime::parse_rfc3339_str(trimmed) {
                return Ok(dt);
            }
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                return Ok(BsonDateTime::from_millis(dt.timestamp_millis()));
            }
            if let Ok(dt) = chrono::DateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S%.fZ") {
                return Ok(BsonDateTime::from_millis(dt.timestamp_millis()));
            }
            if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S%.f")
            {
                return Ok(BsonDateTime::from_millis(ndt.and_utc().timestamp_millis()));
            }
            if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f")
            {
                return Ok(BsonDateTime::from_millis(ndt.and_utc().timestamp_millis()));
            }
            if let Ok(nd) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
                    return Ok(BsonDateTime::from_millis(ndt.and_utc().timestamp_millis()));
                }
            }
            if let Ok(ms) = trimmed.parse::<i64>() {
                return Ok(BsonDateTime::from_millis(ms));
            }
            Err(AppError::new(format!("Invalid $date value: {date_str}")))
        }
        Value::Number(n) => {
            let ms = n
                .as_i64()
                .ok_or_else(|| AppError::new(format!("Invalid $date value: {val}")))?;
            Ok(BsonDateTime::from_millis(ms))
        }
        Value::Object(inner) if inner.len() == 1 && inner.contains_key("$numberLong") => {
            let ms = parse_bson_i64_value(
                inner.get("$numberLong").unwrap_or(&Value::Null),
                "$date.$numberLong",
            )?;
            Ok(BsonDateTime::from_millis(ms))
        }
        _ => Err(AppError::new(format!("Invalid $date value: {val}"))),
    }
}

fn parse_binary_subtype(val: Option<&Value>) -> Result<BinarySubtype, AppError> {
    let Some(v) = val else {
        return Ok(BinarySubtype::Generic);
    };
    match v {
        Value::String(s) => {
            let trimmed = s.trim().trim_start_matches("0x").trim_start_matches("0X");
            let byte = u8::from_str_radix(trimmed, 16)
                .map_err(|_| AppError::new(format!("Invalid $binary subType: {s}")))?;
            Ok(BinarySubtype::from(byte))
        }
        Value::Number(n) => {
            let byte = n
                .as_u64()
                .and_then(|u| u8::try_from(u).ok())
                .ok_or_else(|| AppError::new(format!("Invalid $binary subType: {v}")))?;
            Ok(BinarySubtype::from(byte))
        }
        _ => Err(AppError::new(format!("Invalid $binary subType: {v}"))),
    }
}

fn parse_bson_binary_value(val: &Value, legacy_type: Option<&Value>) -> Result<Binary, AppError> {
    match val {
        Value::Object(obj) => {
            let b64 = obj.get("base64").and_then(Value::as_str).ok_or_else(|| {
                AppError::new("$binary object must include string field `base64`")
            })?;
            let subtype = parse_binary_subtype(obj.get("subType").or_else(|| obj.get("subtype")))?;
            let bytes = base64_decode(b64)?;
            Ok(Binary { subtype, bytes })
        }
        Value::String(b64) => {
            let subtype = parse_binary_subtype(legacy_type)?;
            let bytes = base64_decode(b64)?;
            Ok(Binary { subtype, bytes })
        }
        _ => Err(AppError::new(format!("Invalid $binary value: {val}"))),
    }
}

/// Convert `serde_json::Value` to `Bson`, validating Extended JSON type wrappers.
pub fn try_json_to_bson(value: &Value) -> Result<Bson, AppError> {
    match value {
        Value::Null => Ok(Bson::Null),
        Value::Bool(b) => Ok(Bson::Boolean(*b)),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(Bson::Int64(i))
            } else if let Some(u) = n.as_u64() {
                if let Ok(i) = i64::try_from(u) {
                    Ok(Bson::Int64(i))
                } else {
                    Ok(Bson::Double(u as f64))
                }
            } else if let Some(f) = n.as_f64() {
                Ok(Bson::Double(f))
            } else {
                Err(AppError::new(format!("Unsupported JSON number: {n}")))
            }
        }
        Value::String(s) => Ok(Bson::String(s.clone())),
        Value::Array(arr) => {
            let mut elements = Vec::with_capacity(arr.len());
            for item in arr {
                elements.push(try_json_to_bson(item)?);
            }
            Ok(Bson::Array(elements))
        }
        Value::Object(map) => {
            if map.len() == 1 {
                if let Some(oid_val) = map.get("$oid") {
                    let oid_str = oid_val
                        .as_str()
                        .ok_or_else(|| AppError::new(format!("Invalid $oid value: {oid_val}")))?;
                    let oid = ObjectId::parse_str(oid_str.trim()).map_err(|_| {
                        AppError::new(format!("Invalid $oid hex string: {oid_str}"))
                    })?;
                    return Ok(Bson::ObjectId(oid));
                }
                if let Some(date_val) = map.get("$date") {
                    return parse_bson_date_value(date_val).map(Bson::DateTime);
                }
                if let Some(long_val) = map.get("$numberLong") {
                    return parse_bson_i64_value(long_val, "$numberLong").map(Bson::Int64);
                }
                if let Some(int_val) = map.get("$numberInt") {
                    let i64_val = parse_bson_i64_value(int_val, "$numberInt")?;
                    let i32_val = i32::try_from(i64_val).map_err(|_| {
                        AppError::new(format!("$numberInt out of 32-bit range: {i64_val}"))
                    })?;
                    return Ok(Bson::Int32(i32_val));
                }
                if let Some(double_val) = map.get("$numberDouble") {
                    return parse_bson_double_value(double_val).map(Bson::Double);
                }
                if let Some(dec_val) = map.get("$numberDecimal") {
                    let dec_str = match dec_val {
                        Value::String(s) => s.trim().to_string(),
                        Value::Number(n) => n.to_string(),
                        _ => {
                            return Err(AppError::new(format!(
                                "Invalid $numberDecimal value: {dec_val}"
                            )))
                        }
                    };
                    let dec = Decimal128::from_str(&dec_str).map_err(|_| {
                        AppError::new(format!("Invalid $numberDecimal value: {dec_str}"))
                    })?;
                    return Ok(Bson::Decimal128(dec));
                }
                if let Some(uuid_val) = map.get("$uuid") {
                    let uuid_str = uuid_val
                        .as_str()
                        .ok_or_else(|| AppError::new(format!("Invalid $uuid value: {uuid_val}")))?;
                    let parsed = uuid::Uuid::parse_str(uuid_str.trim())
                        .map_err(|_| AppError::new(format!("Invalid $uuid string: {uuid_str}")))?;
                    return Ok(Bson::Binary(Binary {
                        subtype: BinarySubtype::Uuid,
                        bytes: parsed.as_bytes().to_vec(),
                    }));
                }
                if let Some(bin_val) = map.get("$binary") {
                    return parse_bson_binary_value(bin_val, None).map(Bson::Binary);
                }
                if let Some(ts_val) = map.get("$timestamp") {
                    let obj = ts_val.as_object().ok_or_else(|| {
                        AppError::new(format!("Invalid $timestamp value: {ts_val}"))
                    })?;
                    let time =
                        parse_bson_u32_value(obj.get("t").unwrap_or(&Value::Null), "$timestamp.t")?;
                    let increment =
                        parse_bson_u32_value(obj.get("i").unwrap_or(&Value::Null), "$timestamp.i")?;
                    return Ok(Bson::Timestamp(Timestamp { time, increment }));
                }
                if let Some(re_val) = map.get("$regularExpression") {
                    let obj = re_val.as_object().ok_or_else(|| {
                        AppError::new(format!("Invalid $regularExpression value: {re_val}"))
                    })?;
                    let pattern = obj
                        .get("pattern")
                        .and_then(Value::as_str)
                        .ok_or_else(|| {
                            AppError::new("$regularExpression requires string `pattern`")
                        })?
                        .to_string();
                    let options = obj
                        .get("options")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    return Ok(Bson::RegularExpression(BsonRegex { pattern, options }));
                }
                if let Some(pat_val) = map.get("$regex") {
                    if let Some(pat) = pat_val.as_str() {
                        return Ok(Bson::RegularExpression(BsonRegex {
                            pattern: pat.to_string(),
                            options: String::new(),
                        }));
                    }
                }
                if let Some(min_val) = map.get("$minKey") {
                    if min_val == &json!(1) || min_val == &Value::Bool(true) {
                        return Ok(Bson::MinKey);
                    }
                    return Err(AppError::new(format!("Invalid $minKey value: {min_val}")));
                }
                if let Some(max_val) = map.get("$maxKey") {
                    if max_val == &json!(1) || max_val == &Value::Bool(true) {
                        return Ok(Bson::MaxKey);
                    }
                    return Err(AppError::new(format!("Invalid $maxKey value: {max_val}")));
                }
                if let Some(undef_val) = map.get("$undefined") {
                    if undef_val == &Value::Bool(true) || undef_val == &json!(1) {
                        return Ok(Bson::Undefined);
                    }
                    return Err(AppError::new(format!(
                        "Invalid $undefined value: {undef_val}"
                    )));
                }
                if let Some(sym_val) = map.get("$symbol") {
                    let sym = sym_val.as_str().ok_or_else(|| {
                        AppError::new(format!("Invalid $symbol value: {sym_val}"))
                    })?;
                    return Ok(Bson::Symbol(sym.to_string()));
                }
                if let Some(code_val) = map.get("$code") {
                    let code = code_val
                        .as_str()
                        .ok_or_else(|| AppError::new(format!("Invalid $code value: {code_val}")))?;
                    return Ok(Bson::JavaScriptCode(code.to_string()));
                }
                if map.contains_key("$dbPointer") {
                    if let Ok(bson) = Bson::try_from(Value::Object(map.clone())) {
                        return Ok(bson);
                    }
                }
            } else if map.len() == 2 {
                if let (Some(pat_val), Some(opts_val)) = (map.get("$regex"), map.get("$options")) {
                    let pattern = pat_val.as_str().ok_or_else(|| {
                        AppError::new(format!("Invalid $regex pattern: {pat_val}"))
                    })?;
                    let options = opts_val.as_str().ok_or_else(|| {
                        AppError::new(format!("Invalid $options value: {opts_val}"))
                    })?;
                    return Ok(Bson::RegularExpression(BsonRegex {
                        pattern: pattern.to_string(),
                        options: options.to_string(),
                    }));
                }
                if let (Some(code_val), Some(scope_val)) = (map.get("$code"), map.get("$scope")) {
                    let code = code_val
                        .as_str()
                        .ok_or_else(|| AppError::new(format!("Invalid $code value: {code_val}")))?;
                    let scope_map = scope_val.as_object().ok_or_else(|| {
                        AppError::new(format!("Invalid $scope document: {scope_val}"))
                    })?;
                    let scope = json_map_to_doc(scope_map)?;
                    return Ok(Bson::JavaScriptCodeWithScope(JavaScriptCodeWithScope {
                        code: code.to_string(),
                        scope,
                    }));
                }
                if let (Some(bin_val), Some(type_val)) = (map.get("$binary"), map.get("$type")) {
                    return parse_bson_binary_value(bin_val, Some(type_val)).map(Bson::Binary);
                }
            }

            let mut doc = Document::new();
            for (k, v) in map {
                doc.insert(k.clone(), try_json_to_bson(v)?);
            }
            Ok(Bson::Document(doc))
        }
    }
}

/// Convert a `_id` value to `Bson::ObjectId` when given as a 24-hex string, while preserving
/// already-typed `ObjectId`, `Int32`, `Int64`, `Binary` (UUID), `Document`, or non-hex string PKs.
pub fn coerce_pk_bson(pk_column: &str, value: Bson) -> Bson {
    if pk_column == "_id" {
        if let Bson::String(s) = &value {
            if s.len() == 24 {
                if let Ok(oid) = ObjectId::parse_str(s) {
                    return Bson::ObjectId(oid);
                }
            }
        }
    }
    value
}

/// Convert a `serde_json::Map` to a BSON `Document`, validating Extended JSON types.
pub fn json_map_to_doc(map: &Map<String, Value>) -> Result<Document, AppError> {
    let mut doc = Document::new();
    for (key, value) in map {
        let bson_val = try_json_to_bson(value)?;
        let coerced = if key == "_id" {
            coerce_pk_bson(key, bson_val)
        } else {
            bson_val
        };
        doc.insert(key.clone(), coerced);
    }
    Ok(doc)
}

fn bson_id_equivalent(a: &Bson, b: &Bson) -> bool {
    if a == b {
        return true;
    }
    match (a, b) {
        (Bson::Int32(x), Bson::Int64(y)) | (Bson::Int64(y), Bson::Int32(x)) => i64::from(*x) == *y,
        (Bson::ObjectId(oid), Bson::String(s)) | (Bson::String(s), Bson::ObjectId(oid)) => {
            ObjectId::parse_str(s).is_ok_and(|parsed| parsed == *oid)
        }
        _ => false,
    }
}

/// When replacing an existing document (`!upsert`), MongoDB forbids altering `_id` — including
/// changing its BSON numeric type (`Int32(1)` vs `Int64(1)`). If `replacement` carries the same
/// `_id` as `filter`, removing `_id` from `replacement` lets MongoDB preserve the stored `_id`
/// and its exact BSON type.
pub fn strip_matching_id_for_replace(filter: &Document, replacement: &mut Document, upsert: bool) {
    if upsert {
        return;
    }
    if let (Some(f_id), Some(r_id)) = (filter.get("_id"), replacement.get("_id")) {
        if bson_id_equivalent(f_id, r_id) {
            replacement.remove("_id");
        }
    }
}

/// Serialize a `Bson` value into JSON / MongoDB Extended JSON v2 so that every BSON type
/// round-trips through `try_json_to_bson` without degrading to `Bson::String` or losing precision.
pub fn bson_to_json(bson: &Bson) -> Value {
    match bson {
        Bson::Null => Value::Null,
        Bson::Boolean(b) => Value::Bool(*b),
        Bson::Int32(n) => json!(*n),
        Bson::Int64(n) => {
            if (-MAX_JS_SAFE_INT..=MAX_JS_SAFE_INT).contains(n) {
                json!(*n)
            } else {
                json!({ "$numberLong": n.to_string() })
            }
        }
        Bson::Double(f) => {
            if f.is_finite() && f.fract() != 0.0 {
                Number::from_f64(*f).map_or_else(
                    || json!({ "$numberDouble": format_bson_double(*f) }),
                    Value::Number,
                )
            } else {
                json!({ "$numberDouble": format_bson_double(*f) })
            }
        }
        Bson::String(s) => Value::String(s.clone()),
        Bson::Array(arr) => Value::Array(arr.iter().map(bson_to_json).collect()),
        Bson::Document(doc) => {
            let mut map = Map::new();
            for (k, v) in doc {
                map.insert(k.clone(), bson_to_json(v));
            }
            Value::Object(map)
        }
        Bson::ObjectId(oid) => json!({ "$oid": oid.to_hex() }),
        Bson::DateTime(dt) => match dt.try_to_rfc3339_string() {
            Ok(iso) => json!({ "$date": iso }),
            Err(_) => json!({ "$date": { "$numberLong": dt.timestamp_millis().to_string() } }),
        },
        Bson::Decimal128(dec) => json!({ "$numberDecimal": dec.to_string() }),
        Bson::Binary(bin) => {
            if matches!(bin.subtype, BinarySubtype::Uuid) && bin.bytes.len() == 16 {
                if let Ok(u) = uuid::Uuid::from_slice(&bin.bytes) {
                    return json!({ "$uuid": u.to_string() });
                }
            }
            let sub_hex = format!("{:02x}", u8::from(bin.subtype));
            json!({
                "$binary": {
                    "base64": base64_encode(&bin.bytes),
                    "subType": sub_hex,
                }
            })
        }
        Bson::RegularExpression(re) => json!({
            "$regex": re.pattern.clone(),
            "$options": re.options.clone(),
        }),
        Bson::Timestamp(ts) => json!({
            "$timestamp": {
                "t": ts.time,
                "i": ts.increment,
            }
        }),
        Bson::MinKey => json!({ "$minKey": 1 }),
        Bson::MaxKey => json!({ "$maxKey": 1 }),
        Bson::Undefined => json!({ "$undefined": true }),
        Bson::Symbol(sym) => json!({ "$symbol": sym.clone() }),
        Bson::JavaScriptCode(code) => json!({ "$code": code.clone() }),
        Bson::JavaScriptCodeWithScope(cws) => json!({
            "$code": cws.code.clone(),
            "$scope": bson_to_json(&Bson::Document(cws.scope.clone())),
        }),
        Bson::DbPointer(dbp) => Bson::DbPointer(dbp.clone()).into_relaxed_extjson(),
    }
}

/// Convert fetched documents into a `QueryResult` (columns = union of field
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

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::approx_constant)]
mod tests {
    use super::*;
    use mongodb::bson::doc;

    fn assert_round_trip(original: Bson) {
        let json_val = bson_to_json(&original);
        let round_tripped = try_json_to_bson(&json_val)
            .unwrap_or_else(|e| panic!("failed to round-trip {original:?} via {json_val}: {e}"));
        assert_eq!(round_tripped, original, "json representation: {json_val}");
    }

    #[test]
    fn round_trips_all_bson_types_without_string_degradation() {
        let oid = ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
        let dt = BsonDateTime::parse_rfc3339_str("2026-07-09T18:00:00.123Z").unwrap();
        let dec = Decimal128::from_str("12345.678901234567890123456789").unwrap();
        let uuid_bytes = uuid::Uuid::parse_str("550e8400-e29b-41d4-a716-446655440000")
            .unwrap()
            .as_bytes()
            .to_vec();

        assert_round_trip(Bson::Null);
        assert_round_trip(Bson::Boolean(true));
        assert_round_trip(Bson::Boolean(false));
        assert_round_trip(Bson::String("plain text".into()));
        assert_round_trip(Bson::Int64(0));
        assert_round_trip(Bson::Int64(42));
        assert_round_trip(Bson::Int64(-MAX_JS_SAFE_INT));
        assert_round_trip(Bson::Int64(MAX_JS_SAFE_INT));
        assert_round_trip(Bson::Int64(MAX_JS_SAFE_INT + 2));
        assert_round_trip(Bson::Int64(i64::MAX));
        assert_round_trip(Bson::Int64(i64::MIN));
        assert_round_trip(Bson::Double(3.14159));
        assert_round_trip(Bson::Double(5.0));
        assert_round_trip(Bson::Double(0.0));
        assert_round_trip(Bson::Double(f64::INFINITY));
        assert_round_trip(Bson::Double(f64::NEG_INFINITY));
        assert_round_trip(Bson::ObjectId(oid));
        assert_round_trip(Bson::DateTime(dt));
        assert_round_trip(Bson::Decimal128(dec));
        assert_round_trip(Bson::Binary(Binary {
            subtype: BinarySubtype::Uuid,
            bytes: uuid_bytes,
        }));
        assert_round_trip(Bson::Binary(Binary {
            subtype: BinarySubtype::Generic,
            bytes: vec![0, 1, 2, 253, 254, 255],
        }));
        assert_round_trip(Bson::Binary(Binary {
            subtype: BinarySubtype::UserDefined(0x80),
            bytes: b"custom-payload".to_vec(),
        }));
        assert_round_trip(Bson::RegularExpression(BsonRegex {
            pattern: "^user_[0-9]+$".into(),
            options: "im".into(),
        }));
        assert_round_trip(Bson::Timestamp(Timestamp {
            time: 1_720_548_000,
            increment: 7,
        }));
        assert_round_trip(Bson::MinKey);
        assert_round_trip(Bson::MaxKey);
        assert_round_trip(Bson::Undefined);
        assert_round_trip(Bson::Symbol("sym_token".into()));
        assert_round_trip(Bson::JavaScriptCode("function() { return 1; }".into()));
        assert_round_trip(Bson::JavaScriptCodeWithScope(JavaScriptCodeWithScope {
            code: "function() { return x; }".into(),
            scope: doc! { "x": 10_i64, "id": oid },
        }));
    }

    #[test]
    fn round_trips_nan_and_negative_zero_double() {
        let nan_json = bson_to_json(&Bson::Double(f64::NAN));
        assert_eq!(nan_json, json!({ "$numberDouble": "NaN" }));
        match try_json_to_bson(&nan_json).unwrap() {
            Bson::Double(f) => assert!(f.is_nan()),
            other => panic!("expected Double(NaN), got {other:?}"),
        }

        let neg_zero_json = bson_to_json(&Bson::Double(-0.0));
        assert_eq!(neg_zero_json, json!({ "$numberDouble": "-0.0" }));
        match try_json_to_bson(&neg_zero_json).unwrap() {
            Bson::Double(f) => assert!(f == 0.0 && f.is_sign_negative()),
            other => panic!("expected Double(-0.0), got {other:?}"),
        }
    }

    #[test]
    fn nested_document_preserves_decimal128_datetime_and_object_id_on_edit() {
        let oid = ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
        let owner_id = ObjectId::parse_str("507f1f77bcf86cd799439022").unwrap();
        let dt = BsonDateTime::parse_rfc3339_str("2026-05-01T12:30:00Z").unwrap();
        let price = Decimal128::from_str("99.95").unwrap();

        let original = doc! {
            "_id": oid,
            "owner_id": owner_id,
            "created_at": dt,
            "price": price,
            "tags": ["sale", "featured"],
            "meta": {
                "updated_at": dt,
                "discount": Decimal128::from_str("5.00").unwrap(),
            }
        };

        let mut as_json = bson_to_json(&Bson::Document(original.clone()));
        // Simulate editing only a string field in the UI, then saving the document back.
        as_json
            .as_object_mut()
            .unwrap()
            .insert("status".into(), json!("paid"));

        let saved = json_map_to_doc(as_json.as_object().unwrap()).unwrap();
        assert_eq!(saved.get("_id"), Some(&Bson::ObjectId(oid)));
        assert_eq!(saved.get("owner_id"), Some(&Bson::ObjectId(owner_id)));
        assert_eq!(saved.get("created_at"), Some(&Bson::DateTime(dt)));
        assert_eq!(saved.get("price"), Some(&Bson::Decimal128(price)));
        assert_eq!(saved.get_str("status").unwrap(), "paid");

        let saved_meta = saved.get_document("meta").unwrap();
        assert_eq!(saved_meta.get("updated_at"), Some(&Bson::DateTime(dt)));
        assert_eq!(
            saved_meta.get("discount"),
            Some(&Bson::Decimal128(Decimal128::from_str("5.00").unwrap()))
        );
    }

    #[test]
    fn rejects_invalid_extended_json_wrappers() {
        assert!(try_json_to_bson(&json!({ "$oid": "not-an-oid" })).is_err());
        assert!(try_json_to_bson(&json!({ "$numberDecimal": "not-a-decimal" })).is_err());
        assert!(try_json_to_bson(&json!({ "$date": "not-a-date" })).is_err());
        assert!(try_json_to_bson(&json!({ "$numberInt": "999999999999999" })).is_err());
        assert!(try_json_to_bson(&json!({ "$uuid": "not-a-uuid" })).is_err());
    }

    #[test]
    fn strip_matching_id_for_replace_removes_equivalent_id_when_not_upserting() {
        let filter = doc! { "_id": 42_i64 };
        let mut replacement = doc! { "_id": 42_i32, "name": "Alice" };
        strip_matching_id_for_replace(&filter, &mut replacement, false);
        assert!(!replacement.contains_key("_id"));
        assert_eq!(replacement.get_str("name").unwrap(), "Alice");

        // Upsert keeps `_id`
        let mut upsert_doc = doc! { "_id": 42_i64, "name": "Alice" };
        strip_matching_id_for_replace(&filter, &mut upsert_doc, true);
        assert!(upsert_doc.contains_key("_id"));
    }
}
