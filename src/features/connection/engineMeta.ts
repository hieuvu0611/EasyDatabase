import type { DbType } from "../../shared/types";

export interface EngineMeta {
  label: string;
  /** Table export can emit SQL INSERT statements. */
  supportsSqlExport: boolean;
  /** Mock data can be generated (the backend can bulk-insert rows into a table/collection). */
  supportsMockData: boolean;
  /** Connection root lists databases/schemas before tables/collections/keys. */
  hasDatabaseLevel: boolean;
  /** Collections have no fixed columns: any field may be written (import maps every source field). */
  isFlexibleSchema: boolean;
}

export const ENGINE_META: Record<DbType, EngineMeta> = {
  postgres: { label: "PostgreSQL", supportsSqlExport: true, supportsMockData: true, hasDatabaseLevel: true, isFlexibleSchema: false },
  mysql: { label: "MySQL", supportsSqlExport: true, supportsMockData: true, hasDatabaseLevel: false, isFlexibleSchema: false },
  mongodb: { label: "MongoDB", supportsSqlExport: false, supportsMockData: true, hasDatabaseLevel: true, isFlexibleSchema: true },
  redis: { label: "Redis", supportsSqlExport: false, supportsMockData: false, hasDatabaseLevel: true, isFlexibleSchema: false },
};

/** Engines whose connection root lists databases/schemas before tables. */
export const hasDatabaseLevel = (engine: string): boolean =>
  Boolean(ENGINE_META[engine as DbType]?.hasDatabaseLevel);

/** ds `Engine` id for a backend `DbType` (ds uses "mongo", backend "mongodb"). */
export function toDsEngine(dbType: DbType): "postgres" | "mysql" | "mongo" | "redis" {
  return dbType === "mongodb" ? "mongo" : dbType;
}

/** Persisted `environment_color` per environment tag (backend data, mirrors the ds status tokens). */
export const ENV_COLORS = {
  development: "#10b981",
  staging: "#f59e0b",
  production: "#ef4444",
} as const;

/** Connection-string placeholder shown in the URL tab, per engine. */
export const URI_PLACEHOLDER: Record<DbType, string> = {
  postgres: "postgresql://user:password@localhost:5432/mydb",
  mysql: "mysql://user:password@localhost:3306/mydb",
  mongodb: "mongodb://user:password@localhost:27017/mydb",
  redis: "redis://:password@localhost:6379/0",
};
