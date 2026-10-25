export type MarkdownBlock =
  | { type: "code"; lang: string; content: string }
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | {
      type: "callout";
      kind: "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION" | "QUOTE";
      lines: string[];
    }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "paragraph"; text: string };

export function stripToolCallTags(raw: string): string {
  return raw
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/```tool_call[\s\S]*?```/gi, "")
    .trim();
}

export function isMutationSql(code: string): boolean {
  const stripped = code
    .replace(/--.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/'(?:''|[^'])*'/g, "''")
    .trim();
  if (!stripped) return false;
  if (
    /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|REPLACE|MERGE|UPSERT|CALL|EXEC|EXECUTE|COPY|VACUUM|REINDEX|LOCK|RENAME|COMMENT)\b/i.test(
      stripped
    )
  ) {
    return true;
  }
  return /\.\s*(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|findOneAndUpdate|findOneAndDelete|findOneAndReplace|drop|dropIndexes|createIndex|renameCollection|bulkWrite)\s*\(/i.test(
    stripped
  );
}

function parseTableLine(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = parseTableLine(trimmed);
  return (
    cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()))
  );
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const cleaned = stripToolCallTags(raw);
  if (!cleaned) return [];

  const blocks: MarkdownBlock[] = [];
  const codeRegex = /```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const parseTextSegment = (segment: string) => {
    const lines = segment.split(/\r?\n/);
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Heading (# to ####)
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4;
        blocks.push({
          type: "heading",
          level,
          text: headingMatch[2].trim(),
        });
        i++;
        continue;
      }

      // GFM Pipe Table
      if (
        trimmed.includes("|") &&
        i + 1 < lines.length &&
        isTableSeparatorLine(lines[i + 1])
      ) {
        const headers = parseTableLine(trimmed);
        i += 2; // skip header and separator
        const rows: string[][] = [];
        while (i < lines.length && lines[i].trim().includes("|")) {
          rows.push(parseTableLine(lines[i]));
          i++;
        }
        blocks.push({ type: "table", headers, rows });
        continue;
      }

      // Blockquote or GitHub Callout (> [!NOTE], > [!TIP], > [!WARNING], > [!CAUTION], > [!IMPORTANT])
      if (trimmed.startsWith(">")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        let kind:
          | "NOTE"
          | "TIP"
          | "IMPORTANT"
          | "WARNING"
          | "CAUTION"
          | "QUOTE" = "QUOTE";
        if (quoteLines.length > 0) {
          const alertMatch = quoteLines[0].match(
            /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i
          );
          if (alertMatch) {
            kind = alertMatch[1].toUpperCase() as typeof kind;
            const remainder = alertMatch[2].trim();
            if (remainder) {
              quoteLines[0] = remainder;
            } else {
              quoteLines.shift();
            }
          }
        }
        blocks.push({ type: "callout", kind, lines: quoteLines });
        continue;
      }

      // Unordered List (- or *)
      if (/^[-*]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
          i++;
        }
        blocks.push({ type: "ul", items });
        continue;
      }

      // Ordered List (1. 2. ...)
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
          i++;
        }
        blocks.push({ type: "ol", items });
        continue;
      }

      // Regular paragraph (consume until blank line or special block)
      const paraLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (
          !cur ||
          /^(#{1,4})\s+/.test(cur) ||
          cur.startsWith(">") ||
          /^[-*]\s+/.test(cur) ||
          /^\d+\.\s+/.test(cur) ||
          (cur.includes("|") &&
            i + 1 < lines.length &&
            isTableSeparatorLine(lines[i + 1]))
        ) {
          break;
        }
        paraLines.push(lines[i]);
        i++;
      }
      if (paraLines.length > 0) {
        blocks.push({ type: "paragraph", text: paraLines.join("\n") });
      } else {
        i++;
      }
    }
  };

  while ((match = codeRegex.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      parseTextSegment(cleaned.slice(lastIndex, match.index));
    }
    const lang = (match[1] || "sql").trim().toLowerCase();
    const code = (match[2] || "").trim();
    if (code) {
      blocks.push({ type: "code", lang, content: code });
    }
    lastIndex = codeRegex.lastIndex;
  }

  if (lastIndex < cleaned.length) {
    parseTextSegment(cleaned.slice(lastIndex));
  }

  return blocks;
}

