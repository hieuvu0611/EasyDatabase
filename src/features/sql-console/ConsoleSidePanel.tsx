import { useState } from "react";
import { Drawer, SearchField, SegmentedControl } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { SavedQueriesPanel } from "../saved-queries/SavedQueriesPanel";
import { QueryHistoryPanel } from "./QueryHistoryPanel";
import type { SidePanelTab } from "./ConsoleToolbar";

interface Props {
  tab: SidePanelTab;
  onTabChange: (tab: SidePanelTab) => void;
  onClose: () => void;
  currentSql: string;
  getCurrentSql: () => string;
  onReplace: (sql: string) => void;
  onInsert: (sql: string) => void;
  onRun: (sql: string) => void;
}

const DRAWER_WIDTH = 360;

/** Snippets and History merged into one right Drawer (width resizable 280-480 by the ds Drawer). */
export function ConsoleSidePanel({ tab, onTabChange, onClose, currentSql, getCurrentSql, onReplace, onInsert, onRun }: Props) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  return (
    <Drawer open inline width={DRAWER_WIDTH} title={t("sqlSidePanelTitle")} onClose={onClose}>
      <SegmentedControl
        fullWidth
        label={t("sqlSidePanelTabs")}
        value={tab}
        onChange={(v) => onTabChange(v as SidePanelTab)}
        options={[
          { value: "snippets", label: t("snippetsToggle"), icon: "folder" },
          { value: "history", label: t("historyToggle"), icon: "history" },
        ]}
      />
      <SearchField value={search} onValueChange={setSearch} placeholder={t("sqlSearchPlaceholder")} aria-label={t("sqlSearchPlaceholder")} />
      {tab === "snippets" ? (
        <SavedQueriesPanel
          search={search}
          currentSql={currentSql}
          getCurrentSql={getCurrentSql}
          onReplace={onReplace}
          onInsert={onInsert}
          onRun={onRun}
        />
      ) : (
        <QueryHistoryPanel search={search} onReplace={onReplace} onInsert={onInsert} onRun={onRun} />
      )}
    </Drawer>
  );
}
