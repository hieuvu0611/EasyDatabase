import { useMemo, type ReactNode } from "react";
import { Info, Lightbulb, AlertTriangle, ShieldAlert } from "lucide-react";
import { Button } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { parseMarkdownBlocks } from "./agentMarkdownParser";
import { AgentMarkdownCodeBlock } from "./AgentMarkdownCodeBlock";

export {
  stripToolCallTags,
  isMutationSql,
  parseMarkdownBlocks,
} from "./agentMarkdownParser";

export interface AgentMarkdownRendererProps {
  content: string;
  connId?: string | null;
  namespace?: string | null;
  knownTables?: string[];
  onOpenInConsole: (code: string) => void;
  onOpenTable?: (tableName: string) => void;
}

const CHIP_CLASS =
  "ed-agent-table-pill inline-flex items-center gap-1 mx-0.5 align-baseline max-w-full";

export function AgentMarkdownRenderer({
  content,
  connId,
  namespace,
  knownTables = [],
  onOpenInConsole,
  onOpenTable,
}: AgentMarkdownRendererProps) {
  const { t } = useTranslation();

  const tableLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const tbl of knownTables) {
      const clean = tbl.trim();
      if (!clean) continue;
      map.set(clean.toLowerCase(), clean);
      if (clean.includes(".")) {
        const short = clean.split(".").pop()!;
        if (!map.has(short.toLowerCase())) {
          map.set(short.toLowerCase(), clean);
        }
      }
    }
    return map;
  }, [knownTables]);

  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  const renderInline = (text: string): ReactNode[] => {
    // Tokenize inline `code`, **bold**, and *italic*
    const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
    const parts = text.split(tokenRegex);

    return parts.map((part, idx) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        const codeText = part.slice(1, -1).trim();
        const matchedTable = tableLookup.get(codeText.toLowerCase());
        if (matchedTable && onOpenTable) {
          return (
            <Button
              key={idx}
              size="sm"
              variant="borderless"
              icon="table"
              data-testid="agent-table-chip"
              title={`${t("agentOpenTableTooltip")}: ${matchedTable}`}
              className={CHIP_CLASS}
              onClick={() => onOpenTable(matchedTable)}
            >
              {codeText}
            </Button>
          );
        }
        return (
          <code
            key={idx}
            className="px-1.5 py-0.5 mx-0.5 rounded-[var(--radius-control-sm)] bg-[var(--surface-secondary)] border border-[var(--separator)] ed-t-mono-caption text-[var(--text-primary)]"
          >
            {codeText}
          </code>
        );
      }

      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return (
          <strong key={idx} className="font-semibold text-[var(--text-primary)]">
            {part.slice(2, -2)}
          </strong>
        );
      }

      if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        return (
          <em key={idx} className="italic">
            {part.slice(1, -1)}
          </em>
        );
      }

      return <span key={idx}>{part}</span>;
    });
  };

  return (
    <div className="space-y-2.5 ed-t-body text-[var(--text-primary)]">
      {blocks.map((block, idx) => {
        if (block.type === "heading") {
          const sizeCls =
            block.level === 1
              ? "ed-t-headline pt-1"
              : block.level === 2
                ? "ed-t-label font-bold pt-1 border-b border-[var(--separator)] pb-1"
                : "ed-t-label pt-0.5";
          return (
            <div key={idx} className={sizeCls}>
              {renderInline(block.text)}
            </div>
          );
        }

        if (block.type === "paragraph") {
          return (
            <p key={idx} className="whitespace-pre-wrap break-words">
              {renderInline(block.text)}
            </p>
          );
        }

        if (block.type === "ul") {
          return (
            <ul key={idx} className="list-disc pl-4 space-y-1">
              {block.items.map((item, i) => (
                <li key={i}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }

        if (block.type === "ol") {
          return (
            <ol key={idx} className="list-decimal pl-4 space-y-1">
              {block.items.map((item, i) => (
                <li key={i}>{renderInline(item)}</li>
              ))}
            </ol>
          );
        }

        if (block.type === "callout") {
          const isWarn = block.kind === "WARNING" || block.kind === "CAUTION";
          const isTip = block.kind === "TIP";
          const [accentVar, softVar] = isWarn
            ? ["--warning", "--warning-soft"]
            : isTip
              ? ["--success", "--success-soft"]
              : ["--accent", "--selection"];
          const CalloutIcon =
            block.kind === "CAUTION"
              ? ShieldAlert
              : isWarn
                ? AlertTriangle
                : isTip
                  ? Lightbulb
                  : Info;

          return (
            <div
              key={idx}
              data-testid="agent-md-callout"
              className="p-2.5 rounded-[var(--radius-control)] border border-[var(--separator)] space-y-1"
              style={{
                background: `var(${softVar})`,
                borderLeft: `3px solid var(${accentVar})`,
              }}
            >
              {block.kind !== "QUOTE" && (
                <div className="flex items-center gap-1.5 ed-t-section">
                  <CalloutIcon size={14} className="shrink-0" />
                  <span>{block.kind.charAt(0) + block.kind.slice(1).toLowerCase()}</span>
                </div>
              )}
              <div className="space-y-1">
                {block.lines.map((line, i) => (
                  <div key={i}>{renderInline(line)}</div>
                ))}
              </div>
            </div>
          );
        }

        if (block.type === "table") {
          return (
            <div
              key={idx}
              data-testid="agent-md-table"
              className="overflow-x-auto rounded-[var(--radius-control)] border border-[var(--separator)] bg-[var(--surface)]"
            >
              <table className="w-full text-left border-collapse ed-t-caption">
                <thead>
                  <tr className="bg-[var(--surface-secondary)] border-b border-[var(--separator)]">
                    {block.headers.map((h, i) => (
                      <th key={i} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className="border-b border-[var(--separator)] last:border-b-0"
                    >
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-2.5 py-1.5">
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === "code") {
          return (
            <AgentMarkdownCodeBlock
              key={idx}
              lang={block.lang}
              content={block.content}
              connId={connId}
              namespace={namespace}
              onOpenInConsole={onOpenInConsole}
            />
          );
        }

        return null;
      })}
    </div>
  );
}
