import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConsoleToolbar, type ConsoleToolbarProps } from "./ConsoleToolbar";

describe("console stop action", () => {
  it("explains when stopping must wait for the current statement", () => {
    const props: ConsoleToolbarProps = {
      connections: [{ id: "c", name: "Connection" }], connId: "c", onConnChange: vi.fn(),
      isMongo: false, mongoDbs: [], mongoDb: "", onMongoDbChange: vi.fn(), noConn: false,
      running: true, canStop: true, cooperativeStop: true, stopping: true, onStop: vi.fn(),
      hasQueryText: true, supportsSqlTools: true, analyzingPlan: false, explaining: false,
      aiOpen: false, sidePanel: null, onRun: vi.fn(), onRunAll: vi.fn(), onFormat: vi.fn(),
      onAnalyzePlan: vi.fn(), onExplainAi: vi.fn(), onToggleAi: vi.fn(), onAskAgent: vi.fn(),
      onToggleSidePanel: vi.fn(),
    };
    render(<ConsoleToolbar {...props} />);
    expect(screen.getByRole("button", { name: /Stop after current statement/ })).toBeDisabled();
    expect(screen.getByText(/current statement to finish; it may still change data/)).toBeInTheDocument();
  });
});
