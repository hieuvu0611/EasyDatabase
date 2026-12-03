import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ToastProvider, TOAST_DURATION_MS, useToast } from "./Toast";

function Trigger({ message }: { message: string }) {
  const { toast } = useToast();
  return <button onClick={() => toast(message, "error")}>show</button>;
}

const renderWithToast = (message = "Something failed") =>
  render(<ToastProvider><Trigger message={message} /></ToastProvider>);

describe("Toast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("disappears after the duration when not hovered", () => {
    renderWithToast();
    fireEvent.click(screen.getByText("show"));
    expect(screen.getByRole("status")).toBeTruthy();

    act(() => vi.advanceTimersByTime(TOAST_DURATION_MS));

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stays while hovered and restarts the countdown on leave", () => {
    renderWithToast();
    fireEvent.click(screen.getByText("show"));
    fireEvent.mouseEnter(screen.getByRole("status"));

    act(() => vi.advanceTimersByTime(TOAST_DURATION_MS * 5));
    expect(screen.getByRole("status")).toBeTruthy();

    fireEvent.mouseLeave(screen.getByRole("status"));
    act(() => vi.advanceTimersByTime(TOAST_DURATION_MS - 1));
    expect(screen.getByRole("status")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("dismisses on the close button", () => {
    renderWithToast();
    fireEvent.click(screen.getByText("show"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss toast" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps long unbroken text wrapping inside the bubble", () => {
    const longPath = `/Users/me/${"very_long_segment_".repeat(20)}backup.sql`;
    renderWithToast(longPath);
    fireEvent.click(screen.getByText("show"));
    const text = screen.getByText(longPath);
    expect(text.className).toContain("[overflow-wrap:anywhere]");
    expect(text.className).toContain("min-w-0");
  });
});
