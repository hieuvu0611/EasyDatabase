import { useState, useEffect } from "react";
import { useErStore } from "./erStore";
import { executeErSql } from "./erApi";
import {
  generateDiff,
  generateSql,
  generateMongooseCode,
  generatePrismaCode,
  SchemaGenerationError,
} from "./ddlGenerator";
import {
  Alert,
  Badge,
  Button,
  CodeBlock,
  ConfirmDialog,
  EmptyState,
  Modal,
  Tabs,
} from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface ForwardEngineeringModalProps {
  onClose: () => void;
}

type FeTab = "sql" | "mongoose" | "prisma";

const RELOAD_DELAY_MS = 1500;

export function ForwardEngineeringModal({ onClose }: ForwardEngineeringModalProps) {
  const { t } = useTranslation();
  const { initialSchema, currentSchema, dbType, connectionId, database, loadSchema } =
    useErStore();
  const isMongo = dbType === "mongodb";
  const [activeTab, setActiveTab] = useState<FeTab>(isMongo ? "mongoose" : "sql");
  const [code, setCode] = useState("");
  const [executing, setExecuting] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generationError, setGenerationError] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const diff = generateDiff(initialSchema, currentSchema);

  useEffect(() => {
    setActiveTab(isMongo ? "mongoose" : "sql");
  }, [isMongo]);

  useEffect(() => {
    try {
      if (isMongo) {
        if (activeTab === "mongoose" && currentSchema) {
          setCode(generateMongooseCode(currentSchema));
        } else if (activeTab === "prisma" && currentSchema) {
          setCode(generatePrismaCode(currentSchema, "mongodb"));
        }
      } else if (activeTab === "sql") {
        setCode(generateSql(diff, dbType as "postgres" | "mysql"));
      } else if (activeTab === "prisma" && currentSchema) {
        setCode(generatePrismaCode(currentSchema, dbType as "postgres" | "mysql"));
      }
      setGenerationError(false);
    } catch (error) {
      if (!(error instanceof SchemaGenerationError)) throw error;
      setCode("");
      setGenerationError(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, currentSchema, dbType, isMongo]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      setError(t("feCopyFailed"));
    }
  };

  const handleExecute = async () => {
    setConfirmOpen(false);
    if (!connectionId || isMongo || executing) return;
    setExecuting(true);
    setError(null);
    setSuccess(null);
    try {
      await executeErSql(connectionId, code, database ?? undefined);
      setSuccess(t("feSuccessMsg"));
      setTimeout(async () => {
        await loadSchema(connectionId, dbType!, database ?? undefined);
        setExecuting(false);
        onClose();
      }, RELOAD_DELAY_MS);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : typeof e === "string" ? e : t("feFailedMsg"));
      setExecuting(false);
    }
  };

  const hasChanges =
    diff.tablesToCreate.length > 0 ||
    diff.tablesToDrop.length > 0 ||
    diff.tablesToAlter.length > 0;
  const isSqlTab = !isMongo && activeTab === "sql";
  const canApply = isSqlTab && hasChanges && !!code && !success && !generationError;
  const hasDrops =
    diff.tablesToDrop.length > 0 ||
    diff.tablesToAlter.some((a) => a.columnsToDrop.length > 0);

  const tabItems = [
    isMongo
      ? { value: "mongoose", label: t("feTabMongoose") }
      : { value: "sql", label: t("feTabSql") },
    { value: "prisma", label: t("feTabPrisma") },
  ];

  const renderBody = () => {
    if (isSqlTab && !hasChanges) {
      return (
        <EmptyState
          tone="success"
          icon="check-circle"
          title={t("feUpToDateTitle")}
          description={t("feNoChanges")}
        />
      );
    }
    return (
      <CodeBlock
        wrap
        lineNumbers
        language={activeTab === "sql" ? "sql" : undefined}
        title={tabItems.find((i) => i.value === activeTab)?.label}
        code={code}
      />
    );
  };

  return (
    <>
      <Modal
        open
        size="lg"
        icon="database"
        title={t("feDesignerTitle")}
        subtitle={t("feDesignerDesc")}
        height={640}
        onClose={executing ? undefined : onClose}
        footerStart={
          isMongo ? (
            <span className="ed-t-body" style={{ color: "var(--text-secondary)" }}>
              {t("feMongoGeneratedDesc")}
            </span>
          ) : undefined
        }
        footer={
          <>
            <Button onClick={onClose} disabled={executing}>
              {t("cancelButton")}
            </Button>
            <Button icon="copy" onClick={handleCopy} disabled={!code}>
              {t("feCopyCode")}
            </Button>
            {canApply ? (
              <Button
                variant="primary"
                icon="play"
                loading={executing}
                disabled={executing}
                onClick={() => setConfirmOpen(true)}
              >
                {executing ? t("feMigrating") : t("feExecuteBtn")}
              </Button>
            ) : null}
          </>
        }
      >
        <div className="flex flex-col" style={{ gap: "var(--space-3)" }}>
          <Tabs
            items={tabItems}
            value={activeTab}
            onChange={(v) => setActiveTab(v as FeTab)}
          />

          {isSqlTab && hasChanges ? (
            <Alert tone="info" title={t("feDiffTitle")}>
              <div className="flex flex-wrap" style={{ gap: "var(--space-2)" }}>
                <Badge tone="success">
                  + {t("feDiffCreate")}: {diff.tablesToCreate.length} {t("feTablesCount")}
                </Badge>
                <Badge tone="destructive">
                  - {t("feDiffDrop")}: {diff.tablesToDrop.length} {t("feTablesCount")}
                </Badge>
                <Badge tone="warning">
                  ~ {t("feDiffAlter")}: {diff.tablesToAlter.length} {t("feTablesCount")}
                </Badge>
              </div>
            </Alert>
          ) : null}

          {renderBody()}

          {generationError ? <Alert tone="destructive">{t("feUnsupportedDefinition")}</Alert> : null}
          {error ? <Alert tone="destructive">{error}</Alert> : null}
          {success ? <Alert tone="success">{success}</Alert> : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        tone={hasDrops ? "destructive" : "warning"}
        title={t("feConfirmTitle")}
        subtitle={database ?? undefined}
        impact={[
          { label: t("feDiffCreate"), value: diff.tablesToCreate.length, tone: "success" },
          { label: t("feDiffAlter"), value: diff.tablesToAlter.length, tone: "warning" },
          { label: t("feDiffDrop"), value: diff.tablesToDrop.length, tone: "destructive" },
        ]}
        alert={{ title: t("feCaution"), body: t("feCautionDesc") }}
        confirmText={hasDrops && database ? database : undefined}
        confirmLabel={t("feExecuteBtn")}
        cancelLabel={t("cancelButton")}
        onConfirm={handleExecute}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}
