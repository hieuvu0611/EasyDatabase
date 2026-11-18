import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CellExpandModal } from "./CellExpandModal";

// Mock lucide-react icons
vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  X: () => <span data-testid="close-icon" />,
  Copy: () => <span data-testid="copy-icon" />,
  ChevronRight: () => <span data-testid="chevron-right" />,
  ChevronDown: () => <span data-testid="chevron-down" />,
  Check: () => <span data-testid="check-icon" />,
  Loader2: () => <span data-testid="loader-icon" />,
  ChevronsUpDown: () => <span data-testid="expand-all-icon" />,
  ChevronsDownUp: () => <span data-testid="collapse-all-icon" />,
}));

// Mock navigator.clipboard
const mockClipboard = {
  writeText: vi.fn(),
};
Object.defineProperty(navigator, "clipboard", {
  value: mockClipboard,
  writable: true,
});

describe("CellExpandModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("Expand trigger threshold", () => {
    it("opens modal when value is object type", async () => {
      const mockValue = { name: "test", value: 123 };
      const onClose = vi.fn();

      render(<CellExpandModal column="test_column" value={mockValue} onClose={onClose} />);

      // Modal should be visible
      expect(screen.getByText(/test_column/)).toBeInTheDocument();
      expect(screen.getByText("JSON")).toBeInTheDocument();

      // Raw view shows formatted JSON
      fireEvent.click(screen.getByText("Raw"));
      expect(screen.getByText(/"name": "test"/)).toBeInTheDocument();
    });

    it("opens modal when string length > 80 chars", async () => {
      const longString = "a".repeat(81); // 81 characters
      const onClose = vi.fn();

      render(<CellExpandModal column="test_column" value={longString} onClose={onClose} />);

      // Modal should be visible
      expect(screen.getByText(/test_column/)).toBeInTheDocument();
    });

    it("does NOT open modal for short strings (<= 80 chars) - this is the parent component's responsibility", () => {
      // Note: CellExpandModal itself doesn't decide when to open.
      // It's the DataGridCell that decides based on MAX_CELL_LEN = 80.
      // The modal simply displays whatever value it receives.
      const shortString = "short value"; // less than 80 chars
      const onClose = vi.fn();

      render(<CellExpandModal column="test_column" value={shortString} onClose={onClose} />);

      // Modal should display the short string
      expect(screen.getByText("short value")).toBeInTheDocument();
    });

    it("displays NULL for null values", () => {
      const onClose = vi.fn();

      render(<CellExpandModal column="test_column" value={null} onClose={onClose} />);

      expect(screen.getByText("NULL")).toBeInTheDocument();
    });

    it("displays NULL for undefined values", () => {
      const onClose = vi.fn();

      render(<CellExpandModal column="test_column" value={undefined} onClose={onClose} />);

      expect(screen.getByText("NULL")).toBeInTheDocument();
    });

    it("displays empty string correctly", () => {
      const onClose = vi.fn();

      render(<CellExpandModal column="test_column" value="" onClose={onClose} />);

      // Modal should be visible with empty pre tag (empty string)
      const pre = document.querySelector("pre");
      expect(pre).toBeInTheDocument();
      expect(pre?.textContent).toBe("");
    });
  });

  describe("User interactions", () => {
    it("closes on Escape key press", async () => {
      const onClose = vi.fn();
      render(<CellExpandModal column="test_column" value="test value" onClose={onClose} />);

      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

      await waitFor(() => {
        expect(onClose).toHaveBeenCalledTimes(1);
      });
    });

    it("closes on X button click", async () => {
      const onClose = vi.fn();
      render(<CellExpandModal column="test_column" value="test value" onClose={onClose} />);

      const closeButton = screen.getByTestId("close-icon").parentElement;
      fireEvent.click(closeButton!);

      await waitFor(() => {
        expect(onClose).toHaveBeenCalledTimes(1);
      });
    });

    it("copies value to clipboard and closes on Copy button click", async () => {
      const onClose = vi.fn();
      render(<CellExpandModal column="test_column" value="test value" onClose={onClose} />);

      const copyButton = screen.getByText("Copy");
      fireEvent.click(copyButton);

      await waitFor(() => {
        expect(mockClipboard.writeText).toHaveBeenCalledWith("test value");
        expect(onClose).toHaveBeenCalledTimes(1);
      });
    });

    it("prevents closing when clicking inside modal content", async () => {
      const onClose = vi.fn();
      render(<CellExpandModal column="test_column" value="test value" onClose={onClose} />);

      const modalContent = screen.getByText("test value").closest("div");
      fireEvent.click(modalContent!);

      // onClose should NOT be called when clicking inside the modal
      expect(onClose).not.toHaveBeenCalled();
    });

    it("calls the latest onClose on Escape", () => {
      const first = vi.fn();
      const second = vi.fn();
      const { rerender } = render(<CellExpandModal column="c" value="v" onClose={first} />);

      rerender(<CellExpandModal column="c" value="v" onClose={second} />);
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

      expect(second).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
    });
  });

  describe("JSON formatting", () => {
    it("formats nested JSON objects with indentation", () => {
      const nestedObj = {
        user: {
          profile: {
            name: "John",
            age: 30,
          },
        },
      };
      const onClose = vi.fn();

      render(<CellExpandModal column="data" value={nestedObj} onClose={onClose} />);

      // Should show formatted JSON with proper indentation
      fireEvent.click(screen.getByText("Raw"));
      const formattedText = screen.getByText(/"name": "John"/);
      expect(formattedText).toBeInTheDocument();
    });

    it("formats JSON arrays correctly", () => {
      const arr = [1, 2, 3];
      const onClose = vi.fn();

      render(<CellExpandModal column="data" value={arr} onClose={onClose} />);

      // Check that pre element exists and contains formatted array
      fireEvent.click(screen.getByText("Raw"));
      const pre = document.querySelector("pre");
      expect(pre).toBeInTheDocument();
      expect(pre?.textContent).toContain("[");
      expect(pre?.textContent).toContain("1");
      expect(pre?.textContent).toContain("2");
      expect(pre?.textContent).toContain("3");
    });
  });

  describe("Tree view", () => {
    it("collapses and expands nested fields one at a time", () => {
      render(<CellExpandModal column="data" value={{ user: { name: "John" } }} onClose={vi.fn()} />);

      // Root open, nested object collapsed
      expect(screen.getByText("user:")).toBeInTheDocument();
      expect(screen.queryByText("name:")).not.toBeInTheDocument();

      // Collapsed nested object shows a one-line preview; clicking it expands the fields
      fireEvent.click(screen.getByText('{ name: "John" }'));
      expect(screen.getByText("name:")).toBeInTheDocument();
    });

    it("expands and collapses all fields", () => {
      render(<CellExpandModal column="data" value={{ a: { b: { c: 1 } } }} onClose={vi.fn()} />);
      expect(screen.queryByText("c:")).not.toBeInTheDocument();

      fireEvent.click(screen.getByLabelText("Expand all"));
      expect(screen.getByText("c:")).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText("Collapse all"));
      expect(screen.queryByText("a:")).not.toBeInTheDocument();
    });

    it("keeps unsaved tree edits after expand all", () => {
      render(<CellExpandModal column="data" value={{ a: 1 }} onClose={vi.fn()} onSave={vi.fn()} />);
      fireEvent.doubleClick(screen.getByText("1"));
      const input = screen.getByDisplayValue("1");
      fireEvent.change(input, { target: { value: "5" } });
      fireEvent.keyDown(input, { key: "Enter" });

      return waitFor(() => {
        fireEvent.click(screen.getByLabelText("Expand all"));
        expect(screen.getByText("5")).toBeInTheDocument();
      });
    });

    it("is read-only without onSave", () => {
      render(<CellExpandModal column="data" value={{ a: 1 }} onClose={vi.fn()} />);
      expect(screen.queryByText("Save")).not.toBeInTheDocument();
    });

    it("renders a JSON string as a tree", () => {
      render(<CellExpandModal column="data" value='{"a":1}' onClose={vi.fn()} />);
      expect(screen.getByTestId("json-tree")).toBeInTheDocument();
      expect(screen.getByText("a:")).toBeInTheDocument();
    });
  });

  describe("Editing", () => {
    it("saves a value edited in the tree", () => {
      const onSave = vi.fn();
      const onClose = vi.fn();
      render(<CellExpandModal column="data" value={{ a: 1 }} onClose={onClose} onSave={onSave} />);

      fireEvent.doubleClick(screen.getByText("1"));
      const input = screen.getByDisplayValue("1");
      fireEvent.change(input, { target: { value: "2" } });
      fireEvent.keyDown(input, { key: "Enter" });

      return waitFor(() => {
        fireEvent.click(screen.getByText("Save"));
        expect(onSave).toHaveBeenCalledWith({ a: 2 });
        expect(onClose).toHaveBeenCalled();
      });
    });

    it("saves edits from the raw view", () => {
      const onSave = vi.fn();
      render(<CellExpandModal column="data" value={[1]} onClose={vi.fn()} onSave={onSave} />);

      fireEvent.click(screen.getByText("Raw"));
      fireEvent.change(document.querySelector("textarea")!, { target: { value: "[1, 2]" } });
      fireEvent.click(screen.getByText("Save"));

      expect(onSave).toHaveBeenCalledWith([1, 2]);
    });

    it("keeps a JSON string cell as a string when saving", () => {
      const onSave = vi.fn();
      render(<CellExpandModal column="data" value='{"a":1}' onClose={vi.fn()} onSave={onSave} />);

      fireEvent.click(screen.getByText("Raw"));
      fireEvent.change(document.querySelector("textarea")!, { target: { value: '{"a": 3}' } });
      fireEvent.click(screen.getByText("Save"));

      expect(onSave).toHaveBeenCalledWith('{"a":3}');
    });

    it("disables Save and blocks switching to tree on invalid JSON", () => {
      const onSave = vi.fn();
      render(<CellExpandModal column="data" value={{ a: 1 }} onClose={vi.fn()} onSave={onSave} />);

      fireEvent.click(screen.getByText("Raw"));
      fireEvent.change(document.querySelector("textarea")!, { target: { value: "{ bad" } });

      expect(screen.getByText("Invalid JSON")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      expect(screen.getByRole("radio", { name: "Tree" })).toBeDisabled();
    });

    it("disables Save when nothing changed", () => {
      render(<CellExpandModal column="data" value={{ a: 1 }} onClose={vi.fn()} onSave={vi.fn()} />);
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    });
  });
});
