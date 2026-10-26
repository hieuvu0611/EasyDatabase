import { useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { ConfirmDialog, Drawer, IconButton, ListRow } from "../../shared/ds";
import type { AgentThread } from "./agentTypes";

interface AgentHistoryDrawerProps {
  threads: AgentThread[];
  activeThreadId: string | undefined;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
  onClose: () => void;
}

/** Conversation list with direct delete controls and keyboard/context-menu access. */
export function AgentHistoryDrawer({
  threads, activeThreadId, onSelect, onDelete, onNew, onClose,
}: AgentHistoryDrawerProps) {
  const { t } = useTranslation();
  const [pendingDelete, setPendingDelete] = useState<AgentThread | null>(null);

  return (
    <>
      <Drawer open floating width={340} title={t("agentThreadsHeader")} onClose={onClose}>
        <div data-testid="agent-history-drawer" role="listbox" aria-label={t("agentThreadsHeader")}>
          {threads.map((th) => (
            <ListRow
              key={th.id}
              density="comfortable"
              leading="sparkles"
              label={th.title || t("agentUntitledThread")}
              meta={`${th.messages.length} ${t("agentThreadMessagesMeta")}`}
              selected={th.id === activeThreadId}
              actions={
                <IconButton
                  icon="trash"
                  label={`${t("agentDeleteThreadTooltip")}: ${th.title || t("agentUntitledThread")}`}
                  onClick={() => setPendingDelete(th)}
                />
              }
              onClick={() => { onSelect(th.id); onClose(); }}
              contextMenu={[
                { label: t("agentThreadNewBtn"), icon: "plus", onSelect: () => { onNew(); onClose(); } },
                { separator: true },
                { label: t("agentDeleteThreadTooltip"), icon: "trash", danger: true, onSelect: () => setPendingDelete(th) },
              ]}
            />
          ))}
        </div>
      </Drawer>
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("agentDeleteThreadConfirmTitle")}
        subtitle={pendingDelete?.title || t("agentUntitledThread")}
        confirmLabel={t("agentDeleteThreadTooltip")}
        confirmIcon="trash"
        variant="destructive-primary"
        onConfirm={() => { if (pendingDelete) onDelete(pendingDelete.id); setPendingDelete(null); }}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  );
}
