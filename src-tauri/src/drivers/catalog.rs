//! Engine-neutral helpers for building the global-search catalog.

use crate::model::{CatalogEntry, CatalogKind};

/// Max (table, column) rows fetched by SQL engines for one catalog.
pub(crate) const CATALOG_ROW_LIMIT: i64 = 50_000;
/// Max collections gathered across all Mongo databases.
pub(crate) const CATALOG_ENTRY_LIMIT: usize = 5_000;

/// One row of `information_schema.tables LEFT JOIN columns`, ordered by table then column.
pub(crate) struct CatalogRow {
    pub namespace: Option<String>,
    pub table: String,
    pub table_type: String,
    pub column: Option<String>,
}

#[must_use]
pub(crate) fn kind_from_table_type(table_type: &str) -> CatalogKind {
    if table_type.to_ascii_uppercase().contains("VIEW") {
        CatalogKind::View
    } else {
        CatalogKind::Table
    }
}

/// Fold consecutive rows of the same (namespace, table) into one entry.
#[must_use]
pub(crate) fn group_catalog_rows(rows: impl IntoIterator<Item = CatalogRow>) -> Vec<CatalogEntry> {
    let mut out: Vec<CatalogEntry> = Vec::new();
    for row in rows {
        let continues_last = out
            .last()
            .is_some_and(|e| e.name == row.table && e.namespace == row.namespace);
        if !continues_last {
            out.push(CatalogEntry {
                kind: kind_from_table_type(&row.table_type),
                namespace: row.namespace,
                name: row.table,
                columns: Vec::new(),
            });
        }
        if let (Some(col), Some(entry)) = (row.column, out.last_mut()) {
            entry.columns.push(col);
        }
    }
    out
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn row(ns: Option<&str>, table: &str, ty: &str, col: Option<&str>) -> CatalogRow {
        CatalogRow {
            namespace: ns.map(str::to_string),
            table: table.into(),
            table_type: ty.into(),
            column: col.map(str::to_string),
        }
    }

    #[test]
    fn groups_consecutive_columns_under_one_table() {
        let rows = vec![
            row(Some("public"), "users", "BASE TABLE", Some("id")),
            row(Some("public"), "users", "BASE TABLE", Some("email")),
        ];
        let out = group_catalog_rows(rows);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].columns, vec!["id", "email"]);
        assert_eq!(out[0].kind, CatalogKind::Table);
    }

    #[test]
    fn keeps_same_table_name_in_different_schemas_separate() {
        let rows = vec![
            row(Some("a"), "users", "BASE TABLE", Some("id")),
            row(Some("b"), "users", "BASE TABLE", Some("id")),
        ];
        let out = group_catalog_rows(rows);
        assert_eq!(out.len(), 2);
        assert_eq!(out[1].namespace.as_deref(), Some("b"));
    }

    #[test]
    fn marks_views_and_system_views() {
        assert_eq!(kind_from_table_type("VIEW"), CatalogKind::View);
        assert_eq!(kind_from_table_type("SYSTEM VIEW"), CatalogKind::View);
        assert_eq!(kind_from_table_type("FOREIGN TABLE"), CatalogKind::Table);
    }

    #[test]
    fn table_without_columns_has_empty_column_list() {
        let out = group_catalog_rows(vec![row(None, "empty", "BASE TABLE", None)]);
        assert!(out[0].columns.is_empty());
    }

    #[test]
    fn serializes_kind_as_lowercase() {
        let json = serde_json::to_string(&CatalogKind::Collection).unwrap();
        assert_eq!(json, "\"collection\"");
    }
}
