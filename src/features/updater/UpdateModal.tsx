import { useTranslation } from "../../hooks/useTranslation";
import { Alert, Button, Modal, ProgressBar } from "../../shared/ds";
import { useBackupStore } from "../../stores/backupStore";
import { useUpdaterStore } from "./updaterStore";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function isLikelyLinuxPackageRestriction(error: string | null): boolean {
  if (!error) return false;
  const lower = error.toLowerCase();
  return (
    lower.includes("appimage") ||
    lower.includes("permission denied") ||
    lower.includes("read-only file system") ||
    lower.includes(".deb") ||
    lower.includes("dpkg")
  );
}

export function UpdateModal() {
  const { t } = useTranslation();
  const status = useUpdaterStore((s) => s.status);
  const currentVersion = useUpdaterStore((s) => s.currentVersion);
  const available = useUpdaterStore((s) => s.available);
  const progress = useUpdaterStore((s) => s.progress);
  const error = useUpdaterStore((s) => s.error);
  const modalOpen = useUpdaterStore((s) => s.modalOpen);
  const downloadUpdate = useUpdaterStore((s) => s.downloadUpdate);
  const installAndRestart = useUpdaterStore((s) => s.installAndRestart);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const closeModal = useUpdaterStore((s) => s.closeModal);
  const dismissAvailable = useUpdaterStore((s) => s.dismissAvailable);
  const hasRunningJobs = useBackupStore((s) =>
    s.jobs.some((job) => job.status === "running")
  );

  if (!modalOpen) return null;

  const nextVersion = available?.version ?? currentVersion;
  const isBusy = status === "downloading" || status === "installing";
  const showLinuxHint =
    typeof navigator !== "undefined" &&
    navigator.userAgent.toLowerCase().includes("linux") &&
    isLikelyLinuxPackageRestriction(error);

  const footer = (
    <div className="flex items-center justify-end gap-2">
      {status === "available" && (
        <>
          <Button variant="secondary" onClick={dismissAvailable}>
            {t("updateLaterBtn")}
          </Button>
          <Button variant="primary" icon="download" onClick={() => void downloadUpdate()}>
            {t("updateDownloadBtn")}
          </Button>
        </>
      )}
      {status === "downloading" && (
        <Button variant="primary" disabled>
          {t("updateDownloading")}
        </Button>
      )}
      {status === "ready" && (
        <>
          <Button variant="secondary" onClick={closeModal}>
            {t("updateLaterBtn")}
          </Button>
          <Button variant="primary" icon="refresh" onClick={() => void installAndRestart()}>
            {t("updateInstallRestartBtn")}
          </Button>
        </>
      )}
      {status === "installing" && (
        <Button variant="primary" disabled>
          {t("updateInstalling")}
        </Button>
      )}
      {status === "error" && (
        <>
          <Button variant="secondary" onClick={closeModal}>
            {t("stClose")}
          </Button>
          <Button variant="primary" icon="refresh" onClick={() => void checkForUpdates({ silent: false })}>
            {t("updateRetryBtn")}
          </Button>
        </>
      )}
      {(status === "up-to-date" || status === "unconfigured" || status === "idle" || status === "checking") && (
        <Button variant="secondary" onClick={closeModal}>
          {t("stClose")}
        </Button>
      )}
    </div>
  );

  const progressLabel = progress?.total
    ? `${t("updateDownloading")} (${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)})`
    : t("updateDownloading");

  return (
    <Modal
      open={modalOpen}
      onClose={isBusy ? undefined : closeModal}
      dismissible={!isBusy}
      title={t("updateModalTitle")}
      subtitle={t("updateModalSubtitle")
        .replace("{current}", currentVersion)
        .replace("{next}", nextVersion)}
      icon="download"
      size="md"
      minWidth={420}
      minHeight={280}
      footer={footer}
    >
      <div className="flex flex-col gap-3">
        {hasRunningJobs && (status === "available" || status === "ready") && (
          <Alert tone="warning">{t("updateActiveJobsWarning")}</Alert>
        )}

        {status === "downloading" && (
          <ProgressBar value={progress?.percent} label={progressLabel} />
        )}

        {status === "ready" && (
          <Alert tone="success">
            {t("updateReadyToInstall").replace("{version}", nextVersion)}
          </Alert>
        )}

        {status === "installing" && (
          <ProgressBar label={t("updateInstalling")} />
        )}

        {status === "error" && (
          <Alert tone="destructive" title={t("updateErrorTitle")} details={error ?? undefined}>
            {showLinuxHint ? t("updateLinuxDebHint") : (error ?? t("updateErrorTitle"))}
          </Alert>
        )}

        {available && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span className="font-medium text-[var(--text-primary)]">{t("updateReleaseNotes")}</span>
              {available.date ? <span>{available.date}</span> : null}
            </div>
            <div
              className="max-h-56 overflow-y-auto rounded border border-[var(--separator)] bg-[var(--surface)] p-3 text-xs whitespace-pre-wrap text-[var(--text-secondary)]"
            >
              {available.body?.trim() ? available.body : t("updateNoReleaseNotes")}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
