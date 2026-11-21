import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RestoreModal } from "./RestoreModal";
import { startDatabaseRestore } from "./backupApi";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("./backupApi", () => ({ startDatabaseRestore: vi.fn(async () => "restore-1") }));
vi.mock("../../shared/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

it("requires and confirms the MongoDB target when restoring from a connection", async () => {
  render(<RestoreModal connId="local" engine="mongodb" onClose={vi.fn()} onSuccess={vi.fn()} />);
  fireEvent.change(screen.getByPlaceholderText(/select the sql or json/i), {
    target: { value: "/tmp/source.json" },
  });

  const start = screen.getByRole("button", { name: "Start Restore" });
  expect(start).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: /target database/i }), {
    target: { value: "restored_orders" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Start Restore" }));

  const confirm = await screen.findByRole("alertdialog", { name: /restore and overwrite/i });
  expect(within(confirm).getByText("restored_orders")).toBeVisible();
  fireEvent.click(within(confirm).getByRole("button", { name: "Start Restore" }));
  await waitFor(() => expect(startDatabaseRestore).toHaveBeenCalledWith(
    "local", "/tmp/source.json", "restored_orders", false,
  ));
});
