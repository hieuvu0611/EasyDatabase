import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@uiw/react-codemirror", () => ({
  default: ({
    value,
    onChange,
  }: {
    value: string;
    onChange?: (val: string) => void;
  }) => (
    <textarea
      data-testid="codemirror-editor"
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}));

const actionsMock = vi.hoisted(() => ({
  compareDbSchemas: vi.fn(),
  generateSchemaSyncScript: vi.fn(),
  compareDbTableData: vi.fn(),
  generateDataSyncScript: vi.fn(),
  executeSyncSql: vi.fn(),
}));

vi.mock("./actions", () => actionsMock);
vi.mock("../explorer/schemaApi", () => ({
  describeTable: vi.fn(),
}));
vi.mock("../../shared/ui/Toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

import { CompareSyncWorkspace } from "./CompareSyncWorkspace";
import { useConnectionStore } from "../connection/connectionStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";

describe("CompareSyncWorkspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS, language: "en" },
    });
    useConnectionStore.setState({
      activeConnections: [
        { id: "src-1", name: "Dev DB", db_type: "postgres", connected: true },
        { id: "tgt-1", name: "Stage DB", db_type: "postgres", connected: true },
        { id: "mongo-1", name: "Mongo Dev", db_type: "mongodb", connected: true },
        { id: "mongo-2", name: "Mongo Stage", db_type: "mongodb", connected: true },
        { id: "redis-1", name: "Redis Dev", db_type: "redis", connected: true },
        { id: "redis-2", name: "Redis Stage", db_type: "redis", connected: true },
      ],
      savedConnections: [
        {
          id: "src-1",
          name: "Dev DB",
          db_type: "postgres",
          database: "dev_db",
        },
        {
          id: "tgt-1",
          name: "Stage DB",
          db_type: "postgres",
          database: "stage_db",
          advanced: {
            read_only: false,
            environment_tag: "staging",
            ssl_mode: "prefer",
            ca_cert_path: "",
          },
        },
      ],
    });
  });

  it("allows selecting EQUAL tables for composite-PK Data Compare when schemas are identical", async () => {
    actionsMock.compareDbSchemas.mockResolvedValue({
      source_engine: "postgres",
      target_engine: "postgres",
      tables: [
        {
          name: "memberships",
          diff_type: "EQUAL",
          pk_columns: ["org_id", "user_id"],
          columns: [],
        },
      ],
    });
    actionsMock.generateSchemaSyncScript.mockResolvedValue("");
    actionsMock.compareDbTableData.mockResolvedValue({
      table_name: "memberships",
      pk_column: "org_id",
      pk_columns: ["org_id", "user_id"],
      inserts: [{ org_id: 10, user_id: 2, role: "editor" }],
      updates: [
        {
          pk_value: { org_id: 10, user_id: 1 },
          pk_values: { org_id: 10, user_id: 1 },
          changed_columns: { role: "admin" },
          old_columns: { role: "viewer" },
        },
      ],
      deletes: [{ org_id: 10, user_id: 3 }],
      delete_keys: [{ org_id: 10, user_id: 3 }],
      truncated: false,
    });
    actionsMock.generateDataSyncScript.mockResolvedValue(
      'UPDATE "memberships" SET "role" = \'admin\' WHERE "org_id" = 10 AND "user_id" = 1;'
    );

    render(<CompareSyncWorkspace sourceConnId="src-1" />);

    fireEvent.click(screen.getByRole("button", { name: /Compare Schemas/i }));

    // With 0 schema changes, EQUAL tables are collapsed into an "N equal" row
    expect(screen.queryByText("memberships")).toBeNull();
    fireEvent.click(await screen.findByText("1 equal"));
    expect(await screen.findByText("memberships")).toBeTruthy();

    fireEvent.click(screen.getByText("memberships"));
    fireEvent.click(
      screen.getByRole("tab", { name: /Data Sync Script \(DML\)/i })
    );

    await waitFor(() => {
      expect(actionsMock.compareDbTableData).toHaveBeenCalledWith(
        "src-1",
        "tgt-1",
        "memberships",
        ["org_id", "user_id"]
      );
    });

    // Visual row diff displays composite PK badge and old -> new values
    expect(await screen.findByText(/PK: org_id, user_id/)).toBeTruthy();
    expect(screen.getByText("viewer")).toBeTruthy();
    expect(screen.getByText("admin")).toBeTruthy();

    // Toggling Include DELETE statements regenerates DML with include_deletes: false
    const includeDeletesCheckbox = screen.getByRole("switch", {
      name: /Include DELETE statements/i,
    });
    fireEvent.click(includeDeletesCheckbox);

    await waitFor(() => {
      expect(actionsMock.generateDataSyncScript).toHaveBeenLastCalledWith(
        expect.objectContaining({ table_name: "memberships" }),
        "postgres",
        { include_deletes: false }
      );
    });
  });

  it("supports selective table checkboxes and toggling DROP statements in Schema Compare", async () => {
    actionsMock.compareDbSchemas.mockResolvedValue({
      source_engine: "postgres",
      target_engine: "postgres",
      tables: [
        {
          name: "users",
          diff_type: "CREATE",
          pk_columns: ["id"],
          columns: [
            {
              name: "id",
              diff_type: "ADD",
              new_data_type: "integer",
              new_nullable: false,
              is_pk: true,
            },
          ],
        },
        {
          name: "legacy_logs",
          diff_type: "DROP",
          pk_columns: [],
          columns: [],
        },
      ],
    });
    actionsMock.generateSchemaSyncScript.mockResolvedValue(
      'CREATE TABLE "users" ("id" integer NOT NULL);\nDROP TABLE "legacy_logs";'
    );

    render(<CompareSyncWorkspace sourceConnId="src-1" />);
    fireEvent.click(screen.getByRole("button", { name: /Compare Schemas/i }));

    expect(await screen.findByText("legacy_logs")).toBeTruthy();

    const includeDropsCheckbox = screen.getByRole("switch", {
      name: /Include DROP statements/i,
    });
    fireEvent.click(includeDropsCheckbox);

    await waitFor(() => {
      expect(actionsMock.generateSchemaSyncScript).toHaveBeenLastCalledWith(
        expect.anything(),
        {
          include_drops: false,
          selected_tables: ["users", "legacy_logs"],
        }
      );
    });
  });

  it("supports MongoDB and Redis connections in Schema and Data Compare & Sync", async () => {
    actionsMock.compareDbSchemas.mockResolvedValue({
      source_engine: "redis",
      target_engine: "redis",
      tables: [
        {
          name: "session:1",
          diff_type: "CREATE",
          pk_columns: ["Key"],
          columns: [
            {
              name: "Value",
              diff_type: "ADD",
              new_data_type: 'string_val:"active"',
              new_nullable: false,
              is_pk: false,
            },
          ],
        },
      ],
    });
    actionsMock.generateSchemaSyncScript.mockResolvedValue(
      'SET "session:1" "active"\n'
    );
    actionsMock.compareDbTableData.mockResolvedValue({
      table_name: "session:1",
      pk_column: "Key",
      pk_columns: ["Key"],
      inserts: [{ Key: "session:1", Value: "active" }],
      updates: [],
      deletes: [],
      delete_keys: [],
      truncated: false,
    });
    actionsMock.generateDataSyncScript.mockResolvedValue(
      'SET "session:1" "active"\n'
    );

    render(<CompareSyncWorkspace sourceConnId="redis-1" />);

    fireEvent.click(screen.getByRole("button", { name: /Compare Schemas/i }));

    expect(await screen.findByText("session:1")).toBeTruthy();

    fireEvent.click(screen.getByText("session:1"));
    fireEvent.click(
      screen.getByRole("tab", { name: /Data Sync Script \(DML\)/i })
    );

    await waitFor(() => {
      expect(actionsMock.compareDbTableData).toHaveBeenCalledWith(
        "redis-1",
        "redis-2",
        "session:1",
        ["Key"]
      );
      expect(actionsMock.generateDataSyncScript).toHaveBeenCalledWith(
        expect.objectContaining({ table_name: "session:1" }),
        "redis",
        { include_deletes: true }
      );
    });
  });

  it("labels schema-level EQUAL as 'Schema equal' while row data can still differ (screenshot 55)", async () => {
    actionsMock.compareDbSchemas.mockResolvedValue({
      source_engine: "postgres",
      target_engine: "postgres",
      tables: [
        { name: "orders", diff_type: "EQUAL", pk_columns: ["id"], columns: [] },
      ],
    });
    actionsMock.generateSchemaSyncScript.mockResolvedValue("");
    actionsMock.compareDbTableData.mockResolvedValue({
      table_name: "orders",
      pk_column: "id",
      pk_columns: ["id"],
      inserts: [{ id: 1 }],
      updates: [],
      deletes: [{ id: 2 }],
      delete_keys: [{ id: 2 }],
      truncated: false,
    });
    actionsMock.generateDataSyncScript.mockResolvedValue("DELETE FROM orders;");

    render(<CompareSyncWorkspace sourceConnId="src-1" />);
    fireEvent.click(screen.getByRole("button", { name: /Compare Schemas/i }));

    expect(await screen.findByText("0 schema changes")).toBeTruthy();
    fireEvent.click(await screen.findByText("1 equal"));
    expect(await screen.findByText("Schema equal")).toBeTruthy();
    expect(screen.queryByText("EQUAL")).toBeNull();

    fireEvent.click(screen.getByText("orders"));
    fireEvent.click(screen.getByRole("tab", { name: /Data Sync Script \(DML\)/i }));
    expect(
      await screen.findByText(/Schema is identical, but row data/i)
    ).toBeTruthy();
    expect(screen.getByText(/1 rows will be deleted on the target/i)).toBeTruthy();
  });

  it("requires typing the target name before applying when deletes are included", async () => {
    actionsMock.compareDbSchemas.mockResolvedValue({
      source_engine: "postgres",
      target_engine: "postgres",
      tables: [
        { name: "orders", diff_type: "EQUAL", pk_columns: ["id"], columns: [] },
      ],
    });
    actionsMock.generateSchemaSyncScript.mockResolvedValue("");
    actionsMock.compareDbTableData.mockResolvedValue({
      table_name: "orders",
      pk_column: "id",
      pk_columns: ["id"],
      inserts: [],
      updates: [],
      deletes: [{ id: 2 }],
      delete_keys: [{ id: 2 }],
      truncated: false,
    });
    actionsMock.generateDataSyncScript.mockResolvedValue("DELETE FROM orders;");

    render(<CompareSyncWorkspace sourceConnId="src-1" />);
    fireEvent.click(screen.getByRole("button", { name: /Compare Schemas/i }));
    fireEvent.click(await screen.findByText("1 equal"));
    fireEvent.click(await screen.findByText("orders"));
    fireEvent.click(screen.getByRole("tab", { name: /Data Sync Script \(DML\)/i }));
    await screen.findByText(/- DELETE/);
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: /Apply Sync to Target/i }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole("button", { name: /Apply Sync to Target/i }));

    const confirmBtn = await screen.findByRole("button", { name: /Apply to Stage DB/i });
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("Stage DB"), {
      target: { value: "Stage DB" },
    });
    expect(
      (screen.getByRole("button", { name: /Apply to Stage DB/i }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("renders index and foreign key diffs in SchemaDiffTree and virtualizes large DataDiffPanel rows", async () => {
    actionsMock.compareDbSchemas.mockResolvedValue({
      source_engine: "postgres",
      target_engine: "postgres",
      tables: [
        {
          name: "orders",
          diff_type: "ALTER",
          pk_columns: ["id"],
          columns: [],
          index_diffs: [
            {
              name: "idx_orders_customer",
              diff_type: "ADD",
              new_index: {
                name: "idx_orders_customer",
                columns: "customer_id",
                is_unique: false,
                index_type: "btree",
              },
            },
          ],
          fk_diffs: [
            {
              name: "fk_orders_customer",
              diff_type: "DROP",
              old_fk: {
                name: "fk_orders_customer",
                columns: "customer_id",
                referenced_table: "customers",
                referenced_columns: "id",
              },
            },
          ],
        },
      ],
    });
    actionsMock.generateSchemaSyncScript.mockResolvedValue(
      'ALTER TABLE "orders" DROP CONSTRAINT "fk_orders_customer";'
    );
    const largeInserts = Array.from({ length: 5000 }, (_, idx) => ({
      id: idx + 1,
      customer_id: (idx % 50) + 1,
    }));
    actionsMock.compareDbTableData.mockResolvedValue({
      table_name: "orders",
      pk_column: "id",
      pk_columns: ["id"],
      inserts: largeInserts,
      updates: [],
      deletes: [],
      delete_keys: [],
      truncated: false,
    });
    actionsMock.generateDataSyncScript.mockResolvedValue("INSERT INTO orders VALUES (1, 1);");

    const { container } = render(<CompareSyncWorkspace sourceConnId="src-1" />);
    fireEvent.click(screen.getByRole("button", { name: /Compare Schemas/i }));

    expect(
      await screen.findByText(/IDX ADD idx_orders_customer, FK DROP fk_orders_customer/)
    ).toBeTruthy();

    fireEvent.click(screen.getByText("orders"));
    fireEvent.click(screen.getByRole("tab", { name: /Data Sync Script \(DML\)/i }));

    await screen.findByText("id=1");
    const renderedDiffRows = container.querySelectorAll("tbody tr[data-index]");
    expect(renderedDiffRows.length).toBeGreaterThan(0);
    expect(renderedDiffRows.length).toBeLessThan(50);
  });
});
