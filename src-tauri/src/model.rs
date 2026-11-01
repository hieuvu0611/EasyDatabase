use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Clone, Debug)]
pub struct StatementLog {
    pub sql: String,
    pub rows_affected: Option<u64>,
    pub rows_count: Option<usize>,
    pub elapsed_ms: u64,
    pub status: String,
    pub error: Option<String>,
}

/// One result row. Cell `i` belongs to `QueryResult::columns[i]` — rows are
/// positional so duplicate column names (`SELECT a.id, b.id`) survive the IPC hop.
pub type Row = Vec<Value>;

#[derive(Serialize, Default)]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Row>,
    pub rows_affected: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_log: Option<Vec<StatementLog>>,
}

impl QueryResult {
    /// A one-row, one-column result (status payloads: counts, inserted ids).
    #[must_use]
    pub fn single(column: &str, value: Value, rows_affected: Option<u64>) -> Self {
        Self {
            columns: vec![column.to_string()],
            rows: vec![vec![value]],
            rows_affected,
            execution_log: None,
        }
    }

    /// Position of the first column named `name` (duplicates resolve to the first).
    #[must_use]
    pub fn column_index(&self, name: &str) -> Option<usize> {
        self.columns.iter().position(|c| c == name)
    }

    /// Cell at `row` for the first column named `column`.
    #[must_use]
    pub fn cell(&self, row: usize, column: &str) -> Option<&Value> {
        let idx = self.column_index(column)?;
        self.rows.get(row)?.get(idx)
    }
}

#[derive(Serialize)]
pub struct TableInfo {
    pub name: String,
}

/// Tables of a namespace plus whether the engine stopped listing early (e.g. a capped Redis SCAN).
#[derive(Serialize)]
pub struct TableListing {
    pub tables: Vec<TableInfo>,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct SchemaInfo {
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub is_pk: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct TableSchemaInfo {
    pub table_name: String,
    pub columns: Vec<ColumnInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub indexes: Vec<IndexInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub foreign_keys: Vec<ForeignKeyInfo>,
}

/// Kind of a searchable schema object.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CatalogKind {
    Table,
    View,
    Collection,
}

/// One table/view/collection with its column names, for global search.
/// `namespace` is the schema (Postgres) or database (Mongo); `None` for flat engines (MySQL).
#[derive(Serialize, Clone, Debug)]
pub struct CatalogEntry {
    pub namespace: Option<String>,
    pub name: String,
    pub kind: CatalogKind,
    pub columns: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct DependencyInfo {
    pub object_name: String,
    pub object_type: String, // "View" | "Procedure" | "Function"
    pub old_definition: String,
    pub new_definition: String,
}

#[derive(Serialize, Clone)]
pub struct RefactorPreview {
    pub dependencies: Vec<DependencyInfo>,
    pub generated_ddl: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct IndexInfo {
    pub name: String,
    pub columns: String,
    pub is_unique: bool,
    pub index_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub definition: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct ForeignKeyInfo {
    pub name: String,
    pub columns: String,
    pub referenced_table: String,
    pub referenced_columns: String,
    #[serde(default)]
    pub on_update: Option<String>,
    #[serde(default)]
    pub on_delete: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct SshTunnelConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default = "default_ssh_auth_method")]
    pub auth_method: String, // "password" | "key_file" | "agent"
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub key_file_path: Option<String>,
    #[serde(default)]
    pub key_passphrase: Option<String>,
}

impl std::fmt::Debug for SshTunnelConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshTunnelConfig")
            .field("enabled", &self.enabled)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("auth_method", &self.auth_method)
            .field("password", &"<redacted>")
            .field("key_file_path", &self.key_file_path)
            .field("key_passphrase", &"<redacted>")
            .finish()
    }
}

fn default_ssh_port() -> u16 {
    22
}

fn default_ssh_auth_method() -> String {
    "password".to_string()
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct SslConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_ssl_mode")]
    pub mode: String, // "disable" | "prefer" | "require" | "verify-ca" | "verify-full"
    #[serde(default)]
    pub ca_cert_path: Option<String>,
    #[serde(default)]
    pub client_cert_path: Option<String>,
    #[serde(default)]
    pub client_key_path: Option<String>,
    #[serde(default)]
    pub skip_verify: bool,
}

fn default_ssl_mode() -> String {
    "prefer".to_string()
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct AdvancedConnectionConfig {
    #[serde(default)]
    pub query_timeout_sec: Option<u64>,
    #[serde(default)]
    pub connect_timeout_sec: Option<u64>,
    #[serde(default)]
    pub keep_alive_sec: Option<u64>,
    #[serde(default)]
    pub max_pool_size: Option<u32>,
    #[serde(default)]
    pub auto_commit: bool,
    #[serde(default)]
    pub init_sql: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default = "default_env_tag")]
    pub environment_tag: String, // "development" | "staging" | "production"
    #[serde(default = "default_env_color")]
    pub environment_color: String, // Hex color code for safety warnings
}

fn default_env_tag() -> String {
    "development".to_string()
}

fn default_env_color() -> String {
    "#3b82f6".to_string()
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct SchemaFilterConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub include_schemas: Vec<String>,
    #[serde(default)]
    pub exclude_schemas: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct ConnectionConfig {
    pub id: String,
    pub name: String,
    pub db_type: String,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub connection_string: String,
    #[serde(default)]
    pub ssh_tunnel: Option<SshTunnelConfig>,
    #[serde(default)]
    pub ssl: Option<SslConfig>,
    #[serde(default)]
    pub advanced: Option<AdvancedConnectionConfig>,
    #[serde(default)]
    pub schema_filter: Option<SchemaFilterConfig>,
    #[serde(default)]
    pub group: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct ConnectionMeta {
    pub id: String,
    pub name: String,
    pub db_type: String,
}

/// Input for inserting a row
#[derive(Deserialize, Clone)]
pub struct InsertRowInput {
    pub table: String,
    #[serde(default)]
    pub namespace: Option<String>,
    pub values: serde_json::Map<String, serde_json::Value>,
}

/// Input for updating a row
#[derive(Deserialize, Clone, Default)]
pub struct UpdateRowInput {
    pub table: String,
    #[serde(default)]
    pub namespace: Option<String>,
    #[serde(default)]
    pub pk_column: String,
    #[serde(default)]
    pub pk_value: serde_json::Value,
    #[serde(default)]
    pub pk_columns: Vec<String>,
    #[serde(default)]
    pub pk_values: Vec<serde_json::Value>,
    pub values: serde_json::Map<String, serde_json::Value>,
    /// Values the changed columns must still hold; when non-empty the update only matches the
    /// row if they do (NULL-safe), so a concurrent change is detected instead of overwritten.
    #[serde(default)]
    pub expected: serde_json::Map<String, serde_json::Value>,
}

/// Input for deleting a row
#[derive(Deserialize, Clone, Default)]
pub struct DeleteRowInput {
    pub table: String,
    #[serde(default)]
    pub namespace: Option<String>,
    #[serde(default)]
    pub pk_column: String,
    #[serde(default)]
    pub pk_value: serde_json::Value,
    #[serde(default)]
    pub pk_columns: Vec<String>,
    #[serde(default)]
    pub pk_values: Vec<serde_json::Value>,
}

fn resolve_pk_pairs<'a>(
    pk_column: &'a str,
    pk_value: &'a serde_json::Value,
    pk_columns: &'a [String],
    pk_values: &'a [serde_json::Value],
) -> Result<Vec<(&'a str, &'a serde_json::Value)>, crate::error::AppError> {
    if !pk_columns.is_empty() || !pk_values.is_empty() {
        if pk_columns.is_empty() || pk_columns.len() != pk_values.len() {
            return Err(crate::error::AppError::new(
                "Primary key columns and values must be non-empty and have the same length.",
            ));
        }
        return Ok(pk_columns
            .iter()
            .map(String::as_str)
            .zip(pk_values.iter())
            .collect());
    }
    if pk_column.trim().is_empty() {
        return Err(crate::error::AppError::new(
            "Primary key column cannot be empty.",
        ));
    }
    Ok(vec![(pk_column, pk_value)])
}

impl UpdateRowInput {
    pub fn pk_pairs(&self) -> Result<Vec<(&str, &serde_json::Value)>, crate::error::AppError> {
        resolve_pk_pairs(
            &self.pk_column,
            &self.pk_value,
            &self.pk_columns,
            &self.pk_values,
        )
    }

    #[must_use]
    pub fn pk_display(&self) -> String {
        if !self.pk_values.is_empty() {
            serde_json::Value::Array(self.pk_values.clone()).to_string()
        } else {
            self.pk_value.to_string()
        }
    }
}

impl DeleteRowInput {
    pub fn pk_pairs(&self) -> Result<Vec<(&str, &serde_json::Value)>, crate::error::AppError> {
        resolve_pk_pairs(
            &self.pk_column,
            &self.pk_value,
            &self.pk_columns,
            &self.pk_values,
        )
    }
}

/// Result for execute operations (INSERT/UPDATE/DELETE/DDL)
#[derive(Serialize)]
#[allow(dead_code)]
pub struct ExecResult {
    pub rows_affected: u64,
}

/// Input for inserting a MongoDB document
#[derive(Deserialize)]
pub struct InsertDocumentInput {
    pub collection: String,
    #[serde(default)]
    pub namespace: Option<String>,
    pub document: serde_json::Map<String, serde_json::Value>,
}

/// Input for updating MongoDB documents
#[derive(Deserialize)]
pub struct UpdateDocumentInput {
    pub collection: String,
    #[serde(default)]
    pub namespace: Option<String>,
    pub filter: serde_json::Map<String, serde_json::Value>,
    pub update: serde_json::Map<String, serde_json::Value>,
    #[allow(dead_code)]
    pub upsert: Option<bool>,
}

/// Input for deleting MongoDB documents
#[derive(Deserialize)]
pub struct DeleteDocumentInput {
    pub collection: String,
    #[serde(default)]
    pub namespace: Option<String>,
    pub filter: serde_json::Map<String, serde_json::Value>,
}

/// Input for replacing a MongoDB document
#[derive(Deserialize)]
pub struct ReplaceDocumentInput {
    pub collection: String,
    #[serde(default)]
    pub namespace: Option<String>,
    pub filter: serde_json::Map<String, serde_json::Value>,
    pub replacement: serde_json::Map<String, serde_json::Value>,
    #[allow(dead_code)]
    pub upsert: Option<bool>,
}

/// Input for executing batch operations atomically in a transaction
#[derive(Deserialize, Clone)]
pub struct BatchEditInput {
    pub table: String,
    #[serde(default)]
    pub namespace: Option<String>,
    pub updates: Vec<UpdateRowInput>,
    pub inserts: Vec<InsertRowInput>,
    pub deletes: Vec<DeleteRowInput>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ColumnDiff {
    pub name: String,
    pub diff_type: String, // "ADD", "DROP", "ALTER"
    pub old_data_type: Option<String>,
    pub new_data_type: Option<String>,
    pub old_nullable: Option<bool>,
    pub new_nullable: Option<bool>,
    #[serde(default)]
    pub old_is_pk: Option<bool>,
    #[serde(default)]
    pub is_pk: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq, Eq)]
pub struct IndexDiff {
    pub name: String,
    pub diff_type: String, // "ADD", "DROP", "ALTER"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_index: Option<IndexInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_index: Option<IndexInfo>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq, Eq)]
pub struct ForeignKeyDiff {
    pub name: String,
    pub diff_type: String, // "ADD", "DROP", "ALTER"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_fk: Option<ForeignKeyInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_fk: Option<ForeignKeyInfo>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq, Eq)]
pub struct TableDiff {
    pub name: String,
    pub diff_type: String, // "CREATE", "DROP", "ALTER", "EQUAL"
    pub columns: Vec<ColumnDiff>,
    #[serde(default)]
    pub pk_columns: Vec<String>,
    #[serde(default)]
    pub index_diffs: Vec<IndexDiff>,
    #[serde(default)]
    pub fk_diffs: Vec<ForeignKeyDiff>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SchemaDiffResult {
    pub tables: Vec<TableDiff>,
    pub source_engine: String,
    pub target_engine: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SchemaSyncOptions {
    #[serde(default = "default_true")]
    pub include_drops: bool,
    #[serde(default)]
    pub selected_tables: Option<Vec<String>>,
}

impl Default for SchemaSyncOptions {
    fn default() -> Self {
        Self {
            include_drops: true,
            selected_tables: None,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RowUpdateDiff {
    pub pk_value: serde_json::Value,
    #[serde(default)]
    pub pk_values: serde_json::Map<String, serde_json::Value>,
    pub changed_columns: serde_json::Map<String, serde_json::Value>, // Column name -> New Value
    pub old_columns: serde_json::Map<String, serde_json::Value>,     // Column name -> Old Value
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct TableDataDiff {
    pub table_name: String,
    pub pk_column: String,
    #[serde(default)]
    pub pk_columns: Vec<String>,
    pub inserts: Vec<serde_json::Map<String, serde_json::Value>>,
    pub updates: Vec<RowUpdateDiff>,
    pub deletes: Vec<serde_json::Value>, // Array of Primary Key values
    #[serde(default)]
    pub delete_keys: Vec<serde_json::Map<String, serde_json::Value>>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DataSyncOptions {
    #[serde(default = "default_true")]
    pub include_deletes: bool,
}

impl Default for DataSyncOptions {
    fn default() -> Self {
        Self {
            include_deletes: true,
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use serde_json::json;

    fn dup_result() -> QueryResult {
        QueryResult {
            columns: vec!["id".into(), "id".into(), "name".into()],
            rows: vec![vec![json!(1), json!(2), json!("a")]],
            rows_affected: None,
            execution_log: None,
        }
    }

    #[test]
    fn serializes_rows_as_positional_arrays_keeping_duplicate_columns() {
        let value = serde_json::to_value(dup_result()).unwrap();
        assert_eq!(
            value,
            json!({ "columns": ["id", "id", "name"], "rows": [[1, 2, "a"]], "rows_affected": null })
        );
    }

    #[test]
    fn column_index_and_cell_resolve_first_duplicate() {
        let res = dup_result();
        assert_eq!(res.column_index("id"), Some(0));
        assert_eq!(res.column_index("missing"), None);
        assert_eq!(res.cell(0, "name"), Some(&json!("a")));
        assert_eq!(res.cell(0, "id"), Some(&json!(1)));
        assert_eq!(res.cell(1, "id"), None);
    }

    #[test]
    fn single_builds_one_by_one_result() {
        let res = QueryResult::single("count", json!(7), Some(7));
        assert_eq!(res.columns, vec!["count".to_string()]);
        assert_eq!(res.rows, vec![vec![json!(7)]]);
        assert_eq!(res.rows_affected, Some(7));
        assert!(res.execution_log.is_none());
    }
}
