import { useState } from "react";
import { Button, EngineBadge, Modal, Tabs, type Engine } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { useSettingsStore } from "../../stores/settingsStore";
import { useConnectionStore } from "../connection/connectionStore";
import { useCheckpoints } from "./useCheckpoints";
import { CheckpointModeToggle, type CheckpointMode } from "./CheckpointModeToggle";
import { BackupVersionForm } from "./BackupVersionForm";
import { LinkVersionForm } from "./LinkVersionForm";
import { CheckpointRestorePanel } from "./CheckpointRestorePanel";

interface Props {
  connId: string;
  namespace: string;
  engine: string;
  onClose: () => void;
}

type Section = "create" | "restore";

const toEngine = (raw: string): Engine => (raw === "mongodb" ? "mongo" : raw === "mysql" || raw === "redis" ? raw : "postgres");

/** One tab bar: create a version (new backup or existing file) / list and restore versions. */
export function CheckpointModal({ connId, namespace, engine, onClose }: Props) {
  const { t } = useTranslation();
  const target = { connId, namespace, engine };
  const versions = useCheckpoints(connId, namespace);
  const defaultDir = useSettingsStore((s) => s.settings.backup.default_dir);
  const isS3Available = useSettingsStore((s) => s.settings.backup.s3 != null);
  const config = useConnectionStore((s) => s.savedConnections.find((c) => c.id === connId));
  const isReadOnly = config?.advanced?.read_only ?? false;
  const envTag = String(config?.advanced?.environment_tag ?? "");
  const isProduction = envTag === "production" || envTag === "prod";
  const [section, setSection] = useState<Section>("create");
  const [mode, setMode] = useState<CheckpointMode>("backup");
  // Forms portal their primary action into the modal footer through this element.
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);

  return (
    <Modal
      title={`${t("checkpointsTitle")}: ${namespace}`}
      subtitle={<EngineBadge engine={toEngine(engine)} />}
      icon="history"
      size="md"
      minWidth={400}
      onClose={onClose}
      footer={
        section === "create"
          ? <div ref={setFooterSlot} className="contents" />
          : <Button onClick={onClose}>{t("closeBtn")}</Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Tabs
          label={t("checkpointsTitle")}
          value={section}
          onChange={(v) => setSection(v as Section)}
          items={[
            { value: "create", label: t("checkpointCreateTab"), icon: "plus" },
            { value: "restore", label: `${t("checkpointRestoreTab")} (${versions.checkpoints.length})`, icon: "history" },
          ]}
        />
        {section === "create" ? (
          <div className="flex flex-col gap-4">
            <CheckpointModeToggle value={mode} onChange={setMode} />
            {mode === "link" ? (
              <LinkVersionForm target={target} footerSlot={footerSlot} />
            ) : (
              <BackupVersionForm target={target} defaultDir={defaultDir} isS3Available={isS3Available} footerSlot={footerSlot} />
            )}
          </div>
        ) : (
          <CheckpointRestorePanel target={target} versions={versions} isReadOnly={isReadOnly} isProduction={isProduction} />
        )}
      </div>
    </Modal>
  );
}
