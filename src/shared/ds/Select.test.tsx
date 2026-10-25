// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Select } from "./Select";

const few = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }, { value: "c", label: "Gamma", disabled: true }];
const many = Array.from({ length: 12 }, (_, i) => ({ value: `v${i}`, label: `Item ${i}` }));

describe("ds Select", () => {
  afterEach(() => cleanup());

  it("is a themed listbox, never a native select", () => {
    const { container } = render(<Select options={few} value="a" aria-label="pick" />);
    expect(container.querySelector("select")).toBeNull();
    expect(screen.getByRole("combobox").textContent).toContain("Alpha");
  });

  it("opens, picks an option and reports e.target.value", () => {
    const onChange = vi.fn();
    render(<Select options={few} value="a" onChange={onChange} aria-label="pick" />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    expect(onChange).toHaveBeenCalledWith({ target: { value: "b" } });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("does not pick a disabled option", () => {
    const onChange = vi.fn();
    render(<Select options={few} value="a" onChange={onChange} aria-label="pick" />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "Gamma" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("supports keyboard: arrows then Enter, Escape closes", () => {
    const onChange = vi.fn();
    render(<Select options={few} value="a" onChange={onChange} aria-label="pick" />);
    const trigger = screen.getByRole("combobox");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ target: { value: "b" } });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("becomes a searchable combobox above 8 options and filters as you type", () => {
    const onChange = vi.fn();
    render(<Select options={many} value="v0" onChange={onChange} aria-label="pick" />);
    const input = screen.getByRole("combobox") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    fireEvent.click(input);
    expect(screen.getAllByRole("option")).toHaveLength(12);
    fireEvent.change(input, { target: { value: "Item 1" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Item 1", "Item 10", "Item 11"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ target: { value: "v1" } });
  });

  it("shows an empty message when nothing matches", () => {
    render(<Select options={many} value="v0" aria-label="pick" />);
    const input = screen.getByRole("combobox");
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByRole("listbox").textContent).toContain("No matches");
  });

  it("works uncontrolled with defaultValue", () => {
    render(<Select options={few} defaultValue="a" aria-label="pick" />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    expect(screen.getByRole("combobox").textContent).toContain("Beta");
  });
});
