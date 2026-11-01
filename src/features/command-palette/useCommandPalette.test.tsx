// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import { usePaletteHotkey, usePaletteStore } from "./useCommandPalette";

function Harness({
  enabled = true,
  withDialog = false,
  withPopover = false,
  withSettingsPage = false,
}: {
  enabled?: boolean;
  withDialog?: boolean;
  withPopover?: boolean;
  withSettingsPage?: boolean;
}) {
  usePaletteHotkey(enabled);
  return (
    <div>
      {withDialog && <div role="dialog" aria-modal="true">Active Modal</div>}
      {withPopover && <div role="dialog" className="ed-popover">Popover</div>}
      {withSettingsPage && (
        <div role="dialog" aria-modal="true" data-testid="settings-page">
          Settings Page
        </div>
      )}
    </div>
  );
}

describe("usePaletteHotkey", () => {
  beforeEach(() => {
    usePaletteStore.setState({ open: false });
  });

  afterEach(() => {
    cleanup();
  });

  it("opens and closes the command palette on Cmd/Ctrl+K when no other modal is open", () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(usePaletteStore.getState().open).toBe(true);

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(usePaletteStore.getState().open).toBe(false);
  });

  it("ignores Cmd/Ctrl+K when another modal dialog is open while the palette is closed", () => {
    render(<Harness withDialog />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(usePaletteStore.getState().open).toBe(false);
  });

  it("allows Cmd/Ctrl+K when a non-modal Popover or the Settings page is open", () => {
    const { unmount } = render(<Harness withPopover />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(usePaletteStore.getState().open).toBe(true);
    unmount();

    usePaletteStore.setState({ open: false });
    render(<Harness withSettingsPage />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(usePaletteStore.getState().open).toBe(true);
  });

  it("allows Cmd/Ctrl+K to close the palette when the palette itself is open", () => {
    usePaletteStore.setState({ open: true });
    render(<Harness withDialog />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(usePaletteStore.getState().open).toBe(false);
  });
});
