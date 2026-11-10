//! SQL expressions for transferring money nested in composites and ranges.
use super::*;
use crate::drivers::sql_money::MoneyKind;

#[derive(Debug, sqlx::FromRow)]
struct TypeRow {
    oid: i64,
    namespace: String,
    name: String,
    kind: String,
    category: String,
    base: i64,
    element: i64,
    subtype: i64,
    attributes: sqlx::types::Json<Vec<(String, i64)>>,
}

const TYPES_SQL: &str = r#"
WITH RECURSIVE types(oid) AS (
    SELECT a.atttypid FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
  UNION
    SELECT child.oid FROM types w JOIN pg_catalog.pg_type t ON t.oid = w.oid
    CROSS JOIN LATERAL (
        SELECT t.typbasetype AS oid WHERE t.typtype = 'd' AND t.typbasetype <> 0
        UNION ALL SELECT t.typelem WHERE t.typcategory = 'A' AND t.typelem <> 0
        UNION ALL SELECT a.atttypid FROM pg_catalog.pg_attribute a
            WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
        UNION ALL SELECT r.rngsubtype FROM pg_catalog.pg_range r
            WHERE r.rngtypid = t.oid OR (pg_catalog.to_jsonb(r)->>'rngmultitypid')::oid = t.oid
    ) child
)
SELECT t.oid::bigint AS oid, n.nspname::text AS namespace, t.typname::text AS name,
       t.typtype::text AS kind, t.typcategory::text AS category,
       t.typbasetype::bigint AS base, t.typelem::bigint AS element,
       COALESCE(r.rngsubtype, 0)::bigint AS subtype,
       COALESCE((SELECT jsonb_agg(jsonb_build_array(a.attname, a.atttypid::bigint) ORDER BY a.attnum)
           FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.typrelid
           AND a.attnum > 0 AND NOT a.attisdropped), '[]'::jsonb) AS attributes
FROM types w JOIN pg_catalog.pg_type t ON t.oid = w.oid
JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_range r ON r.rngtypid = t.oid OR (pg_catalog.to_jsonb(r)->>'rngmultitypid')::oid = t.oid
"#;

pub(super) async fn expressions(
    pool: &sqlx::PgPool,
    schema: &str,
    table: &str,
    nested_columns: &std::collections::HashSet<String>,
) -> Result<HashMap<String, String>, AppError> {
    let rows: Vec<TypeRow> = sqlx::query_as(TYPES_SQL)
        .bind(schema)
        .bind(table)
        .fetch_all(pool)
        .await?;
    let types: HashMap<i64, TypeRow> = rows.into_iter().map(|row| (row.oid, row)).collect();
    let columns: Vec<(String, i64)> = sqlx::query_as(
        "SELECT a.attname::text, a.atttypid::bigint FROM pg_catalog.pg_attribute a \
         JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped",
    )
    .bind(schema)
    .bind(table)
    .fetch_all(pool)
    .await?;
    let mut remaining_nodes = 2048;
    columns
        .into_iter()
        .filter(|(name, _)| nested_columns.contains(name))
        .map(|(name, oid)| {
            let value = postgres_backup::quote_ident(&name);
            Ok((
                name,
                expression(&types, oid, &value, schema, 0, &mut remaining_nodes)?,
            ))
        })
        .collect()
}

fn expression(
    types: &HashMap<i64, TypeRow>,
    oid: i64,
    value: &str,
    schema: &str,
    depth: usize,
    remaining_nodes: &mut usize,
) -> Result<String, AppError> {
    if depth > 32 {
        return Err(AppError::new(
            "PostgreSQL transfer type nesting exceeds 32 levels",
        ));
    }
    *remaining_nodes = remaining_nodes
        .checked_sub(1)
        .ok_or_else(|| AppError::new("PostgreSQL transfer type is too complex"))?;
    let ty = types
        .get(&oid)
        .ok_or_else(|| AppError::new("PostgreSQL transfer type metadata is incomplete"))?;
    if !contains_money(types, oid, &mut std::collections::HashSet::new()) {
        return Ok(format!("to_jsonb(({value})::text)"));
    }
    if ty.kind == "d" {
        return expression(types, ty.base, value, schema, depth + 1, remaining_nodes);
    }
    if ty.namespace == "pg_catalog" && ty.name == "money" {
        return Ok(money_expression(value, MoneyKind::Scalar));
    }
    if ty.category == "A" && is_money(types, ty.element, depth + 1) {
        return Ok(money_expression(value, MoneyKind::Array));
    }
    let type_name = postgres_backup::text_literal(Some(&ty.name));
    let type_namespace = if ty.namespace == schema {
        "NULL".to_string()
    } else {
        postgres_backup::text_literal(Some(&ty.namespace))
    };
    if ty.kind == "c" {
        let fields = ty
            .attributes
            .0
            .iter()
            .map(|(name, field_oid)| {
                expression(
                    types,
                    *field_oid,
                    &format!("({value}).{}", postgres_backup::quote_ident(name)),
                    schema,
                    depth + 1,
                    remaining_nodes,
                )
            })
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        return Ok(format!("CASE WHEN ({value}) IS NOT DISTINCT FROM NULL THEN 'null'::jsonb ELSE jsonb_build_object('$ed_composite', jsonb_build_object('name', {type_name}, 'namespace', {type_namespace}, 'fields', jsonb_build_array({fields}))) END"));
    }
    if ty.kind == "r" && is_money(types, ty.subtype, depth + 1) {
        let lower = money_expression(&format!("lower({value})"), MoneyKind::Scalar);
        let upper = money_expression(&format!("upper({value})"), MoneyKind::Scalar);
        return Ok(format!("CASE WHEN ({value}) IS NULL THEN 'null'::jsonb ELSE jsonb_build_object('$ed_money_range', jsonb_build_object('name', {type_name}, 'namespace', {type_namespace}, 'empty', isempty({value}), 'lower', {lower}, 'upper', {upper}, 'lower_inc', lower_inc({value}), 'upper_inc', upper_inc({value}))) END"));
    }
    if ty.kind == "m" {
        return Err(AppError::new(
            "Cannot safely transfer PostgreSQL multiranges containing nested money",
        ));
    }
    Err(AppError::new(format!(
        "Cannot safely transfer nested money in PostgreSQL type '{}'",
        ty.name
    )))
}

fn is_money(types: &HashMap<i64, TypeRow>, oid: i64, depth: usize) -> bool {
    if depth > 32 {
        return false;
    }
    let Some(ty) = types.get(&oid) else {
        return false;
    };
    if ty.kind == "d" {
        return is_money(types, ty.base, depth + 1);
    }
    ty.namespace == "pg_catalog" && ty.name == "money"
}

fn contains_money(
    types: &HashMap<i64, TypeRow>,
    oid: i64,
    seen: &mut std::collections::HashSet<i64>,
) -> bool {
    if !seen.insert(oid) {
        return false;
    }
    let Some(ty) = types.get(&oid) else {
        return true;
    };
    (ty.namespace == "pg_catalog" && ty.name == "money")
        || (ty.base != 0 && contains_money(types, ty.base, seen))
        || (ty.category == "A" && ty.element != 0 && contains_money(types, ty.element, seen))
        || (ty.subtype != 0 && contains_money(types, ty.subtype, seen))
        || ty
            .attributes
            .0
            .iter()
            .any(|(_, child)| contains_money(types, *child, seen))
}

fn money_expression(value: &str, kind: MoneyKind) -> String {
    let (name, cast) = match kind {
        MoneyKind::Scalar => ("scalar", "numeric"),
        MoneyKind::Array => ("array", "numeric[]"),
    };
    format!("CASE WHEN ({value}) IS NULL THEN 'null'::jsonb ELSE jsonb_build_object('$easydatabase_money', jsonb_build_object('kind', '{name}', 'value', ({value})::{cast}::text)) END")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_array_element_metadata_is_not_treated_as_nested_money() {
        let point = TypeRow {
            oid: 600,
            namespace: "pg_catalog".into(),
            name: "point".into(),
            kind: "b".into(),
            category: "G".into(),
            base: 0,
            element: 701,
            subtype: 0,
            attributes: sqlx::types::Json(vec![]),
        };
        let types = HashMap::from([(point.oid, point)]);
        assert!(!contains_money(
            &types,
            600,
            &mut std::collections::HashSet::new()
        ));
    }
}
