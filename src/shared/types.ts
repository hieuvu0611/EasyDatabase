export type DbType = "postgres" | "mysql" | "mongodb" | "redis";

export interface SshTunnelConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  auth_method: "password" | "key_file" | "agent";
  password?: string;
  key_file_path?: string;
  key_passphrase?: string;
}

export interface SslConfig {
  enabled: boolean;
  mode: "disable" | "prefer" | "require" | "verify-ca" | "verify-full";
  ca_cert_path?: string;
  client_cert_path?: string;
  client_key_path?: string;
  skip_verify: boolean;
}

export interface AdvancedConnectionConfig {
  query_timeout_sec?: number;
  keep_alive_sec?: number;
  max_pool_size?: number;
  auto_commit: boolean;
  init_sql?: string;
  read_only: boolean;
  environment_tag: "development" | "staging" | "production";
  environment_color: string;
}

export interface SchemaFilterConfig {
  enabled: boolean;
  include_schemas: string[];
  exclude_schemas: string[];
}

export interface ConnectionConfig {
  id: string;
  name: string;
  db_type: DbType;
  // postgres / mysql
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  // mongodb — used instead of the host/port fields above
  connection_string: string;
  ssh_tunnel?: SshTunnelConfig;
  ssl?: SslConfig;
  advanced?: AdvancedConnectionConfig;
  schema_filter?: SchemaFilterConfig;
  group?: string;
}

export interface ConnectionMeta {
  id: string;
  name: string;
  db_type: DbType;
}

export const DEFAULT_PORTS: Record<DbType, number> = {
  postgres: 5432,
  mysql: 3306,
  mongodb: 27017,
  redis: 6379,
};

export interface SchemaInfo {
  name: string;
}

export interface TableInfo {
  name: string;
}

/** Tables plus whether the engine stopped listing early (Redis caps its key SCAN). */
export interface TableListing {
  tables: TableInfo[];
  truncated: boolean;
}

export type CatalogKind = "table" | "view" | "collection";

export interface CatalogEntry {
  namespace: string | null;
  name: string;
  kind: CatalogKind;
  columns: string[];
}

export interface ColumnInfo {
  name: string;
  data_type: string;
  nullable: boolean;
  is_pk: boolean;
}

export interface IndexInfo {
  name: string;
  columns: string;
  is_unique: boolean;
  index_type: string;
  definition?: string;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string;
  referenced_table: string;
  referenced_columns: string;
  on_update: string | null;
  on_delete: string | null;
}

export interface StatementLog {
  sql: string;
  rows_affected: number | null;
  rows_count: number | null;
  elapsed_ms: number;
  status: "success" | "error" | "warning";
  error?: string;
}

/** One result row; cell `i` belongs to `QueryResult.columns[i]` (mirrors Rust `model::Row`). */
export type Row = readonly unknown[];

export interface QueryResult {
  columns: string[];
  /** Positional rows aligned with `columns` — use `src/shared/resultSet.ts` helpers to read. */
  rows: Row[];
  rows_affected: number | null;
  execution_log?: StatementLog[];
}

// ============================================
// Edit Types - Inline data editing
// ============================================

export type EditAction = "insert" | "update" | "delete";

export interface CellEdit {
  rowIndex: number;
  columnName: string;
  originalValue: unknown;
  newValue: unknown;
}

export interface RowEdit {
  rowIndex: number;
  action: EditAction;
  tableName: string;
  primaryKey: Record<string, unknown>;
  changes: CellEdit[];
}

export interface EditConfirmation {
  connectionId: string;
  tableName: string;
  edits: RowEdit[];
}

export interface InsertRowInput {
  table: string;
  namespace?: string;
  values: Record<string, unknown>;
}

export interface UpdateRowInput {
  table: string;
  namespace?: string;
  pk_column?: string;
  pk_value?: unknown;
  pk_columns?: string[];
  pk_values?: unknown[];
  values: Record<string, unknown>;
  expected?: Record<string, unknown>;
}

export interface DeleteRowInput {
  table: string;
  namespace?: string;
  pk_column?: string;
  pk_value?: unknown;
  pk_columns?: string[];
  pk_values?: unknown[];
}

export interface BatchEditInput {
  table: string;
  namespace?: string;
  updates: UpdateRowInput[];
  inserts: InsertRowInput[];
  deletes: DeleteRowInput[];
}

export interface AuditEntry {
  timestamp: string;
  conn_id: string;
  sql: string;
}

// ============================================
// Compare & Sync Types
// ============================================

export interface ColumnDiff {
  name: string;
  diff_type: "ADD" | "DROP" | "ALTER";
  old_data_type?: string;
  new_data_type?: string;
  old_nullable?: boolean;
  new_nullable?: boolean;
  old_is_pk?: boolean;
  is_pk?: boolean;
}

export interface IndexDiff {
  name: string;
  diff_type: "ADD" | "DROP" | "ALTER";
  old_index?: IndexInfo;
  new_index?: IndexInfo;
}

export interface ForeignKeyDiff {
  name: string;
  diff_type: "ADD" | "DROP" | "ALTER";
  old_fk?: ForeignKeyInfo;
  new_fk?: ForeignKeyInfo;
}

export interface TableDiff {
  name: string;
  diff_type: "CREATE" | "DROP" | "ALTER" | "EQUAL";
  columns: ColumnDiff[];
  pk_columns?: string[];
  index_diffs?: IndexDiff[];
  fk_diffs?: ForeignKeyDiff[];
}

export interface SchemaDiffResult {
  tables: TableDiff[];
  source_engine: string;
  target_engine: string;
}

export interface SchemaSyncOptions {
  include_drops: boolean;
  selected_tables?: string[];
}

export interface RowUpdateDiff {
  pk_value: unknown;
  pk_values?: Record<string, unknown>;
  changed_columns: Record<string, unknown>;
  old_columns: Record<string, unknown>;
}

export interface TableDataDiff {
  table_name: string;
  pk_column: string;
  pk_columns?: string[];
  inserts: Record<string, unknown>[];
  updates: RowUpdateDiff[];
  deletes: unknown[];
  delete_keys?: Record<string, unknown>[];
  truncated?: boolean;
}

export interface DataSyncOptions {
  include_deletes: boolean;
}

export interface MockColumnConfig {
  name: string;
  generator_type: string;
  min_value?: number;
  max_value?: number;
  custom_list?: string[];
  null_percentage?: number;
  unique?: boolean;
  date_range?: string;
  text_sequence?: boolean;
  list_sequential?: boolean;
}

export interface MockGenerationOptions {
  count: number;
  populate_parents: boolean;
  locale?: string;
  columns: MockColumnConfig[];
}

