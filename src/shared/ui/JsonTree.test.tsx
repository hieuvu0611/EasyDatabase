import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { JsonNode } from "./JsonTree";

describe("JsonNode container rendering", () => {
  it("shows a one-line preview and field count when collapsed", () => {
    render(<JsonNode value={{ a: { x: 1 }, b: 2 }} depth={1} />);
    expect(screen.getByText('{ a: {…}, b: 2 }')).toBeInTheDocument();
    expect(screen.getByText("2 fields")).toBeInTheDocument();
  });

  it("mounts large arrays in chunks and reveals more on demand", () => {
    const items = Array.from({ length: 120 }, (_, i) => i);
    render(<JsonNode value={items} initialOpen />);
    expect(screen.queryByText("119")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Show 50 more/ }));
    fireEvent.click(screen.getByRole("button", { name: /Show 20 more/ }));
    expect(screen.getByText("119", { selector: "span.text-faint" })).toBeInTheDocument();
  });
});
