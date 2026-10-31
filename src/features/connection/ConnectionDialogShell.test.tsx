import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("./connectionApi", () => ({
  saveConnection: vi.fn(),
  connectConnection: vi.fn(),
  testConnection: vi.fn(() => Promise.resolve(true)),
}));

import { ConnectionDialogShell } from "./ConnectionDialogShell";
import { testConnection } from "./connectionApi";
import type { ConnectionConfig } from "../../shared/types";

const SAVED: ConnectionConfig = {
  id: "c1", name: "Prod", db_type: "postgres", host: "db", port: 5432,
  database: "app", username: "me", password: "", connection_string: "",
  advanced: { auto_commit: true, read_only: true, environment_tag: "production", environment_color: "#ef4444" },
};

const pasteUrl = (url: string) => {
  fireEvent.click(screen.getByRole("tab", { name: "URL" }));
  fireEvent.change(screen.getByPlaceholderText(/^postgresql:\/\//), { target: { value: url } });
};

describe("ConnectionDialogShell", () => {
  it("lists every engine and disables Save until the form is valid", () => {
    render(<ConnectionDialogShell onClose={vi.fn()} />);

    for (const name of ["PostgreSQL", "MySQL", "MongoDB", "Redis"]) {
      expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    }
    expect(screen.getByRole("button", { name: "Save & Connect" })).toBeDisabled();
  });

  it("shows the engine-specific URL placeholder on the URL tab", () => {
    render(<ConnectionDialogShell onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("tab", { name: "URL" }));
    expect(screen.getByPlaceholderText(/^postgresql:\/\//)).toBeInTheDocument();
  });

  it("shows a latency result after a successful test", async () => {
    render(<ConnectionDialogShell onClose={vi.fn()} />);

    fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), { target: { value: "Local" } });
    fireEvent.click(screen.getByRole("tab", { name: "Parameters" }));
    fireEvent.change(screen.getByRole("textbox", { name: /^Database/ }), { target: { value: "app" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Username/ }), { target: { value: "me" } });
    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));

    expect(await screen.findByText(/Connected successfully in \d+ ms/)).toBeInTheDocument();
    expect(testConnection).toHaveBeenCalledWith(expect.objectContaining({ connection_string: "" }));
  });

  it("keeps a saved read-only flag and lets the user turn it off", async () => {
    render(<ConnectionDialogShell onClose={vi.fn()} initial={SAVED} />);

    const box = screen.getByRole("checkbox", { name: /Read-only/ });
    expect(box).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));
    expect(testConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({ advanced: expect.objectContaining({ read_only: true }) })
    );
    await screen.findByText(/Connected successfully/);

    fireEvent.click(box);
    expect(box).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));
    expect(testConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({ advanced: expect.objectContaining({ read_only: false }) })
    );
  });

  it("does not clear read-only when the environment changes", () => {
    render(<ConnectionDialogShell onClose={vi.fn()} initial={SAVED} />);

    fireEvent.click(screen.getByRole("radio", { name: "Dev" }));
    expect(screen.getByRole("checkbox", { name: /Read-only/ })).toBeChecked();
  });

  it("applies SSL from a pasted URL and lists the options it cannot keep", () => {
    render(<ConnectionDialogShell onClose={vi.fn()} />);

    pasteUrl("postgresql://me:pw@db:5432/app?sslmode=verify-full&application_name=x");

    expect(screen.getByText("SSL mode from the URL: verify-full")).toBeInTheDocument();
    expect(screen.getByText(/were ignored: application_name/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), { target: { value: "Remote" } });
    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));
    expect(testConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({ ssl: expect.objectContaining({ enabled: true, mode: "verify-full" }) })
    );
  });

  it("warns that rediss:// is not supported instead of connecting in plaintext", () => {
    render(<ConnectionDialogShell onClose={vi.fn()} />);
    fireEvent.click(screen.getAllByText("Redis")[0]);
    fireEvent.click(screen.getByRole("tab", { name: "URL" }));
    fireEvent.change(screen.getByPlaceholderText(/^redis:\/\//), { target: { value: "rediss://:pw@cache:6380/0" } });

    expect(screen.getByText(/TLS \(rediss:\/\/\) is not supported for Redis/)).toBeInTheDocument();
  });
});
