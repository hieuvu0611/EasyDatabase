import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  describeTable: vi.fn(), ensureMongoDb: vi.fn(), getCsvHeaders: vi.fn(),
  getJsonKeys: vi.fn(), getCsvHeadersFromString: vi.fn(), getJsonKeysFromString: vi.fn(),
  importCsvData: vi.fn(), importJsonData: vi.fn(), importRawCsvData: vi.fn(), importRawJsonData: vi.fn(),
}));
vi.mock("./objectApi", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue("/tmp/data.csv") }));
vi.mock("../../shared/ds/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ImportModal } from "./ImportModal";

describe("CSV import options", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.describeTable.mockResolvedValue([
      { name: "code", data_type: "text", nullable: false, is_pk: false },
      { name: "quantity", data_type: "integer", nullable: true, is_pk: false },
    ]);
    api.getCsvHeaders.mockResolvedValue(["code", "quantity"]);
    api.importCsvData.mockResolvedValue(undefined);
  });

  it("submits the chosen null policy and inference only for selected columns", async () => {
    render(<ImportModal connId="conn" table="items" onClose={vi.fn()} onSuccess={vi.fn()} />);
    await waitFor(() => expect(api.describeTable).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /select file/i }));
    await screen.findByText(/2 fields found/i);
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    expect(screen.getByText(/not atomic/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "quantity" }));
    fireEvent.click(screen.getByRole("combobox", { name: /treat csv values as null/i }));
    fireEvent.click(screen.getByRole("option", { name: /empty fields/i }));
    fireEvent.click(screen.getByRole("button", { name: /start import/i }));
    await waitFor(() => expect(api.importCsvData).toHaveBeenCalledWith(
      "conn", "items", "/tmp/data.csv", { code: "code", quantity: "quantity" }, undefined,
      { inferColumns: ["quantity"], nullMode: "empty" },
    ));
  });
});
