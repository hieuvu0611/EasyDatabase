import type { SchemaDiffResult, TableDataDiff } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";
import { ConfirmDialog, EnvironmentBadge, type Env } from "../../shared/ds";

interface SyncConfirmModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  syncing: boolean;
  activeSubTab: "schema" | "data";
  sourceName: string;
  targetName: string;
  targetEnv: string;
  isTargetProduction: boolean;
  schemaDiff: SchemaDiffResult | null;
  dataDiff: TableDataDiff | null;
  destructiveCount: number;
  includeDrops: boolean;
  includeDeletes: boolean;
}

type ImpactItem = {
  label: string;
  value: number;
  tone?: "success" | "warning" | "destructive";
};

export function SyncConfirmModal({
  open,
  onClose,
  onConfirm,
  syncing,
  activeSubTab,
  sourceName,
  targetName,
  targetEnv,
  isTargetProduction,
  schemaDiff,
  dataDiff,
  destructiveCount,
  includeDrops,
  includeDeletes,
}: SyncConfirmModalProps) {
  const { t } = useTranslation();

  if (!open) return null;

  const countTables = (type: string) =>
    schemaDiff?.tables.filter((tbl) => tbl.diff_type === type).length ?? 0;

  const deleteRows =
    activeSubTab === "data" && includeDeletes ? (dataDiff?.deletes.length ?? 0) : 0;
  const dropCount =
    activeSubTab === "schema" && includeDrops ? destructiveCount : 0;
  const hasDestructive = deleteRows > 0 || dropCount > 0;
  const requiresTyping = isTargetProduction || hasDestructive;

  const impact: ImpactItem[] =
    activeSubTab === "schema"
      ? [
          { label: t("csImpactCreates"), value: countTables("CREATE"), tone: "success" },
          { label: t("csImpactAlters"), value: countTables("ALTER"), tone: "warning" },
          { label: t("csImpactDrops"), value: dropCount, tone: "destructive" },
        ]
      : [
          { label: t("csImpactInserts"), value: dataDiff?.inserts.length ?? 0, tone: "success" },
          { label: t("csImpactUpdates"), value: dataDiff?.updates.length ?? 0, tone: "warning" },
          { label: t("csImpactDeletes"), value: deleteRows, tone: "destructive" },
        ];

  return (
    <ConfirmDialog
      open
      tone={hasDestructive || isTargetProduction ? "destructive" : "warning"}
      title={
        isTargetProduction
          ? t("csCriticalProdSyncTitle")
          : t("csConfirmDbSyncTitle")
      }
      subtitle={
        <>
          {sourceName} → {targetName}{" "}
          <EnvironmentBadge env={targetEnv as Env} />
        </>
      }
      impact={impact}
      alert={
        hasDestructive || isTargetProduction
          ? {
              title: t("csWarningDataLossTitle"),
              body: t("csWarningDataLossDesc"),
            }
          : undefined
      }
      confirmText={requiresTyping ? targetName : undefined}
      confirmLabel={
        syncing
          ? t("csApplyingBtn")
          : t("csConfirmApplyTo").replace("{target}", targetName)
      }
      loading={syncing}
      onConfirm={onConfirm}
      onCancel={onClose}
    >
      {t("csConfirmSyncDesc")}{" "}
      <strong>{targetName}</strong>.
    </ConfirmDialog>
  );
}
