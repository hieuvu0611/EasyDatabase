//! Total, panic-free decoding of PostgreSQL wire values into JSON for display.
//!
//! sqlx's typed decoders cover only a handful of types, and some of them panic on legal
//! values (`'infinity'::timestamp` overflows chrono). Everything that is not a plain scalar
//! is decoded here from the raw binary representation, keyed by the type OID. Unknown
//! types degrade to their UTF-8 text (enums, citext, xml, …) or to a `\x…` hex string, so a
//! non-null value never renders as NULL.

use chrono::Datelike;
use serde_json::{json, Value};
use sqlx::postgres::{PgRow, PgTypeKind, PgValueFormat};
use sqlx::{Row, TypeInfo, ValueRef};
use std::net::{Ipv4Addr, Ipv6Addr};

const PG_EPOCH_UNIX_DAYS: i64 = 10_957; // 2000-01-01 − 1970-01-01
const MICROS_PER_SEC: i64 = 1_000_000;
const SECS_PER_DAY: i64 = 86_400;

// Built-in type OIDs (pg_type.dat).
const BOOL: u32 = 16;
const BYTEA: u32 = 17;
const CHAR: u32 = 18;
const INT8: u32 = 20;
const INT2: u32 = 21;
const INT4: u32 = 23;
const OID_TYPES: [u32; 12] = [
    24, 26, 28, 29, 2202, 2203, 2204, 2205, 2206, 3734, 3769, 4089,
];
const JSON: u32 = 114;
const POINT: u32 = 600;
const LSEG: u32 = 601;
const PATH: u32 = 602;
const BOX: u32 = 603;
const POLYGON: u32 = 604;
const LINE: u32 = 628;
const CIDR: u32 = 650;
const FLOAT4: u32 = 700;
const FLOAT8: u32 = 701;
const CIRCLE: u32 = 718;
const MACADDR8: u32 = 774;
const MONEY: u32 = 790;
const MACADDR: u32 = 829;
const INET: u32 = 869;
const DATE: u32 = 1082;
const TIME: u32 = 1083;
const TIMESTAMP: u32 = 1114;
const TIMESTAMPTZ: u32 = 1184;
const INTERVAL: u32 = 1186;
const TIMETZ: u32 = 1266;
const BIT: u32 = 1560;
const VARBIT: u32 = 1562;
const NUMERIC: u32 = 1700;
const UUID: u32 = 2950;
const RECORD: u32 = 2249;
const PG_LSN: u32 = 3220;
const TSVECTOR: u32 = 3614;
const TSQUERY: u32 = 3615;
const JSONB: u32 = 3802;

/// Decode column `i` of `row` without ever failing or panicking.
pub(super) fn decode_pg_raw(row: &PgRow, i: usize) -> Value {
    let Ok(raw) = row.try_get_raw(i) else {
        return Value::Null;
    };
    if raw.is_null() {
        return Value::Null;
    }
    let type_info = raw.type_info().into_owned();
    let format = raw.format();
    let Ok(bytes) = raw.as_bytes() else {
        return Value::Null;
    };
    if format == PgValueFormat::Text {
        return Value::String(String::from_utf8_lossy(bytes).into_owned());
    }
    if super::postgres_typed_value::needs_typed_array(&type_info) {
        return super::postgres_typed_value::decode(Some(bytes), &type_info, DEFAULT_MONEY_SCALE)
            .unwrap_or_else(|_| hex(bytes));
    }
    let is_array =
        matches!(type_info.kind(), PgTypeKind::Array(_)) || type_info.name().ends_with("[]");
    if is_array {
        return decode_array(bytes).unwrap_or_else(|| hex(bytes));
    }
    if type_info.name().eq_ignore_ascii_case("hstore") {
        return decode_hstore(bytes).unwrap_or_else(|| hex(bytes));
    }
    if matches!(type_info.kind(), PgTypeKind::Composite(_)) {
        return decode_record(bytes).unwrap_or_else(|| hex(bytes));
    }
    let oid = type_info.oid().map_or(0, |o| o.0);
    decode_binary(oid, bytes)
}

/// Decode one binary value of type `oid`. Malformed input yields the hex form.
pub(super) fn decode_binary(oid: u32, b: &[u8]) -> Value {
    decode_known(oid, b).unwrap_or_else(|| text_or_hex(b))
}

fn decode_known(oid: u32, b: &[u8]) -> Option<Value> {
    let v = match oid {
        BOOL => Value::Bool(*b.first()? != 0),
        CHAR => Value::String(
            b.iter()
                .take_while(|c| **c != 0)
                .map(|c| *c as char)
                .collect(),
        ),
        19 | 25 | 1042 | 1043 => Value::String(std::str::from_utf8(b).ok()?.to_owned()),
        INT2 => json!(i16::from_be_bytes(b.try_into().ok()?)),
        INT4 => json!(i32::from_be_bytes(b.try_into().ok()?)),
        INT8 => json!(i64::from_be_bytes(b.try_into().ok()?)),
        o if OID_TYPES.contains(&o) => json!(u32::from_be_bytes(b.try_into().ok()?)),
        FLOAT4 => float_value(f64::from(f32::from_be_bytes(b.try_into().ok()?))),
        FLOAT8 => float_value(f64::from_be_bytes(b.try_into().ok()?)),
        NUMERIC => Value::String(format_numeric(b)?),
        MONEY => Value::String(format_money(
            i64::from_be_bytes(b.try_into().ok()?),
            DEFAULT_MONEY_SCALE,
        )),
        DATE => Value::String(format_date(i32::from_be_bytes(b.try_into().ok()?))),
        TIME => Value::String(format_time(i64::from_be_bytes(b.try_into().ok()?))),
        TIMETZ => Value::String(format_timetz(b)?),
        TIMESTAMP => Value::String(format_timestamp(be_i64(b, 0)?, false)),
        TIMESTAMPTZ => Value::String(format_timestamp(be_i64(b, 0)?, true)),
        INTERVAL => Value::String(format_interval(
            be_i64(b, 0)?,
            be_i32(b, 8)?,
            be_i32(b, 12)?,
        )),
        UUID => Value::String(uuid::Uuid::from_slice(b).ok()?.to_string()),
        JSON => serde_json::from_slice(b).ok()?,
        JSONB => serde_json::from_slice(b.get(1..)?).ok()?,
        BYTEA => hex(b),
        INET | CIDR => Value::String(format_inet(b, oid == CIDR)?),
        MACADDR | MACADDR8 => Value::String(join_hex(b, ":")),
        BIT | VARBIT => Value::String(format_bits(b)?),
        PG_LSN => {
            let lsn = u64::from_be_bytes(b.try_into().ok()?);
            Value::String(format!("{:X}/{:X}", lsn >> 32, lsn & 0xFFFF_FFFF))
        }
        POINT | LSEG | PATH | BOX | POLYGON | LINE | CIRCLE => {
            Value::String(format_geometry(oid, b)?)
        }
        TSVECTOR => Value::String(format_tsvector(b)?),
        TSQUERY => Value::String(format_tsquery(b)?),
        RECORD => decode_record(b)?,
        o => return decode_range(o, b).map(Value::String),
    };
    Some(v)
}

fn be_i32(b: &[u8], at: usize) -> Option<i32> {
    Some(i32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn be_i64(b: &[u8], at: usize) -> Option<i64> {
    Some(i64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

fn be_f64(b: &[u8], at: usize) -> Option<f64> {
    Some(f64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

/// JSON cannot hold NaN/±Infinity (`json!` would turn them into null): render as text.
pub(super) fn float_value(f: f64) -> Value {
    if f.is_finite() {
        json!(f)
    } else if f.is_nan() {
        Value::String("NaN".into())
    } else if f > 0.0 {
        Value::String("Infinity".into())
    } else {
        Value::String("-Infinity".into())
    }
}

fn hex(b: &[u8]) -> Value {
    Value::String(format!("\\x{}", join_hex(b, "")))
}

fn join_hex(b: &[u8], sep: &str) -> String {
    b.iter()
        .map(|x| format!("{x:02x}"))
        .collect::<Vec<_>>()
        .join(sep)
}

/// Text-like types (enum labels, citext, xml, unknown extensions) send UTF-8; anything with
/// control characters is binary and shown as hex instead of garbage.
fn text_or_hex(b: &[u8]) -> Value {
    match std::str::from_utf8(b) {
        Ok(s)
            if !s
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) =>
        {
            Value::String(s.to_string())
        }
        _ => hex(b),
    }
}

/// Exact PostgreSQL rendering of a binary NUMERIC, honouring its display scale.
fn format_numeric(b: &[u8]) -> Option<String> {
    let ndigits = usize::try_from(i16::from_be_bytes(b.get(0..2)?.try_into().ok()?)).ok()?;
    let weight = i32::from(i16::from_be_bytes(b.get(2..4)?.try_into().ok()?));
    let sign = u16::from_be_bytes(b.get(4..6)?.try_into().ok()?);
    let dscale = usize::from(u16::from_be_bytes(b.get(6..8)?.try_into().ok()?));
    match sign {
        0xC000 => return Some("NaN".into()),
        0xD000 => return Some("Infinity".into()),
        0xF000 => return Some("-Infinity".into()),
        _ => {}
    }
    let digits: Vec<u16> = (0..ndigits)
        .map(|k| {
            Some(u16::from_be_bytes(
                b.get(8 + 2 * k..10 + 2 * k)?.try_into().ok()?,
            ))
        })
        .collect::<Option<_>>()?;
    let group = |idx: i32| -> u16 {
        usize::try_from(idx)
            .ok()
            .and_then(|i| digits.get(i))
            .copied()
            .unwrap_or(0)
    };
    let mut int_part = String::new();
    for idx in 0..=weight {
        if int_part.is_empty() {
            int_part = group(idx).to_string();
        } else {
            int_part.push_str(&format!("{:04}", group(idx)));
        }
    }
    if int_part.is_empty() {
        int_part.push('0');
    }
    let mut frac = String::new();
    let mut idx = weight + 1;
    while frac.len() < dscale {
        frac.push_str(&format!("{:04}", group(idx)));
        idx += 1;
    }
    frac.truncate(dscale);
    let minus = if sign == 0x4000 { "-" } else { "" };
    Some(if dscale == 0 {
        format!("{minus}{int_part}")
    } else {
        format!("{minus}{int_part}.{frac}")
    })
}

/// The raw decoder's fallback scale; money results use the actual session scale instead.
const DEFAULT_MONEY_SCALE: u32 = 2;

pub(super) fn format_money(units: i64, scale: u32) -> String {
    let sign = if units < 0 { "-" } else { "" };
    let abs = units.unsigned_abs();
    let Some(divisor) = 10u64.checked_pow(scale).filter(|_| scale > 0) else {
        return format!("{sign}{abs}");
    };
    let width = scale as usize;
    format!("{sign}{}.{:0width$}", abs / divisor, abs % divisor)
}

/// Fractional digits of MONEY in this session.
pub(super) async fn money_scale(
    conn: &mut sqlx::PgConnection,
) -> Result<u32, crate::error::AppError> {
    let scale = sqlx::query_scalar::<_, i32>("SELECT scale(0::money::numeric)")
        .fetch_one(conn)
        .await
        .map_err(|e| {
            crate::error::AppError::new(format!("Cannot determine PostgreSQL money scale: {e}"))
        })?;
    u32::try_from(scale)
        .ok()
        .filter(|scale| *scale <= 18)
        .ok_or_else(|| crate::error::AppError::new("Unsupported PostgreSQL money scale"))
}

fn format_date(days: i32) -> String {
    match days {
        i32::MAX => "infinity".into(),
        i32::MIN => "-infinity".into(),
        d => chrono::NaiveDate::from_num_days_from_ce_opt(
            i32::try_from(i64::from(d) + PG_EPOCH_UNIX_DAYS + 719_163).unwrap_or(i32::MAX),
        )
        .map_or_else(
            || format!("{d} days since 2000-01-01"),
            |date| with_era(date, ""),
        ),
    }
}

fn format_time(micros: i64) -> String {
    if micros == SECS_PER_DAY * MICROS_PER_SEC {
        return "24:00:00".into();
    }
    let secs = u32::try_from(micros.div_euclid(MICROS_PER_SEC)).unwrap_or(0);
    let nanos = u32::try_from(micros.rem_euclid(MICROS_PER_SEC) * 1000).unwrap_or(0);
    chrono::NaiveTime::from_num_seconds_from_midnight_opt(secs, nanos)
        .map_or_else(|| format!("{micros}µs"), |t| t.to_string())
}

fn format_timetz(b: &[u8]) -> Option<String> {
    let time = format_time(be_i64(b, 0)?);
    // PostgreSQL stores the zone as seconds WEST of UTC.
    let east = -be_i32(b, 8)?;
    let sign = if east < 0 { '-' } else { '+' };
    let abs = east.unsigned_abs();
    let (h, m, s) = (abs / 3600, abs % 3600 / 60, abs % 60);
    Some(match (m, s) {
        (0, 0) => format!("{time}{sign}{h:02}"),
        (_, 0) => format!("{time}{sign}{h:02}:{m:02}"),
        _ => format!("{time}{sign}{h:02}:{m:02}:{s:02}"),
    })
}

/// TIMESTAMP is shown like `2024-01-01 10:00:00`, TIMESTAMPTZ as RFC 3339 in UTC.
fn format_timestamp(micros: i64, with_tz: bool) -> String {
    match micros {
        i64::MAX => return "infinity".into(),
        i64::MIN => return "-infinity".into(),
        _ => {}
    }
    let unix_micros = micros.checked_add(PG_EPOCH_UNIX_DAYS * SECS_PER_DAY * MICROS_PER_SEC);
    match unix_micros.and_then(chrono::DateTime::from_timestamp_micros) {
        Some(dt) if dt.year() <= 0 => {
            let suffix = if with_tz { "+00" } else { "" };
            with_era(dt.date_naive(), &format!(" {}{suffix}", dt.time()))
        }
        Some(dt) if with_tz => dt.to_rfc3339(),
        Some(dt) => dt.naive_utc().to_string(),
        None => format!("{micros}µs since 2000-01-01"),
    }
}

/// PostgreSQL writes years before 1 AD as `4713-01-01 BC` (chrono would print `-4712`,
/// which PostgreSQL cannot read back).
fn with_era(date: chrono::NaiveDate, time_part: &str) -> String {
    if date.year() > 0 {
        return format!("{date}{time_part}");
    }
    format!(
        "{:04}-{:02}-{:02}{time_part} BC",
        1 - date.year(),
        date.month(),
        date.day()
    )
}

/// PostgreSQL `postgres` interval style, e.g. `1 year 2 mons 3 days 04:05:06.5`.
pub(super) fn format_interval(micros: i64, days: i32, months: i32) -> String {
    let unit = |n: i64, singular: &str, plural: &str| {
        format!("{n} {}", if n.abs() == 1 { singular } else { plural })
    };
    let mut parts = Vec::new();
    let (years, mons) = (i64::from(months / 12), i64::from(months % 12));
    if years != 0 {
        parts.push(unit(years, "year", "years"));
    }
    if mons != 0 {
        parts.push(unit(mons, "mon", "mons"));
    }
    if days != 0 {
        parts.push(unit(i64::from(days), "day", "days"));
    }
    if micros != 0 || parts.is_empty() {
        let sign = if micros < 0 { "-" } else { "" };
        let abs = micros.unsigned_abs();
        let total_secs = abs / 1_000_000;
        let frac = abs % 1_000_000;
        let (h, m, s) = (total_secs / 3600, total_secs % 3600 / 60, total_secs % 60);
        let mut clock = format!("{sign}{h:02}:{m:02}:{s:02}");
        if frac != 0 {
            clock.push_str(format!(".{frac:06}").trim_end_matches('0'));
        }
        parts.push(clock);
    }
    parts.join(" ")
}

fn format_inet(b: &[u8], is_cidr: bool) -> Option<String> {
    let (family, bits, nb) = (*b.first()?, *b.get(1)?, usize::from(*b.get(3)?));
    let addr = b.get(4..4 + nb)?;
    let (ip, max_bits) = match family {
        2 => {
            let mut o = [0u8; 4];
            o.get_mut(..nb)?.copy_from_slice(addr);
            (Ipv4Addr::from(o).to_string(), 32)
        }
        3 => {
            let mut o = [0u8; 16];
            o.get_mut(..nb)?.copy_from_slice(addr);
            (Ipv6Addr::from(o).to_string(), 128)
        }
        _ => return None,
    };
    Some(if is_cidr || bits != max_bits {
        format!("{ip}/{bits}")
    } else {
        ip
    })
}

fn format_bits(b: &[u8]) -> Option<String> {
    let len = usize::try_from(be_i32(b, 0)?).ok()?;
    let data = b.get(4..)?;
    (0..len)
        .map(|k| {
            data.get(k / 8).map(|byte| {
                if byte & (0x80 >> (k % 8)) != 0 {
                    '1'
                } else {
                    '0'
                }
            })
        })
        .collect()
}

fn format_points(b: &[u8], count: usize, at: usize) -> Option<String> {
    let pts = (0..count)
        .map(|k| {
            Some(format!(
                "({},{})",
                be_f64(b, at + 16 * k)?,
                be_f64(b, at + 16 * k + 8)?
            ))
        })
        .collect::<Option<Vec<_>>>()?;
    Some(pts.join(","))
}

fn format_geometry(oid: u32, b: &[u8]) -> Option<String> {
    Some(match oid {
        POINT => format_points(b, 1, 0)?,
        LSEG => format!("[{}]", format_points(b, 2, 0)?),
        BOX => format_points(b, 2, 0)?,
        LINE => format!("{{{},{},{}}}", be_f64(b, 0)?, be_f64(b, 8)?, be_f64(b, 16)?),
        CIRCLE => format!("<{},{}>", format_points(b, 1, 0)?, be_f64(b, 16)?),
        PATH => {
            let closed = *b.first()? != 0;
            let pts = format_points(b, usize::try_from(be_i32(b, 1)?).ok()?, 5)?;
            if closed {
                format!("({pts})")
            } else {
                format!("[{pts}]")
            }
        }
        _ => format!(
            "({})",
            format_points(b, usize::try_from(be_i32(b, 0)?).ok()?, 4)?
        ),
    })
}

fn format_tsvector(b: &[u8]) -> Option<String> {
    let count = usize::try_from(be_i32(b, 0)?).ok()?;
    let mut at = 4;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let end = at + b.get(at..)?.iter().position(|c| *c == 0)?;
        let word = quote_lexeme(b.get(at..end)?)?;
        at = end + 1;
        let npos = usize::from(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?));
        at += 2;
        let positions = (0..npos)
            .map(|k| {
                let p = u16::from_be_bytes(b.get(at + 2 * k..at + 2 * k + 2)?.try_into().ok()?);
                let weight = ["", "C", "B", "A"][usize::from(p >> 14)];
                Some(format!("{}{weight}", p & 0x3FFF))
            })
            .collect::<Option<Vec<_>>>()?;
        at += 2 * npos;
        out.push(if positions.is_empty() {
            format!("'{word}'")
        } else {
            format!("'{word}':{}", positions.join(","))
        });
    }
    Some(out.join(" "))
}

/// Lexeme text with `'` and `\` escaped, as tsvector/tsquery output does.
fn quote_lexeme(raw: &[u8]) -> Option<String> {
    Some(
        std::str::from_utf8(raw)
            .ok()?
            .replace('\\', "\\\\")
            .replace('\'', "''"),
    )
}

/// tsquery is sent in prefix order (operator, right operand, left operand). Binary
/// operators are parenthesised so the text always parses back to the same query.
fn format_tsquery(b: &[u8]) -> Option<String> {
    let count = usize::try_from(be_i32(b, 0)?).ok()?;
    if count == 0 {
        return Some(String::new());
    }
    let mut at = 4;
    let out = tsquery_item(b, &mut at, 0)?;
    (at == b.len()).then_some(out)
}

fn tsquery_item(b: &[u8], at: &mut usize, depth: usize) -> Option<String> {
    const MAX_DEPTH: usize = 1000;
    if depth > MAX_DEPTH {
        return None;
    }
    let kind = *b.get(*at)?;
    *at += 1;
    if kind == 1 {
        let (weight, is_prefix) = (*b.get(*at)?, *b.get(*at + 1)? != 0);
        *at += 2;
        let end = *at + b.get(*at..)?.iter().position(|c| *c == 0)?;
        let word = quote_lexeme(b.get(*at..end)?)?;
        *at = end + 1;
        let weights: String = [(8u8, 'A'), (4, 'B'), (2, 'C'), (1, 'D')]
            .iter()
            .filter(|(bit, _)| weight & bit != 0)
            .map(|(_, c)| *c)
            .collect();
        let star = if is_prefix { "*" } else { "" };
        return Some(if star.is_empty() && weights.is_empty() {
            format!("'{word}'")
        } else {
            format!("'{word}':{star}{weights}")
        });
    }
    let oper = *b.get(*at)?;
    *at += 1;
    if oper == 1 {
        return Some(format!("!{}", tsquery_item(b, at, depth + 1)?));
    }
    let op = match oper {
        2 => "&".to_string(),
        3 => "|".to_string(),
        4 => {
            let distance = i16::from_be_bytes(b.get(*at..*at + 2)?.try_into().ok()?);
            *at += 2;
            if distance == 1 {
                "<->".to_string()
            } else {
                format!("<{distance}>")
            }
        }
        _ => return None,
    };
    let right = tsquery_item(b, at, depth + 1)?;
    let left = tsquery_item(b, at, depth + 1)?;
    Some(format!("( {left} {op} {right} )"))
}

/// Reads one `len`-prefixed element (`-1` = NULL) at `*at`, advancing the cursor.
fn read_element<'a>(b: &'a [u8], at: &mut usize) -> Option<Option<&'a [u8]>> {
    let len = be_i32(b, *at)?;
    *at += 4;
    if len < 0 {
        return Some(None);
    }
    let len = usize::try_from(len).ok()?;
    let data = b.get(*at..*at + len)?;
    *at += len;
    Some(Some(data))
}

// JSON array elements can themselves be arrays, strings, or JSON null. Preserve their
// JSON text so they remain distinguishable from PostgreSQL dimensions and SQL NULL.
pub(super) fn decode_array_element(oid: u32, bytes: &[u8]) -> Value {
    let json_bytes = match oid {
        JSON => Some(bytes),
        JSONB => bytes.get(1..),
        _ => None,
    };
    if let Some(raw) = json_bytes {
        if let Ok(value @ (Value::Array(_) | Value::String(_) | Value::Null)) =
            serde_json::from_slice::<Value>(raw)
        {
            return Value::String(value.to_string());
        }
    }
    decode_binary(oid, bytes)
}

/// Scalar elements whose decoded values can be rendered as array literals.
#[must_use]
pub(super) fn supports_bounds_oid(oid: u32) -> bool {
    matches!(
        oid,
        BOOL | INT2
            | INT4
            | INT8
            | 19
            | 25
            | 1042
            | 1043
            | FLOAT4
            | FLOAT8
            | NUMERIC
            | UUID
            | JSON
            | JSONB
    )
}

/// Any-dimensional array of any element type → nested JSON arrays.
pub(super) fn decode_array(b: &[u8]) -> Option<Value> {
    let ndim = usize::try_from(be_i32(b, 0)?).ok()?;
    let elem_oid = u32::from_be_bytes(b.get(8..12)?.try_into().ok()?);
    let dims = (0..ndim)
        .map(|d| usize::try_from(be_i32(b, 12 + 8 * d)?).ok())
        .collect::<Option<Vec<_>>>()?;
    let bounds = (0..ndim)
        .map(|d| be_i32(b, 16 + 8 * d))
        .collect::<Option<Vec<_>>>()?;
    let mut at = 12 + 8 * ndim;
    let total: usize = if ndim == 0 { 0 } else { dims.iter().product() };
    let mut flat = Vec::with_capacity(total);
    for _ in 0..total {
        flat.push(
            read_element(b, &mut at)?.map_or(Value::Null, |e| decode_array_element(elem_oid, e)),
        );
    }
    if ndim == 0 {
        return Some(Value::Array(Vec::new()));
    }
    // Fold the flat row-major list into nested arrays, innermost dimension first.
    for &size in dims.iter().skip(1).rev() {
        flat = flat
            .chunks(size.max(1))
            .map(|c| Value::Array(c.to_vec()))
            .collect();
    }
    let value = Value::Array(flat);
    // These scalar types have unambiguous PostgreSQL array text representations.
    // Retain bounds in the editable value instead of silently changing array indexes.
    if bounds.iter().any(|lower| *lower != 1) && supports_bounds_oid(elem_oid) {
        let dimensions = dims
            .iter()
            .zip(bounds)
            .map(|(length, lower)| {
                let upper = i64::from(lower) + i64::try_from(*length).ok()? - 1;
                Some(format!("[{lower}:{upper}]"))
            })
            .collect::<Option<String>>()?;
        return Some(Value::String(format!(
            "{dimensions}={}",
            super::postgres_write_types::array_literal(&value)
        )));
    }
    Some(value)
}

/// Anonymous `ROW(...)` / composite values → JSON array of their fields.
fn decode_record(b: &[u8]) -> Option<Value> {
    let count = usize::try_from(be_i32(b, 0)?).ok()?;
    let mut at = 4;
    let mut fields = Vec::with_capacity(count);
    for _ in 0..count {
        let oid = u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?);
        at += 4;
        fields.push(read_element(b, &mut at)?.map_or(Value::Null, |f| decode_binary(oid, f)));
    }
    Some(Value::Array(fields))
}

fn decode_hstore(b: &[u8]) -> Option<Value> {
    let count = usize::try_from(be_i32(b, 0)?).ok()?;
    let mut at = 4;
    let mut map = serde_json::Map::with_capacity(count);
    for _ in 0..count {
        let key = std::str::from_utf8(read_element(b, &mut at)??)
            .ok()?
            .to_string();
        let val = read_element(b, &mut at)?
            .map(|v| std::str::from_utf8(v).map(|s| Value::String(s.to_string())))
            .transpose()
            .ok()?
            .unwrap_or(Value::Null);
        map.insert(key, val);
    }
    Some(Value::Object(map))
}

/// Element OID of a built-in range (or multirange → its range OID).
fn range_element(oid: u32) -> Option<(u32, bool)> {
    Some(match oid {
        3904 => (INT4, false),
        3926 => (INT8, false),
        3906 => (NUMERIC, false),
        3908 => (TIMESTAMP, false),
        3910 => (TIMESTAMPTZ, false),
        3912 => (DATE, false),
        4451 => (3904, true),
        4536 => (3926, true),
        4532 => (3906, true),
        4533 => (3908, true),
        4534 => (3910, true),
        4535 => (3912, true),
        _ => return None,
    })
}

fn decode_range(oid: u32, b: &[u8]) -> Option<String> {
    let (elem, is_multi) = range_element(oid)?;
    if is_multi {
        let count = usize::try_from(be_i32(b, 0)?).ok()?;
        let mut at = 4;
        let ranges = (0..count)
            .map(|_| decode_range(elem, read_element(b, &mut at)??))
            .collect::<Option<Vec<_>>>()?;
        return Some(format!("{{{}}}", ranges.join(",")));
    }
    let flags = *b.first()?;
    if flags & 0x01 != 0 {
        return Some("empty".into());
    }
    let mut at = 1;
    let mut bound = |infinite: bool| -> Option<String> {
        if infinite {
            return Some(String::new());
        }
        let data = read_element(b, &mut at)??;
        Some(match decode_binary(elem, data) {
            Value::String(s) if s.contains([',', ' ', '"']) => format!("\"{s}\""),
            Value::String(s) => s,
            other => other.to_string(),
        })
    };
    let lower = bound(flags & 0x08 != 0)?;
    let upper = bound(flags & 0x10 != 0)?;
    let open = if flags & 0x02 != 0 { '[' } else { '(' };
    let close = if flags & 0x04 != 0 { ']' } else { ')' };
    Some(format!("{open}{lower},{upper}{close}"))
}

#[cfg(test)]
#[path = "postgres_decode_tests.rs"]
mod tests;
