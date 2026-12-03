import { useTranslation } from "../../hooks/useTranslation";
import { Button, Icon, IconButton } from "../../shared/ds";
import { useUpdaterStore } from "./updaterStore";

export function UpdateBanner() {
  const { t } = useTranslation();
  const status = useUpdaterStore((s) => s.status);
  const available = useUpdaterStore((s) => s.available);
  const dismissedVersion = useUpdaterStore((s) => s.dismissedVersion);
  const modalOpen = useUpdaterStore((s) => s.modalOpen);
  const openModal = useUpdaterStore((s) => s.openModal);
  const dismissAvailable = useUpdaterStore((s) => s.dismissAvailable);

  const isVisible =
    !modalOpen &&
    available != null &&
    dismissedVersion !== available.version &&
    (status === "available" || status === "ready");

  if (!isVisible) return null;

  const message = (
    status === "ready" ? t("updateBannerReady") : t("updateBannerAvailable")
  ).replace("{version}", available.version);

  const actionLabel =
    status === "ready" ? t("updateInstallRestartBtn") : t("stUpdateViewDetails");

  return (
    <div
      role="status"
      data-testid="update-banner"
      className="ed-t-label flex shrink-0 items-center justify-between gap-3 px-4 py-1.5"
      style={{
        background: "var(--selection)",
        borderBottom: "1px solid var(--separator)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon name="download" size={16} className="shrink-0 text-[var(--accent-text)]" />
        <span className="truncate font-medium">{message}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          variant="primary"
          size="sm"
          icon={status === "ready" ? "refresh" : "download"}
          onClick={openModal}
        >
          {actionLabel}
        </Button>
        <IconButton
          icon={<Icon name="x" size={18} />}
          label={t("updateBannerDismiss")}
          onClick={dismissAvailable}
        />
      </div>
    </div>
  );
}
