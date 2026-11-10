//! Identify structured PostgreSQL values that contain money.
use crate::error::AppError;
use sqlx::postgres::{PgTypeInfo, PgTypeKind};
use std::collections::HashSet;

#[must_use]
pub(super) fn contains_money(ty: &PgTypeInfo) -> bool {
    contains_money_inner(ty, 0)
}

fn contains_money_inner(ty: &PgTypeInfo, depth: usize) -> bool {
    if depth > 32 || ty.oid().is_some_and(|oid| oid.0 == 2249) {
        return true;
    }
    if ty.oid().is_some_and(|oid| oid.0 == 790) {
        return true;
    }
    match ty.kind() {
        PgTypeKind::Domain(inner) | PgTypeKind::Array(inner) | PgTypeKind::Range(inner) => {
            contains_money_inner(inner, depth + 1)
        }
        PgTypeKind::Composite(fields) => fields
            .iter()
            .any(|(_, field)| contains_money_inner(field, depth + 1)),
        _ => false,
    }
}

fn opaque_types(ty: &PgTypeInfo, depth: usize, out: &mut HashSet<i64>) {
    if depth > 32 {
        return;
    }
    match ty.kind() {
        PgTypeKind::Domain(inner) | PgTypeKind::Array(inner) | PgTypeKind::Range(inner) => {
            opaque_types(inner, depth + 1, out);
        }
        PgTypeKind::Composite(fields) => {
            for (_, field) in fields.iter() {
                opaque_types(field, depth + 1, out);
            }
        }
        PgTypeKind::Simple => {
            if let Some(oid) = ty.oid().filter(|oid| oid.0 >= 16384) {
                out.insert(i64::from(oid.0));
            }
        }
        _ => {}
    }
}

/// SQLx exposes custom multiranges as opaque types; inspect them before decoding.
pub(super) async fn reject_opaque_money<'a>(
    conn: &mut sqlx::PgConnection,
    types: impl IntoIterator<Item = &'a PgTypeInfo>,
) -> Result<(), AppError> {
    let mut oids = HashSet::new();
    for ty in types {
        opaque_types(ty, 0, &mut oids);
    }
    if oids.is_empty() {
        return Ok(());
    }
    let oids: Vec<i64> = oids.into_iter().collect();
    let found: bool = sqlx::query_scalar(r#"
        WITH RECURSIVE walk(root, oid, seen) AS (
            SELECT t.oid, t.oid, ARRAY[t.oid] FROM pg_catalog.pg_type t
            WHERE t.oid::bigint = ANY($1) AND t.typtype = 'm'
          UNION ALL
            SELECT w.root, child.oid, w.seen || child.oid
            FROM walk w JOIN pg_catalog.pg_type t ON t.oid = w.oid
            CROSS JOIN LATERAL (
                SELECT t.typbasetype AS oid WHERE t.typtype = 'd' AND t.typbasetype <> 0
                UNION ALL SELECT t.typelem WHERE t.typcategory = 'A' AND t.typelem <> 0
                UNION ALL SELECT a.atttypid FROM pg_catalog.pg_attribute a
                    WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
                UNION ALL SELECT r.rngsubtype FROM pg_catalog.pg_range r
                    WHERE r.rngtypid = t.oid OR (pg_catalog.to_jsonb(r)->>'rngmultitypid')::oid = t.oid
            ) child
            WHERE NOT child.oid = ANY(w.seen)
        )
        SELECT EXISTS (SELECT 1 FROM walk WHERE oid = 'pg_catalog.money'::regtype)
    "#).bind(&oids).fetch_one(conn).await.map_err(|err| {
        AppError::new(format!("Cannot inspect PostgreSQL multirange types: {err}"))
    })?;
    if found {
        return Err(AppError::new(
            "Cannot safely decode a PostgreSQL multirange containing money",
        ));
    }
    Ok(())
}
