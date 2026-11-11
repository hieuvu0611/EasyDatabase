import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExplorerSearch } from "./ExplorerSearch";

afterEach(() => vi.useRealTimers());

describe("ExplorerSearch", () => {
  it("updates the input immediately and applies only the latest filter after the debounce", () => {
    vi.useFakeTimers();
    const onFilterChange = vi.fn();
    render(<ExplorerSearch label="Filter" onFilterChange={onFilterChange} />);
    const input = screen.getByRole("searchbox", { name: "Filter" });
    fireEvent.change(input, { target: { value: "us" } });
    act(() => vi.advanceTimersByTime(100));
    fireEvent.change(input, { target: { value: "users" } });
    expect(input).toHaveValue("users");
    expect(onFilterChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    expect(onFilterChange).toHaveBeenCalledOnce();
    expect(onFilterChange).toHaveBeenCalledWith("users");
  });
});
