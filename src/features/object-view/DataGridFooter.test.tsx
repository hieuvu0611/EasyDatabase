import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChangesBar } from "./DataGridFooter";

describe("staged changes confirmation", () => {
  it("preserves changes on cancel and only saves after confirmation", () => {
    const onSave = vi.fn();
    const onRevert = vi.fn();
    render(<ChangesBar inserted={1} modified={2} deleted={1} isSaving={false} onSave={onSave} onRevert={onRevert} />);
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onRevert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    fireEvent.click(screen.getByRole("button", { name: /apply changes/i }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
