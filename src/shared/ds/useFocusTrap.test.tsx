// @vitest-environment jsdom
import { useState } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Modal } from "./Modal";
import { SearchField } from "./SearchField";

function SearchModal({ onClose }: { onClose: () => void }) {
  const [value, setValue] = useState("");
  return (
    <Modal title="Palette" onClose={onClose}>
      <SearchField data-autofocus value={value} onValueChange={setValue} aria-label="q" />
    </Modal>
  );
}

describe("Modal focus trap + SearchField Escape", () => {
  afterEach(() => cleanup());

  it("first Escape clears a non-empty search, second Escape closes", () => {
    const onClose = vi.fn();
    render(<SearchModal onClose={onClose} />);
    const input = screen.getByRole("searchbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "orders" } });
    expect(input.value).toBe("orders");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
