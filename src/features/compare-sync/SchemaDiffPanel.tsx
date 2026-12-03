import CodeMirror from "@uiw/react-codemirror";
import { sql } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { useResolvedTheme } from "../../shared/ui/useTheme";
import { useTranslation } from "../../hooks/useTranslation";
import { Alert, Button, EmptyState, Switch } from "../../shared/ds";

const SQL_EXTENSIONS = [sql()];

interface SchemaDiffPanelProps {
  hasComparison: boolean;
  ddlScript: string;
  onChangeDdlScript: (val: string) => void;
  includeDrops: boolean;
  onToggleIncludeDrops: (include: boolean) => void;
  destructiveCount: number;
  copied: boolean;
  onCopy: (text: string) => void;
}

export function SchemaDiffPanel({
  hasComparison,
  ddlScript,
  onChangeDdlScript,
  includeDrops,
  onToggleIncludeDrops,
  destructiveCount,
  copied,
  onCopy,
}: SchemaDiffPanelProps) {
  const { t } = useTranslation();
  const isDark = useResolvedTheme() === "dark";

  if (!hasComparison) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <EmptyState
          icon="info"
          title={t("csNoSyncScriptTitle")}
          description={t("csNoSyncScriptDesc")}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ gap: "var(--space-3)" }}>
      <div className="flex flex-wrap items-center justify-between shrink-0" style={{ gap: "var(--space-3)" }}>
        <Switch
          checked={includeDrops}
          onChange={onToggleIncludeDrops}
          label={t("csIncludeDropsLabel")}
        />
        {ddlScript ? (
          <Button
            size="sm"
            icon={copied ? "check" : "copy"}
            onClick={() => onCopy(ddlScript)}
          >
            {copied ? t("csCopiedBtn") : t("csCopySqlBtn")}
          </Button>
        ) : null}
      </div>

      {includeDrops && destructiveCount > 0 ? (
        <Alert tone="warning" compact>
          {t("csDestructiveDetected").replace("{count}", String(destructiveCount))}
        </Alert>
      ) : null}

      <div
        className="flex-1 overflow-auto"
        style={{
          border: "1px solid var(--separator)",
          borderRadius: "var(--radius-surface-compact)",
          background: "var(--surface)",
          fontFamily: "var(--font-mono)",
        }}
      >
        {ddlScript ? (
          <CodeMirror
            value={ddlScript}
            onChange={onChangeDdlScript}
            extensions={SQL_EXTENSIONS}
            theme={isDark ? oneDark : "light"}
            editable={true}
            height="100%"
            aria-label={t("csSchemaSyncLabel")}
          />
        ) : (
          <div className="h-full flex items-center justify-center">
            <EmptyState
              tone="success"
              icon="check-circle"
              title={t("csFullySyncedTitle")}
              description={t("csFullySyncedDesc")}
            />
          </div>
        )}
      </div>
    </div>
  );
}
