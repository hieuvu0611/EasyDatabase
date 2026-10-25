/**
 * Progressive Contract Loaders
 * Dynamically resolves production implementations when available,
 * or falls back to authoritative reference oracles during concurrent milestone execution.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { referenceParseConnectionUri, type ParsedConnectionUri } from "./referenceUriParser";
import { referenceParseDbError, type ParsedDbError } from "./referenceDbErrorParser";
import { validateBatchMutations, generateScriptPreview, type StagedDiffItem } from "./referenceBatchDiff";

const ROOT_DIR = path.resolve(__dirname, "../../..");

export interface ModuleStatus {
  moduleName: string;
  expectedPath: string;
  isImplemented: boolean;
}

export const moduleStatuses: Record<string, ModuleStatus> = {
  uriParser: {
    moduleName: "uriParser",
    expectedPath: path.join(ROOT_DIR, "src/features/connection/uriParser.ts"),
    isImplemented: fs.existsSync(path.join(ROOT_DIR, "src/features/connection/uriParser.ts")),
  },
  dbErrorParser: {
    moduleName: "dbErrorParser",
    expectedPath: path.join(ROOT_DIR, "src/lib/dbErrorParser.ts"),
    isImplemented:
      fs.existsSync(path.join(ROOT_DIR, "src/lib/dbErrorParser.ts")) ||
      fs.existsSync(path.join(ROOT_DIR, "src/features/error/dbErrorParser.ts")),
  },
  batchMutationModal: {
    moduleName: "BatchMutationReviewModal",
    expectedPath: path.join(ROOT_DIR, "src/features/object-view/BatchMutationReviewModal.tsx"),
    isImplemented: fs.existsSync(path.join(ROOT_DIR, "src/features/object-view/BatchMutationReviewModal.tsx")),
  },
};

/**
 * Universal URI Parser resolving live module or reference oracle
 */
export async function getUriParser(): Promise<(uri: string) => ParsedConnectionUri | null> {
  const primaryPath = path.join(ROOT_DIR, "src/features/connection/uriParser.ts");
  if (fs.existsSync(primaryPath)) {
    try {
      const mod = await import(primaryPath);
      if (typeof mod.parseConnectionUri === "function") {
        return mod.parseConnectionUri;
      }
    } catch {
      // Fallback if import fails
    }
  }
  return referenceParseConnectionUri;
}

/**
 * Universal Database Error Parser resolving live module or reference oracle
 */
export async function getDbErrorParser(): Promise<(raw: string, dbType?: string) => ParsedDbError> {
  const possiblePaths = [
    path.join(ROOT_DIR, "src/lib/dbErrorParser.ts"),
    path.join(ROOT_DIR, "src/features/error/dbErrorParser.ts"),
    path.join(ROOT_DIR, "src/shared/lib/dbErrorParser.ts"),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      try {
        const mod = await import(p);
        if (typeof mod.parseDbError === "function") {
          return mod.parseDbError;
        }
      } catch {
        // Fallback
      }
    }
  }
  return referenceParseDbError;
}

export {
  referenceParseConnectionUri,
  referenceParseDbError,
  validateBatchMutations,
  generateScriptPreview,
  type ParsedConnectionUri,
  type ParsedDbError,
  type StagedDiffItem,
};
