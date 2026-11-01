import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, renderHook, act, waitFor } from "@testing-library/react";
import { JsonNode, detectBsonType } from "../../shared/ui/JsonTree";
import { DataGridCell } from "./DataGridCell";
import { DocumentCard } from "./DocumentCard";
import { useDataGridStoreGlobal } from "./dataGridStore";
import { useDataGridData } from "./useDataGridData";
import {
  convertToType,
  defaultForType,
  isCurrentType,
  serializeDocPkKey,
} from "./documentFieldTypes";
import * as objectApi from "./objectApi";

describe("MongoDB BSON frontend preservation", () => {
  beforeEach(() => {
    useDataGridStoreGlobal.setState({
      editingCell: null,
      dirtyCells: new Map(),
      stagedInsertions: [],
      stagedDeletions: new Set(),
      selectedRowIndices: new Set(),
      selectedCell: null,
      rowsOffset: 10,
    });
  });

  it("creates and converts Extended JSON wrappers in documentFieldTypes", () => {
    const defDate = defaultForType("date") as Record<string, unknown>;
    expect(typeof defDate.$date).toBe("string");

    const defOid = defaultForType("objectid") as Record<string, unknown>;
    expect(defOid.$oid).toMatch(/^[0-9a-f]{24}$/);

    expect(convertToType("507f1f77bcf86cd799439011", "objectid")).toEqual({
      $oid: "507f1f77bcf86cd799439011",
    });
    expect(convertToType("2026-07-09T18:00:00.000Z", "date")).toEqual({
      $date: "2026-07-09T18:00:00.000Z",
    });
    expect(convertToType({ $numberDecimal: "49.95" }, "number")).toBe(49.95);
    expect(isCurrentType({ $numberDecimal: "49.95" }, "number", "Decimal128")).toBe(true);
    expect(isCurrentType({ $date: "2026-07-09T18:00:00Z" }, "date", "Date")).toBe(true);
    expect(isCurrentType({ $oid: "507f1f77bcf86cd799439011" }, "objectid", "ObjectId")).toBe(
      true
    );
  });

  it("renders Extended JSON scalars in JsonNode and preserves wrapper on inline edit", async () => {
    expect(detectBsonType({ $numberDecimal: "19.99" })).toBe("Decimal128");
    expect(detectBsonType({ $oid: "507f1f77bcf86cd799439011" })).toBe("ObjectId");
    expect(detectBsonType({ $date: "2026-07-09T18:00:00Z" })).toBe("Date");

    const onChange = vi.fn();
    render(
      <JsonNode
        value={{ $numberDecimal: "19.99" }}
        isEditable={true}
        onChange={onChange}
      />
    );

    const displayed = screen.getByText("19.99");
    expect(displayed).toBeInTheDocument();
    expect(screen.queryByText(/Object\(1\)/)).not.toBeInTheDocument();

    fireEvent.doubleClick(displayed);
    const input = screen.getByDisplayValue("19.99");
    fireEvent.change(input, { target: { value: "29.95" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith({ $numberDecimal: "29.95" });
  });

  it("renders Extended JSON scalars in DataGridCell instead of Object(1) and preserves wrapper on save", () => {
    const onSave = vi.fn();
    render(
      <DataGridCell
        column="price"
        rowIndex={0}
        value={{ $numberDecimal: "19.99" }}
        dataType="decimal"
        onSave={onSave}
      />
    );

    expect(screen.getByText("19.99")).toBeInTheDocument();
    expect(screen.queryByText("Object(1)")).not.toBeInTheDocument();

    fireEvent.doubleClick(screen.getByText("19.99"));
    const input = screen.getByDisplayValue("19.99");
    fireEvent.change(input, { target: { value: "34.50" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSave).toHaveBeenCalledWith({
      rowIndex: 0,
      column: "price",
      originalValue: { $numberDecimal: "19.99" },
      newValue: { $numberDecimal: "34.50" },
    });
  });

  it("preserves non-string _id (Extended JSON ObjectId and integer) in DocumentCard actions", async () => {
    const onEdit = vi.fn().mockResolvedValue(undefined);
    const onUpdateField = vi.fn().mockResolvedValue(undefined);
    const onToggleSelect = vi.fn();

    const oidPk = { $oid: "507f1f77bcf86cd799439011" };
    const doc = {
      _id: oidPk,
      price: { $numberDecimal: "19.99" },
      status: "pending",
    };

    render(
      <DocumentCard
        objectId="document"
        doc={doc}
        index={0}
        primaryKey="_id"
        onEdit={onEdit}
        onUpdateField={onUpdateField}
        isSelected={false}
        onToggleSelect={onToggleSelect}
        isMongo={true}
      />
    );

    // Header displays the clean hex string, not [object Object]
    expect(screen.getByTitle("507f1f77bcf86cd799439011")).toBeInTheDocument();

    // Selecting passes the canonical serialized key
    const checkbox = screen.getByRole("checkbox");
    fireEvent.click(checkbox);
    expect(onToggleSelect).toHaveBeenCalledWith(serializeDocPkKey(oidPk));

    // Inline editing a field passes the raw typed _id object
    const statusNode = screen.getByText('"pending"');
    fireEvent.doubleClick(statusNode);
    const input = screen.getByDisplayValue("pending");
    fireEvent.change(input, { target: { value: "shipped" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });

    expect(onUpdateField).toHaveBeenCalledWith(oidPk, "status", "shipped");
  });

  it("coalesces multiple dirty cells on the same row and sends expected optimistic lock values in handleSaveBatch", async () => {
    const oidPk = { $oid: "507f1f77bcf86cd799439011" };
    vi.spyOn(objectApi, "describeTable").mockResolvedValue([
      { name: "_id", data_type: "ObjectId", nullable: false, is_pk: true },
      { name: "status", data_type: "String", nullable: true, is_pk: false },
      { name: "price", data_type: "Decimal128", nullable: true, is_pk: false },
    ]);
    vi.spyOn(objectApi, "listForeignKeys").mockResolvedValue([]);
    vi.spyOn(objectApi, "countRows").mockResolvedValue(1);
    vi.spyOn(objectApi, "runQuery").mockResolvedValue({
      columns: ["_id", "status", "price"],
      rows: [[oidPk, "pending", { $numberDecimal: "19.99" }]],
      rows_affected: null,
    });
    const applyBatchSpy = vi.spyOn(objectApi, "applyBatchEdits").mockResolvedValue({
      columns: [],
      rows: [],
      rows_affected: 1,
    });

    const { result } = renderHook(() =>
      useDataGridData({
        id: "mongodb:conn-1:shop:table:orders",
        kind: "table",
        connId: "conn-1",
        engine: "mongodb",
        database: "shop",
        table: "orders",
        title: "orders",
      })
    );

    await waitFor(() => {
      expect(result.current.primaryKey).toBe("_id");
      expect(result.current.result?.rows.length).toBe(1);
    });

    act(() => {
      const state = useDataGridStoreGlobal.getState();
      state.updateDirtyValue(0, "status", "pending", "shipped");
      state.updateDirtyValue(
        0,
        "price",
        { $numberDecimal: "19.99" },
        { $numberDecimal: "24.99" }
      );
    });

    await act(async () => {
      await result.current.handleSaveBatch();
    });

    expect(applyBatchSpy).toHaveBeenCalledTimes(1);
    expect(applyBatchSpy).toHaveBeenCalledWith("conn-1", {
      table: "orders",
      namespace: "shop",
      updates: [
        {
          table: "orders",
          namespace: "shop",
          pk_column: "_id",
          pk_value: oidPk,
          values: {
            status: "shipped",
            price: { $numberDecimal: "24.99" },
          },
          expected: {
            status: "pending",
            price: { $numberDecimal: "19.99" },
          },
        },
      ],
      inserts: [],
      deletes: [],
    });
  });

  it("omits expected optimistic lock values on SQL grid batch saves so Postgres json edits do not fail", async () => {
    vi.spyOn(objectApi, "describeTable").mockResolvedValue([
      { name: "id", data_type: "integer", nullable: false, is_pk: true },
      { name: "payload", data_type: "json", nullable: true, is_pk: false },
    ]);
    vi.spyOn(objectApi, "listForeignKeys").mockResolvedValue([]);
    vi.spyOn(objectApi, "countRows").mockResolvedValue(1);
    vi.spyOn(objectApi, "runQuery").mockResolvedValue({
      columns: ["id", "payload"],
      rows: [[1, { a: 1 }]],
      rows_affected: null,
    });
    const applyBatchSpy = vi.spyOn(objectApi, "applyBatchEdits").mockResolvedValue({
      columns: [],
      rows: [],
      rows_affected: 1,
    });

    const { result } = renderHook(() =>
      useDataGridData({
        id: "postgres:conn-pg:public:table:events",
        kind: "table",
        connId: "conn-pg",
        engine: "postgres",
        database: "public",
        table: "events",
        title: "events",
      })
    );

    await waitFor(() => {
      expect(result.current.primaryKey).toBe("id");
      expect(result.current.result?.rows.length).toBe(1);
    });

    act(() => {
      const state = useDataGridStoreGlobal.getState();
      state.updateDirtyValue(0, "payload", { a: 1 }, { a: 2 });
    });

    await act(async () => {
      await result.current.handleSaveBatch();
    });

    expect(applyBatchSpy).toHaveBeenCalledWith("conn-pg", {
      table: "events",
      namespace: "public",
      updates: [
        {
          table: "events",
          namespace: "public",
          pk_column: "id",
          pk_value: 1,
          values: {
            payload: { a: 2 },
          },
        },
      ],
      inserts: [],
      deletes: [],
    });
  });
});
