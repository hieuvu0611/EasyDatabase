import { useTranslation } from "../../hooks/useTranslation";

interface AgentResultTableProps {
  columns: string[];
  rows: unknown[][];
  /** Rows beyond this count are collapsed into a caption. */
  maxRows?: number;
  totalRows?: number;
  testId?: string;
}

const DEFAULT_MAX_ROWS = 15;

function formatCell(cell: unknown): string {
  if (cell === null || cell === undefined) return "NULL";
  return typeof cell === "object" ? JSON.stringify(cell) : String(cell);
}

export function AgentResultTable({
  columns,
  rows,
  maxRows = DEFAULT_MAX_ROWS,
  totalRows,
  testId,
}: AgentResultTableProps) {
  const { t } = useTranslation();
  const total = Math.max(totalRows ?? rows.length, rows.length);
  const hidden = total - Math.min(rows.length, maxRows);

  return (
    <div data-testid={testId}>
      <div className="overflow-auto max-h-44 rounded-[var(--radius-control-sm)] border border-[var(--separator)] bg-[var(--surface)]">
        <table className="w-full text-left border-collapse ed-t-mono-caption">
          <thead>
            <tr className="bg-[var(--surface-secondary)]">
              {columns.map((col, idx) => (
                <th
                  key={idx}
                  className="px-2 py-1 font-semibold text-[var(--text-primary)] whitespace-nowrap border-b border-[var(--separator)]"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, maxRows).map((row, rIdx) => (
              <tr key={rIdx} className="border-b border-[var(--separator)] last:border-b-0">
                {row.map((cell, cIdx) => (
                  <td
                    key={cIdx}
                    className="px-2 py-1 text-[var(--text-primary)] whitespace-nowrap max-w-[200px] truncate"
                  >
                    {formatCell(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hidden > 0 && (
        <div className="ed-t-caption text-[var(--text-secondary)] pt-1">
          {t("agentToolMoreRows").replace("{n}", String(hidden))}
        </div>
      )}
    </div>
  );
}
