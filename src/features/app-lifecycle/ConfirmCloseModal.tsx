import { useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { useBackupStore } from "../../stores/backupStore";
import { useConnectionStore } from "../connection/connectionStore";
import { ConfirmDialog } from "../../shared/ds";
import { exitApp } from "./appLifecycleApi";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { hasUnsavedWork } from "../workspace/unsavedWork";

export interface ConfirmCloseModalProps {
  onClose: () => void;
}

const MAX_LISTED_CONNECTIONS = 5;

export function ConfirmCloseModal({ onClose }: ConfirmCloseModalProps) {
  const { t } = useTranslation();
  const [isExiting, setIsExiting] = useState(false);

  const jobs = useBackupStore((s) => s.jobs);
  const runningJobsCount = jobs.filter((j) => j.status === "running").length;
  const activeConnections = useConnectionStore((s) => s.activeConnections);
  const activeConnectionsCount = activeConnections.length;
  const openObjects = useWorkspaceStore((s) => s.openObjects);
  const hasUnsaved = hasUnsavedWork(openObjects.map((object) => object.id));

  const handleConfirm = async () => {
    if (isExiting) return;
    setIsExiting(true);
    try {
      await exitApp();
    } catch (e) {
      console.error("Failed to exit app:", e);
      setIsExiting(false);
      onClose();
    }
  };

  const impact = [
    ...(activeConnectionsCount > 0
      ? [{ label: t(activeConnectionsCount === 1 ? "shellExitConnectionOne" : "shellExitConnectionMany"), value: activeConnectionsCount, tone: "warning" as const }]
      : []),
    ...(runningJobsCount > 0
      ? [{ label: t(runningJobsCount === 1 ? "shellExitTaskOne" : "shellExitTaskMany"), value: runningJobsCount, tone: "destructive" as const }]
      : []),
  ];
  const listed = activeConnections.slice(0, MAX_LISTED_CONNECTIONS);
  const hiddenCount = activeConnectionsCount - listed.length;

  return (
    <div data-testid="confirm-close-backdrop">
      <ConfirmDialog
        open
        title={t("confirmExitTitle")}
        subtitle={t("confirmExitDesc")}
        impact={impact.length > 0 ? impact : undefined}
        confirmLabel={t("confirmExitBtn")}
        cancelLabel={t("cancelButton")}
        loading={isExiting}
        onConfirm={() => void handleConfirm()}
        onCancel={() => { if (!isExiting) onClose(); }}
      >
        <div data-testid="confirm-close-modal" className="flex flex-col gap-2.5">
          {hasUnsaved && <p data-testid="confirm-close-unsaved-warning" className="ed-t-body" style={{ color: "var(--destructive-text)", margin: 0 }}>{t("workspaceExitUnsaved")}</p>}
          {runningJobsCount > 0 ? (
            <p data-testid="confirm-close-running-jobs-warning" className="ed-t-body" style={{ color: "var(--destructive-text)", margin: 0 }}>
              {t(runningJobsCount === 1 ? "shellExitRunningOne" : "shellExitRunningMany").replace("{count}", String(runningJobsCount))}
            </p>
          ) : null}
          {activeConnectionsCount > 0 ? (
            <div data-testid="confirm-close-active-connections-info" className="ed-t-body" style={{ color: "var(--text-secondary)" }}>
              <p style={{ margin: "0 0 4px" }}>
                {t(activeConnectionsCount === 1 ? "shellExitActiveOne" : "shellExitActiveMany").replace("{count}", String(activeConnectionsCount))}
              </p>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {listed.map((c) => <li key={c.id}>{c.name}</li>)}
                {hiddenCount > 0 ? <li>{t("shellExitMoreConnections").replace("{count}", String(hiddenCount))}</li> : null}
              </ul>
            </div>
          ) : null}
        </div>
      </ConfirmDialog>
    </div>
  );
}
