import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("./connectionApi", () => ({
  saveConnection: vi.fn(),
  connectConnection: vi.fn(),
  testConnection: vi.fn(() => Promise.resolve(true)),
}));

import { ConnectionDialogShell } from "./ConnectionDialogShell";
import { testConnection } from "./connectionApi";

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
});
