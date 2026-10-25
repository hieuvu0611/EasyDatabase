/**
 * Authoritative Reference Oracle: Batch Mutation & Diff Review
 * Derived from PROJECT.md § Interface Contracts
 */

export interface StagedDiffItem {
  id: string;
  type: "insert" | "update" | "delete";
  primaryKeyColumn?: string;
  primaryKeyValue?: any;
  changes?: Record<string, { oldValue: any; newValue: any }>;
  fullRow?: Record<string, any>;
}

export interface BatchValidationResult {
  isValid: boolean;
  canCommit: boolean;
  errors: string[];
  warnings: string[];
  summary: {
    inserts: number;
    updates: number;
    deletes: number;
    total: number;
  };
}

export function validateBatchMutations(
  diffs: StagedDiffItem[],
  hasPrimaryKey: boolean,
  tableName: string
): BatchValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let inserts = 0;
  let updates = 0;
  let deletes = 0;

  if (!hasPrimaryKey) {
    errors.push(`Table "${tableName}" does not have a primary key. In-place updates and deletions are unsafe.`);
  }

  for (const diff of diffs) {
    if (diff.type === "insert") {
      inserts++;
      if (!diff.fullRow || Object.keys(diff.fullRow).length === 0) {
        errors.push(`Insert row (${diff.id}) has no column data.`);
      }
    } else if (diff.type === "update") {
      updates++;
      if (hasPrimaryKey && (diff.primaryKeyValue === undefined || diff.primaryKeyValue === null)) {
        errors.push(`Update item (${diff.id}) is missing a primary key value.`);
      }
      if (!diff.changes || Object.keys(diff.changes).length === 0) {
        warnings.push(`Update item (${diff.id}) has no modified columns.`);
      }
    } else if (diff.type === "delete") {
      deletes++;
      if (hasPrimaryKey && (diff.primaryKeyValue === undefined || diff.primaryKeyValue === null)) {
        errors.push(`Delete item (${diff.id}) is missing a primary key value.`);
      }
    }
  }

  const isValid = errors.length === 0;
  const canCommit = isValid && diffs.length > 0;

  return {
    isValid,
    canCommit,
    errors,
    warnings,
    summary: {
      inserts,
      updates,
      deletes,
      total: diffs.length,
    },
  };
}

export function generateScriptPreview(
  diffs: StagedDiffItem[],
  dbType: string,
  tableName: string
): string {
  const isMongo = dbType === "mongodb";
  const statements: string[] = [];

  for (const diff of diffs) {
    if (isMongo) {
      if (diff.type === "insert") {
        statements.push(`db.${tableName}.insertOne(${JSON.stringify(diff.fullRow || {})});`);
      } else if (diff.type === "update") {
        const updateDoc: Record<string, any> = {};
        if (diff.changes) {
          for (const [col, val] of Object.entries(diff.changes)) {
            updateDoc[col] = val.newValue;
          }
        }
        const filter = { [diff.primaryKeyColumn || "_id"]: diff.primaryKeyValue };
        statements.push(`db.${tableName}.updateOne(${JSON.stringify(filter)}, { $set: ${JSON.stringify(updateDoc)} });`);
      } else if (diff.type === "delete") {
        const filter = { [diff.primaryKeyColumn || "_id"]: diff.primaryKeyValue };
        statements.push(`db.${tableName}.deleteOne(${JSON.stringify(filter)});`);
      }
    } else {
      // SQL
      if (diff.type === "insert") {
        const cols = Object.keys(diff.fullRow || {});
        const vals = cols.map((c) => formatSqlVal(diff.fullRow?.[c]));
        statements.push(`INSERT INTO "${tableName}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${vals.join(", ")});`);
      } else if (diff.type === "update") {
        const sets: string[] = [];
        if (diff.changes) {
          for (const [col, val] of Object.entries(diff.changes)) {
            sets.push(`"${col}" = ${formatSqlVal(val.newValue)}`);
          }
        }
        const pkCol = diff.primaryKeyColumn || "id";
        statements.push(`UPDATE "${tableName}" SET ${sets.join(", ")} WHERE "${pkCol}" = ${formatSqlVal(diff.primaryKeyValue)};`);
      } else if (diff.type === "delete") {
        const pkCol = diff.primaryKeyColumn || "id";
        statements.push(`DELETE FROM "${tableName}" WHERE "${pkCol}" = ${formatSqlVal(diff.primaryKeyValue)};`);
      }
    }
  }

  return statements.join("\n");
}

function formatSqlVal(v: any): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return `'${String(v).replace(/'/g, "''")}'`;
}
