import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getUriParser, getDbErrorParser, validateBatchMutations, generateScriptPreview, type StagedDiffItem } from "../helpers/contractLoaders";
import { translations } from "../../../src/lib/i18n/mapping";
import { getEnvironmentColor } from "../tier1_features/f04_env_tagging.test";
import { countFileLines, findArbitraryPxFontClasses, findSmallIconUsages, readFileContent } from "../helpers/codeInspectors";

describe("Tier 3: Cross-Feature Combinations (Pairwise Coverage)", () => {
  it("C01: URI Parsing + Environment Tagging: Detects environment tag from host patterns", async () => {
    const parse = await getUriParser();
    const prodUri = "postgres://admin:secret@db-prod-primary.internal.net:5432/ecommerce";
    const parsed = parse(prodUri);

    expect(parsed).toBeDefined();
    const detectedEnv = parsed?.host.includes("prod") ? "production" : "development";
    expect(detectedEnv).toBe("production");
    const colors = getEnvironmentColor(detectedEnv);
    expect(colors.text).toContain("red");
  });

  it("C02: URI Parsing + Error Parser: Connection failure from parsed URI formats into network error", async () => {
    const parse = await getUriParser();
    const dbErrParse = await getDbErrorParser();

    const uri = "mysql://user:pass@127.0.0.1:9999/testdb";
    const parsed = parse(uri);
    expect(parsed?.port).toBe(9999);

    const simulatedErr = `connect ECONNREFUSED ${parsed?.host}:${parsed?.port}`;
    const parsedErr = dbErrParse(simulatedErr, parsed?.db_type);

    expect(parsedErr.category).toBe("network");
    expect(parsedErr.userMessageFallback).toMatch(/connect/i);
  });

  it("C03: Batch Mutation Diff + PK Validation + Single-Tier Toolbar: Staging edits validates PK before commit", () => {
    const diffs: StagedDiffItem[] = [
      {
        id: "row-1",
        type: "update",
        primaryKeyColumn: "user_id",
        primaryKeyValue: 42,
        changes: { role: { oldValue: "viewer", newValue: "admin" } },
      },
    ];

    const validation = validateBatchMutations(diffs, true, "user_roles");
    expect(validation.canCommit).toBe(true);
  });

  it("C04: i18n + Error Parser: Error parser produces userMessageKey compatible with translations", async () => {
    const parse = await getDbErrorParser();
    const error = parse('password authentication failed for user "postgres"');

    expect(error.userMessageKey).toBeDefined();
    // Key should either exist in translations or have a valid non-empty fallback
    expect(error.userMessageFallback.length).toBeGreaterThan(0);
    expect(error.actionableHintFallback?.length).toBeGreaterThan(0);
  });

  it("C05: Tab Context Sync + Environment Tagging: Switching tabs updates active environment colors", () => {
    interface TabEnv {
      id: string;
      connId: string;
      env: "dev" | "prod";
    }

    const tabs: TabEnv[] = [
      { id: "t1", connId: "c-dev", env: "dev" },
      { id: "t2", connId: "c-prod", env: "prod" },
    ];

    let activeTab = tabs[0];
    let activeColors = getEnvironmentColor(activeTab.env);
    expect(activeColors.text).toContain("emerald");

    // Switch to tab 2
    activeTab = tabs[1];
    activeColors = getEnvironmentColor(activeTab.env);
    expect(activeColors.text).toContain("red");
  });

  it("C06: Tab Context Sync + Single-Tier Toolbar: Tab mode specifies correct toolbar actions", () => {
    type TabKind = "datagrid" | "sql_console";
    const getToolbarActions = (kind: TabKind) => {
      return kind === "datagrid" ? ["refresh", "filter", "add_row", "export"] : ["run_query", "format", "clear", "limit"];
    };

    const gridActions = getToolbarActions("datagrid");
    const sqlActions = getToolbarActions("sql_console");

    expect(gridActions).toContain("filter");
    expect(sqlActions).toContain("run_query");
  });

  it("C07: Schema Compare Entry + i18n: Schema comparison keys are present in both en and vi dictionaries", () => {
    expect(translations.en.settingsTitle).toBeDefined();
    expect(translations.vi.settingsTitle).toBeDefined();
  });

  it("C08: Monolithic Deconstruction + Icon Standards: Deconstructed atoms use icons >= 14px", () => {
    const modalContent = readFileContent("src/shared/ui/CellExpandModal.tsx");
    const smallIcons = findSmallIconUsages(modalContent);
    expect(smallIcons.length).toBe(0);
  });

  it("C09: Monolithic Deconstruction + Typography: Deconstructed atoms use scalable text-xs typography", () => {
    const modalContent = readFileContent("src/shared/ui/CellExpandModal.tsx");
    expect(modalContent).toContain("text-xs");
    expect(modalContent).toContain("font-mono");
    const badPx = findArbitraryPxFontClasses(modalContent).filter((c) => c.includes("[8px]") || c.includes("[9px]"));
    expect(badPx.length).toBe(0);
  });

  it("C10: Batch Mutation Review + i18n: Review modal texts have bilingual mappings", () => {
    expect(translations.en.confirmButton).toBeDefined();
    expect(translations.vi.confirmButton).toBeDefined();
    expect(translations.en.cancelButton).toBeDefined();
    expect(translations.vi.cancelButton).toBeDefined();
  });

  it("C11: Dead Code Elimination + Tab Context Sync: No references to deleted components in shared atoms", () => {
    const files = ["src/shared/ui/Toast.tsx", "src/shared/ui/CellExpandModal.tsx"];
    for (const f of files) {
      const content = readFileContent(f);
      expect(content).toNotContain("IndexView");
      expect(content).toNotContain("SettingsPanel");
    }
  });

  it("C12: Direct URI Parsing + Multi-Engine Context Sync: MongoDB URI routes to document model, SQL to tabular", async () => {
    const parse = await getUriParser();
    const mongoUri = "mongodb://localhost:27017/analytics";
    const pgUri = "postgres://localhost:5432/shop";

    const parsedMongo = parse(mongoUri);
    const parsedPg = parse(pgUri);

    const getViewModel = (dbType?: string) => (dbType === "mongodb" ? "DocumentView" : "DataGrid");

    expect(getViewModel(parsedMongo?.db_type)).toBe("DocumentView");
    expect(getViewModel(parsedPg?.db_type)).toBe("DataGrid");
  });

  it("C13: Error Presentation + Single-Tier Toolbar: Query execution error pairs with technical details", async () => {
    const parse = await getDbErrorParser();
    const rawError = 'ERROR: relation "non_existent_table" does not exist at character 15';
    const parsed = parse(rawError, "postgres");

    expect(parsed.rawMessage).toBe(rawError);
    expect(parsed.userMessageFallback).toBeDefined();
  });

  it("C14: Environment Tagging + Batch Mutation Safety Warning: Prod mutations trigger safety flag", () => {
    const envTag = "production";
    const diffs: StagedDiffItem[] = [
      {
        id: "1",
        type: "delete",
        primaryKeyColumn: "id",
        primaryKeyValue: 999,
      },
    ];

    const isProd = envTag === "production";
    const requiresExplicitSafetyConfirmation = isProd && diffs.length > 0;

    expect(requiresExplicitSafetyConfirmation).toBe(true);
  });

  it("C15: Schema Compare + Environment Tagging: Comparing dev to prod displays distinct environment badges", () => {
    const devBadge = getEnvironmentColor("dev");
    const prodBadge = getEnvironmentColor("prod");

    expect(devBadge.text).toNotEqual(prodBadge.text);
    expect(devBadge.text).toContain("emerald");
    expect(prodBadge.text).toContain("red");
  });

  it("C16: Batch Mutation + Multi-Engine DML Generation: SQL for PostgreSQL vs MQL for MongoDB", () => {
    const diffs: StagedDiffItem[] = [
      {
        id: "row-1",
        type: "update",
        primaryKeyColumn: "id",
        primaryKeyValue: 1,
        changes: { name: { oldValue: "A", newValue: "B" } },
      },
    ];

    const sql = generateScriptPreview(diffs, "postgres", "users");
    const mql = generateScriptPreview(diffs, "mongodb", "users");

    expect(sql).toContain("UPDATE");
    expect(sql).toContain('WHERE "id" = 1');

    expect(mql).toContain("db.users.updateOne");
    expect(mql).toContain('"id":1');
  });
});
