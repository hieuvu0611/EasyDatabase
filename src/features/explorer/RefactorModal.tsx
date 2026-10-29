import { useState } from "react";
import { Alert, Badge, Button, FormField, Input, Modal, SectionLabel, Textarea } from "../../shared/ds";
import { getRefactorPreview, executeRefactor, type DependencyInfo } from "./schemaApi";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";

interface RefactorModalProps {
  connId: string;
  table: string;
  namespace?: string;
  column: string | null; // null if refactoring table
  oldName: string;
  onClose: () => void;
  onSuccess: () => void;
}

export function RefactorModal({
  connId,
  table,
  namespace,
  column,
  oldName,
  onClose,
  onSuccess,
}: RefactorModalProps) {
  const { t } = useTranslation();
  const [newName, setNewName] = useState("");
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [dependencies, setDependencies] = useState<DependencyInfo[]>([]);
  const [ddl, setDdl] = useState("");
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const { toast } = useToast();

  const isColumn = column !== null;

  const handlePreview = async () => {
    if (!newName.trim() || newName.trim() === oldName) {
      toast(t("toastEnterDifferentName"), "info");
      return;
    }
    setLoading(true);
    try {
      const preview = await getRefactorPreview(connId, table, column, newName.trim(), namespace);
      setDependencies(preview.dependencies);
      setDdl(preview.generated_ddl);
      setPreviewLoaded(true);
    } catch (e) {
      toast(`${t("toastRefactorPreviewFailed")}: ${e}`, "error");
    } finally {
      setLoading(false);
    }
  };

  const handleExecute = async () => {
    if (!ddl.trim()) return;
    setExecuting(true);
    try {
      await executeRefactor(connId, ddl, namespace);
      toast(
        isColumn
          ? t("toastRefactorSuccessColumn")
          : t("toastRefactorSuccessTable"),
        "success"
      );
      onSuccess();
      onClose();
    } catch (e) {
      toast(`${t("toastRefactorExecutionFailed")}: ${e}`, "error");
    } finally {
      setExecuting(false);
    }
  };

  const canPreview = !loading && newName.trim() !== "" && newName.trim() !== oldName;
  const previewReason = newName.trim() === "" ? t("enterNewNamePlaceholder") : newName.trim() === oldName ? t("toastEnterDifferentName") : undefined;

  return (
    <Modal
      size="lg"
      icon="sparkles"
      tone="warning"
      title={`${t("refactorRenameTitle")}: ${isColumn ? `${t("columnLabel")} ${table}.${column}` : `${t("tableLabel")} ${table}`}`}
      onClose={onClose}
      minWidth={520}
      minHeight={420}
      footer={
        <>
          <Button variant="borderless" onClick={onClose}>{t("cancelButton")}</Button>
          <Button
            variant="primary"
            icon="play"
            loading={executing}
            disabled={!previewLoaded || !ddl.trim()}
            disabledReason={!previewLoaded ? t("previewBtn") : undefined}
            onClick={handleExecute}
          >
            {t("executeRefactoringBtn")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-4">
          <FormField label={t("oldNameLabel")}>
            <Input readOnly value={oldName} mono />
          </FormField>
          <FormField label={t("newNameLabel")}>
            <Input
              data-autofocus
              mono
              placeholder={t("enterNewNamePlaceholder")}
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                setPreviewLoaded(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (canPreview) handlePreview();
                }
              }}
              trailing={
                <Button size="sm" loading={loading} disabled={!canPreview} disabledReason={previewReason} onClick={handlePreview}>
                  {t("previewBtn")}
                </Button>
              }
            />
          </FormField>
        </div>

        <Alert tone="warning" title={t("refactorSafetyAlertTitle")}>{t("refactorSafetyAlertDesc")}</Alert>

        {previewLoaded && (
          <>
            <section className="flex flex-col gap-2">
              <SectionLabel count={dependencies.length}>{t("affectedDependenciesLabel")}</SectionLabel>
              {dependencies.length === 0 ? (
                <div className="ed-t-caption">{t("noDependenciesFound")}</div>
              ) : (
                <ul className="flex flex-col gap-1" style={{ listStyle: "none", margin: 0, padding: 0 }}>
                  {dependencies.map((dep, idx) => (
                    <li key={idx} className="flex items-center gap-2">
                      <Badge tone="accent">{dep.object_type}</Badge>
                      <code style={{ fontFamily: "var(--font-mono)" }}>{dep.object_name}</code>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="flex flex-col gap-2">
              <SectionLabel>{t("refactoringSqlScriptLabel")}</SectionLabel>
              <Textarea mono rows={8} value={ddl} onChange={(e) => setDdl(e.target.value)} aria-label={t("refactoringSqlScriptLabel")} />
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
