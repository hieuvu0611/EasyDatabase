export interface ErrorRange {
  from: number;
  to: number;
  line: number;
  col: number;
}

const MAX_NEAR_LEN = 80;

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function wordEnd(text: string, from: number): number {
  const m = /^[\w.$"`]+/.exec(text.slice(from));
  return from + (m ? m[0].length : 1);
}

function toRange(text: string, from: number, to: number): ErrorRange {
  const starts = lineStarts(text);
  let line = 0;
  while (line + 1 < starts.length && starts[line + 1] <= from) line++;
  return { from, to: Math.max(to, from + 1), line: line + 1, col: from - starts[line] + 1 };
}

/**
 * Best-effort mapping of a DB error message to a range inside the executed SQL text.
 * Understands: "position: N" (1-based offset), 'at or near "tok"' / "near 'tok'" (optionally
 * narrowed by "at line N" / "LINE N"), and bare "line N [column M]". Returns null if nothing usable.
 */
export function parseErrorLocation(message: string, text: string): ErrorRange | null {
  if (!message || !text) return null;
  const starts = lineStarts(text);

  const pos = /\bposition[:\s]+(\d+)/i.exec(message);
  if (pos) {
    const at = Math.min(Math.max(Number(pos[1]) - 1, 0), text.length - 1);
    return toRange(text, at, wordEnd(text, at));
  }

  const lineMatch = /\bat line (\d+)|\bline (\d+)/i.exec(message);
  const lineNo = lineMatch ? Number(lineMatch[1] ?? lineMatch[2]) : null;
  const lineFrom = lineNo !== null && lineNo >= 1 && lineNo <= starts.length ? starts[lineNo - 1] : null;

  const near = /near\s+(?:"([^"]+)"|'([^']+)')/i.exec(message);
  const token = near ? (near[1] ?? near[2]).trim() : "";
  if (token && token.length <= MAX_NEAR_LEN) {
    const needle = token.split("\n")[0];
    const idx = text.indexOf(needle, lineFrom ?? 0);
    if (idx >= 0) return toRange(text, idx, idx + needle.length);
  }

  if (lineFrom !== null && lineNo !== null) {
    const lineEnd = lineNo < starts.length ? starts[lineNo] - 1 : text.length;
    const colMatch = /\bcol(?:umn)?\s*(\d+)/i.exec(message);
    const from = colMatch ? Math.min(lineFrom + Number(colMatch[1]) - 1, lineEnd) : lineFrom;
    return toRange(text, from, colMatch ? wordEnd(text, from) : lineEnd);
  }
  return null;
}
