import type { DbType } from "../../shared/types";

export interface EngineMeta {
  label: string;
  /** Table export can emit SQL INSERT statements. */
  supportsSqlExport: boolean;
  /** Mock data can be generated (the backend can bulk-insert rows into a table/collection). */
  supportsMockData: boolean;
}

export const ENGINE_META: Record<DbType, EngineMeta> = {
  postgres: { label: "PostgreSQL", supportsSqlExport: true, supportsMockData: true },
  mysql: { label: "MySQL", supportsSqlExport: true, supportsMockData: true },
  mongodb: { label: "MongoDB", supportsSqlExport: false, supportsMockData: true },
  redis: { label: "Redis", supportsSqlExport: false, supportsMockData: false },
};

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
