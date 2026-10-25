/**
 * Resolves design-system tokens for the 2D canvas (which cannot use `var()` directly).
 * Cached per `data-theme` value so pan/drag frames never force a style recalc.
 */
export interface ErCanvasColors {
  /** Foreign-key edge. */
  edge: string;
  /** User-drawn (virtual) edge. */
  virtual: string;
  /** Inferred edge. */
  inferred: string;
  /** Highlighted / selected edge and viewport outline. */
  highlight: string;
  /** Table colour when none is set. */
  node: string;
}

type EdgeKind = "edge" | "virtual" | "inferred";

const TOKENS: Record<keyof ErCanvasColors, string> = {
  edge: "--accent",
  virtual: "--warning",
  inferred: "--text-secondary",
  highlight: "--text-primary",
  node: "--accent",
};

const UNRESOLVED = "gray";

let cache: { theme: string | null; colors: ErCanvasColors } | null = null;

export function readErCanvasColors(): ErCanvasColors {
  const theme =
    typeof document !== "undefined"
      ? document.documentElement.getAttribute("data-theme")
      : null;
  if (cache && cache.theme === theme) return cache.colors;
  const colors = resolveErCanvasColors();
  cache = { theme, colors };
  return colors;
}

function resolveErCanvasColors(): ErCanvasColors {
  const style =
    typeof document !== "undefined"
      ? getComputedStyle(document.documentElement)
      : null;
  const read = (key: keyof ErCanvasColors) =>
    style?.getPropertyValue(TOKENS[key]).trim() || UNRESOLVED;
  return {
    edge: read("edge"),
    virtual: read("virtual"),
    inferred: read("inferred"),
    highlight: read("highlight"),
    node: read("node"),
  };
}

export function edgeKind(isInferred: boolean, isVirtual: boolean): EdgeKind {
  return isInferred ? "inferred" : isVirtual ? "virtual" : "edge";
}
