//! Decode typed structured values, including money in the source session's scale.
use super::postgres_decode::{
    decode_array, decode_array_element, decode_binary, format_money, supports_bounds_oid,
};
use super::postgres_money_value::contains_money;
use crate::error::AppError;
use serde_json::Value;
use sqlx::postgres::{PgRow, PgTypeInfo, PgTypeKind, PgValueFormat};
use sqlx::{Row, TypeInfo, ValueRef};

fn is_enum(ty: &PgTypeInfo) -> bool {
    match ty.kind() {
        PgTypeKind::Domain(base) => is_enum(base),
        PgTypeKind::Enum(_) => true,
        _ => false,
    }
}

fn is_composite(ty: &PgTypeInfo) -> bool {
    match ty.kind() {
        PgTypeKind::Domain(base) => is_composite(base),
        PgTypeKind::Composite(_) => true,
        _ => false,
    }
}

fn scalar_oid(ty: &PgTypeInfo) -> Option<u32> {
    match ty.kind() {
        PgTypeKind::Domain(base) => scalar_oid(base),
        _ => ty.oid().map(|oid| oid.0),
    }
}

fn supports_bounds_literal(ty: &PgTypeInfo) -> bool {
    is_enum(ty) || scalar_oid(ty).is_some_and(|oid| oid == 790 || supports_bounds_oid(oid))
}

fn matches_oid(ty: &PgTypeInfo, oid: u32, depth: usize) -> bool {
    if depth > 32 {
        return false;
    }
    if ty.oid().is_some_and(|expected| expected.0 == oid) {
        return true;
    }
    match ty.kind() {
        PgTypeKind::Domain(base) => matches_oid(base, oid, depth + 1),
        _ => false,
    }
}

/// Domain arrays and enum arrays need their actual element metadata when decoding.
#[must_use]
pub(super) fn needs_typed_array(ty: &PgTypeInfo) -> bool {
    match ty.kind() {
        PgTypeKind::Domain(base) => {
            matches!(base.kind(), PgTypeKind::Array(_)) || needs_typed_array(base)
        }
        PgTypeKind::Array(element) => {
            is_enum(element)
                || is_composite(element)
                || matches!(element.kind(), PgTypeKind::Domain(_))
        }
        _ => false,
    }
}

pub(super) fn capture(row: &PgRow, index: usize) -> Result<Option<Vec<u8>>, AppError> {
    let raw = row.try_get_raw(index)?;
    if raw.is_null() {
        return Ok(None);
    }
    if raw.format() != PgValueFormat::Binary {
        return Err(AppError::new(
            "Cannot safely decode PostgreSQL money in text format",
        ));
    }
    let bytes = raw
        .as_bytes()
        .map_err(|err| AppError::new(format!("Cannot read PostgreSQL money value: {err}")))?;
    Ok(Some(bytes.to_vec()))
}

pub(super) fn decode(bytes: Option<&[u8]>, ty: &PgTypeInfo, scale: u32) -> Result<Value, AppError> {
    let Some(bytes) = bytes else {
        return Ok(Value::Null);
    };
    decode_inner(bytes, ty, scale, 0).ok_or_else(|| {
        AppError::new(format!(
            "Cannot safely decode PostgreSQL money within type '{}'",
            ty.name()
        ))
    })
}

fn decode_inner(bytes: &[u8], ty: &PgTypeInfo, scale: u32, depth: usize) -> Option<Value> {
    if depth > 32 {
        return None;
    }
    if ty.oid().is_some_and(|oid| oid.0 == 790) {
        let units = i64::from_be_bytes(bytes.try_into().ok()?);
        return Some(Value::String(format_money(units, scale)));
    }
    if ty.oid().is_some_and(|oid| oid.0 == 2249) {
        return decode_anonymous_record(bytes, scale, depth + 1);
    }
    match ty.kind() {
        PgTypeKind::Domain(base) => decode_inner(bytes, base, scale, depth + 1),
        PgTypeKind::Composite(fields) => {
            let count = usize::try_from(read_i32(bytes, 0)?).ok()?;
            if count != fields.len() {
                return None;
            }
            let mut at = 4;
            let mut values = Vec::with_capacity(count);
            for (_, field) in fields.iter() {
                let oid = read_u32(bytes, at)?;
                if !matches_oid(field, oid, depth + 1) {
                    return None;
                }
                at = at.checked_add(4)?;
                values.push(match read_element(bytes, &mut at)? {
                    Some(data) => decode_inner(data, field, scale, depth + 1)?,
                    None => Value::Null,
                });
            }
            Some(Value::Array(values))
        }
        PgTypeKind::Array(element)
            if contains_money(ty)
                || is_enum(element)
                || is_composite(element)
                || matches!(element.kind(), PgTypeKind::Domain(_)) =>
        {
            decode_money_array(bytes, element, scale, depth + 1)
        }
        PgTypeKind::Array(_) => decode_array(bytes),
        PgTypeKind::Enum(_) => Some(Value::String(std::str::from_utf8(bytes).ok()?.to_owned())),
        PgTypeKind::Range(element) if contains_money(ty) => {
            decode_money_range(bytes, element, scale, depth + 1).map(Value::String)
        }
        _ => Some(decode_binary(ty.oid().map_or(0, |oid| oid.0), bytes)),
    }
}

fn decode_anonymous_record(bytes: &[u8], scale: u32, depth: usize) -> Option<Value> {
    if depth > 32 {
        return None;
    }
    let count = usize::try_from(read_i32(bytes, 0)?).ok()?;
    if count > bytes.len().saturating_sub(4) / 8 {
        return None;
    }
    let mut at = 4;
    let mut fields = Vec::with_capacity(count);
    for _ in 0..count {
        let oid = read_u32(bytes, at)?;
        at = at.checked_add(4)?;
        let value = match read_element(bytes, &mut at)? {
            None => Value::Null,
            Some(data) => match oid {
                790 => Value::String(format_money(
                    i64::from_be_bytes(data.try_into().ok()?),
                    scale,
                )),
                2249 => decode_anonymous_record(data, scale, depth + 1)?,
                // Anonymous fields do not include metadata for custom types or money arrays.
                791 | 2287 | 16384.. => return None,
                _ => decode_binary(oid, data),
            },
        };
        fields.push(value);
    }
    Some(Value::Array(fields))
}

fn decode_money_array(
    bytes: &[u8],
    element: &PgTypeInfo,
    scale: u32,
    depth: usize,
) -> Option<Value> {
    let ndim = usize::try_from(read_i32(bytes, 0)?).ok()?;
    if ndim > 6 {
        return None;
    }
    if !matches_oid(element, read_u32(bytes, 8)?, depth + 1) {
        return None;
    }
    let dimensions: Vec<(usize, i32)> = (0..ndim)
        .map(|i| {
            Some((
                usize::try_from(read_i32(bytes, 12 + 8 * i)?).ok()?,
                read_i32(bytes, 16 + 8 * i)?,
            ))
        })
        .collect::<Option<_>>()?;
    let mut at = 12usize.checked_add(ndim.checked_mul(8)?)?;
    let count = if ndim == 0 {
        0
    } else {
        dimensions
            .iter()
            .try_fold(1usize, |acc, (len, _)| acc.checked_mul(*len))?
    };
    if count > bytes.len().saturating_sub(at) / 4 {
        return None;
    }
    let mut values = Vec::with_capacity(count);
    for _ in 0..count {
        values.push(match read_element(bytes, &mut at)? {
            Some(data) => match scalar_oid(element) {
                Some(oid @ (114 | 3802)) => decode_array_element(oid, data),
                _ => decode_inner(data, element, scale, depth + 1)?,
            },
            None => Value::Null,
        });
    }
    for (length, _) in dimensions.iter().skip(1).rev() {
        values = values
            .chunks((*length).max(1))
            .map(|v| Value::Array(v.to_vec()))
            .collect();
    }
    let value = Value::Array(values);
    if dimensions.iter().any(|(_, lower)| *lower != 1) {
        if !supports_bounds_literal(element) {
            return None;
        }
        let bounds: String = dimensions
            .iter()
            .map(|(length, lower)| {
                let upper = i64::from(*lower) + i64::try_from(*length).ok()? - 1;
                Some(format!("[{lower}:{upper}]"))
            })
            .collect::<Option<_>>()?;
        return Some(Value::String(format!(
            "{bounds}={}",
            super::postgres_write_types::array_literal(&value)
        )));
    }
    Some(value)
}

fn decode_money_range(
    bytes: &[u8],
    element: &PgTypeInfo,
    scale: u32,
    depth: usize,
) -> Option<String> {
    let flags = *bytes.first()?;
    if flags & 1 != 0 {
        return Some("empty".into());
    }
    let mut at = 1;
    let mut bound = |infinite: bool| -> Option<String> {
        if infinite {
            return Some(String::new());
        }
        let data = read_element(bytes, &mut at)??;
        match decode_inner(data, element, scale, depth + 1)? {
            Value::String(s) => Some(s),
            _ => None,
        }
    };
    let lower = bound(flags & 0x08 != 0)?;
    let upper = bound(flags & 0x10 != 0)?;
    Some(format!(
        "{}{lower},{upper}{}",
        if flags & 0x02 != 0 { '[' } else { '(' },
        if flags & 0x04 != 0 { ']' } else { ')' }
    ))
}

fn read_i32(bytes: &[u8], at: usize) -> Option<i32> {
    Some(i32::from_be_bytes(
        bytes.get(at..at.checked_add(4)?)?.try_into().ok()?,
    ))
}

fn read_u32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        bytes.get(at..at.checked_add(4)?)?.try_into().ok()?,
    ))
}

fn read_element<'a>(bytes: &'a [u8], at: &mut usize) -> Option<Option<&'a [u8]>> {
    let len = read_i32(bytes, *at)?;
    *at = at.checked_add(4)?;
    if len == -1 {
        return Some(None);
    }
    let len = usize::try_from(len).ok()?;
    let end = at.checked_add(len)?;
    let data = bytes.get(*at..end)?;
    *at = end;
    Some(Some(data))
}
