import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useLayoutStore } from "../../stores/layoutStore";
import { useTranslation } from "../../hooks/useTranslation";
import "./agent.css";

const MIN_PANEL_WIDTH = 320;
const MAX_PANEL_WIDTH = 760;
const DEFAULT_PANEL_WIDTH = 420;

interface AgentPanelFrameProps {
  isPopoutWindow: boolean;
  children: ReactNode;
}

/** Docked (resizable), maximized or pop-out shell around the agent content. */
export function AgentPanelFrame({ isPopoutWindow, children }: AgentPanelFrameProps) {
  const { t } = useTranslation();
  const { agentPanelWidth, agentLayoutMode, setAgentPanelWidth } = useLayoutStore();
  const [width, setWidth] = useState(agentPanelWidth);
  const draggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(agentPanelWidth);

  useEffect(() => {
    if (!draggingRef.current) setWidth(agentPanelWidth);
  }, [agentPanelWidth]);
  useEffect(() => () => { draggingRef.current = false; }, []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    draggingRef.current = true;
    startXRef.current = e.clientX;
    startWidthRef.current = width;
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const next = startWidthRef.current + (startXRef.current - e.clientX);
    setWidth(Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, next)));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    setAgentPanelWidth(width);
  };

  const content = <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative">{children}</div>;

  if (isPopoutWindow) {
    return (
      <div data-testid="agent-chat-panel" className="ed-agent-panel w-full" style={{ borderLeft: 0 }}>
        {content}
      </div>
    );
  }

  if (agentLayoutMode === "maximized") {
    return (
      <div data-testid="agent-chat-panel" className="ed-agent-panel" style={{ width: "54vw", minWidth: 460, maxWidth: 960 }}>
        {content}
      </div>
    );
  }

  return (
    <div data-testid="agent-chat-panel" className="ed-agent-panel" style={{ width, maxWidth: "55vw" }}>
      <div
        className="ed-agent-resize"
        role="separator" aria-orientation="vertical" aria-label={t("shellResizeSidebar")}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => { setWidth(DEFAULT_PANEL_WIDTH); setAgentPanelWidth(DEFAULT_PANEL_WIDTH); }}
      />
      {content}
    </div>
  );
}
