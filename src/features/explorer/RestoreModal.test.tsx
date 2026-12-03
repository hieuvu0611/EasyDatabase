import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RestoreModal } from "./RestoreModal";
import { startDatabaseRestore } from "./backupApi";
import { useConnectionStore } from "../connection/connectionStore";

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
  expect(start.className).toContain("ed-btn-destructive");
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

it("enforces type-to-confirm on connection-level production restore", async () => {
  useConnectionStore.setState({
    savedConnections: [{
      id: "prod-pg",
      name: "Prod Primary",
      db_type: "postgres",
      host: "10.0.0.1",
      port: 5432,
      database: "app_prod",
      username: "postgres",
      password: "",
      connection_string: "",
      advanced: { environment_tag: "production", auto_commit: true, read_only: false },
    }],
  });

  render(<RestoreModal connId="prod-pg" engine="postgres" onClose={vi.fn()} onSuccess={vi.fn()} />);
  fireEvent.change(screen.getByPlaceholderText(/select the sql or json/i), {
    target: { value: "/tmp/dump.sql" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Start Restore" }));

  const confirm = await screen.findByRole("alertdialog", { name: /restore and overwrite/i });
  expect(within(confirm).getByRole("button", { name: "Start Restore" })).toBeDisabled();
  fireEvent.change(within(confirm).getByRole("textbox"), { target: { value: "Prod Primary" } });
  expect(within(confirm).getByRole("button", { name: "Start Restore" })).not.toBeDisabled();

  useConnectionStore.setState({ savedConnections: [] });
});
