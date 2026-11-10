//! Tagged, locale-independent monetary values used only by SQL transfer paths.
use serde_json::{json, Value};

use super::postgres_backup::text_literal;

const TAG: &str = "$easydatabase_money";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MoneyKind {
    Scalar,
    Array,
}

pub(crate) fn wrap(kind: MoneyKind, text: String) -> Value {
    let (kind, text) = match kind {
        MoneyKind::Scalar => ("scalar", normalize_numeric(&text).to_string()),
        MoneyKind::Array => ("array", normalize_array(&text)),
    };
    json!({(TAG): {"kind": kind, "value": text}})
}

pub(crate) fn normalize_nested(value: Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.into_iter().map(normalize_nested).collect()),
        Value::Object(mut map) => {
            if map.len() == 1 {
                if let Some(tag) = map.get(TAG).and_then(Value::as_object) {
                    let kind = match tag.get("kind").and_then(Value::as_str) {
                        Some("scalar") => Some(MoneyKind::Scalar),
                        Some("array") => Some(MoneyKind::Array),
                        _ => None,
                    };
                    if let (Some(kind), Some(text)) =
                        (kind, tag.get("value").and_then(Value::as_str))
                    {
                        return wrap(kind, text.to_string());
                    }
                }
            }
            for item in map.values_mut() {
                *item = normalize_nested(std::mem::take(item));
            }
            Value::Object(map)
        }
        other => other,
    }
}

// numeric[] text contains only numeric tokens, NULL, bounds, commas and braces.
// Keep dimensions and lower bounds while removing locale-dependent trailing scale.
fn normalize_array(text: &str) -> String {
    let Some(start) = text.find('{') else {
        return text.to_string();
    };
    let mut out = text[..start].to_string();
    let mut token = String::new();
    for ch in text[start..].chars() {
        if matches!(ch, '{' | '}' | ',') {
            out.push_str(normalize_numeric(&token));
            token.clear();
            out.push(ch);
        } else {
            token.push(ch);
        }
    }
    out.push_str(&token);
    out
}

fn normalize_numeric(text: &str) -> &str {
    if text.contains('.') {
        text.trim_end_matches('0').trim_end_matches('.')
    } else {
        text
    }
}

/// The target conversion must round-trip or fail instead of silently rounding.
pub(crate) fn render(value: &Value) -> Option<String> {
    let object = value.as_object()?;
    if object.len() != 1 {
        return None;
    }
    if let Some(composite) = object.get("$ed_composite").and_then(Value::as_object) {
        let ty = type_name(composite)?;
        let fields = composite
            .get("fields")?
            .as_array()?
            .iter()
            .map(render_nested)
            .collect::<Option<Vec<_>>>()?
            .join(", ");
        return Some(format!("ROW({fields})::{ty}"));
    }
    if let Some(range) = object.get("$ed_money_range").and_then(Value::as_object) {
        let ty = type_name(range)?;
        if range.get("empty")?.as_bool()? {
            return Some(format!("'empty'::{ty}"));
        }
        let lower = render_nested(range.get("lower")?)?;
        let upper = render_nested(range.get("upper")?)?;
        let lb = if range.get("lower_inc")?.as_bool()? {
            '['
        } else {
            '('
        };
        let ub = if range.get("upper_inc")?.as_bool()? {
            ']'
        } else {
            ')'
        };
        return Some(format!("{ty}({lower}, {upper}, '{lb}{ub}')"));
    }
    let tagged = object.get(TAG)?.as_object()?;
    let kind = tagged.get("kind")?.as_str()?;
    let text = tagged.get("value")?.as_str()?;
    let (numeric, money) = match kind {
        "scalar" => ("numeric", "money"),
        "array" => ("numeric[]", "money[]"),
        _ => return None,
    };
    let literal = text_literal(Some(text));
    let input = format!("{literal}::{numeric}");
    let converted = format!("({input})::{money}");
    // Keep the error cast volatile so PostgreSQL cannot evaluate it while planning.
    Some(format!(
        "(CASE WHEN ({converted})::{numeric} IS NOT DISTINCT FROM {input} THEN {converted} \
         ELSE ('Money value cannot be represented in target lc_monetary ' || current_setting('lc_monetary') || pg_catalog.clock_timestamp()::text)::{money} END)"
    ))
}

fn type_name(object: &serde_json::Map<String, Value>) -> Option<String> {
    let name = super::postgres_backup::quote_ident(object.get("name")?.as_str()?);
    match object.get("namespace")? {
        Value::Null => Some(name),
        Value::String(namespace) => Some(format!(
            "{}.{name}",
            super::postgres_backup::quote_ident(namespace)
        )),
        _ => None,
    }
}

fn render_nested(value: &Value) -> Option<String> {
    match value {
        Value::Null => Some("NULL".to_string()),
        Value::String(text) => Some(text_literal(Some(text))),
        Value::Object(_) => render(value),
        _ => None,
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn canonicalizes_numeric_arrays_without_losing_bounds() {
        assert_eq!(
            normalize_array("[0:1]={{1.00,-2.50},{NULL,0.00}}"),
            "[0:1]={{1,-2.5},{NULL,0}}"
        );
        assert_eq!(normalize_array("{}"), "{}");
    }

    #[test]
    fn nested_type_identifiers_are_quoted_and_values_are_escaped() {
        let value = json!({"$ed_composite": {
            "namespace": "schema\"; DROP TABLE x; --",
            "name": "type\"name",
            "fields": ["O'Brien", {"$easydatabase_money": {"kind": "scalar", "value": "12.00"}}]
        }});
        let normalized = normalize_nested(value);
        let sql = render(&normalized).unwrap();
        assert!(sql.starts_with("ROW('O''Brien', "));
        assert!(sql.ends_with("::\"schema\"\"; DROP TABLE x; --\".\"type\"\"name\""));
        assert!(sql.contains("'12'::numeric"));
    }
}
