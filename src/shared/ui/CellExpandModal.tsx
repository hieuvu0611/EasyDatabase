import { useMemo, useState } from "react";
import { Badge, Button, IconButton, Modal, SegmentedControl, Textarea } from "../ds";
import { formatCellValue, toJsonCellValue } from "./formatCellValue";
import { JsonNode } from "./JsonTree";
import { useTranslation } from "../../hooks/useTranslation";
import { useSafeTimeout } from "../../hooks/useSafeTimeout";
import { useUnsavedDraft } from "../../features/workspace/unsavedWork";

type ViewMode = "tree" | "raw";

interface CellExpandModalProps {
  column: string;
  value: unknown;
  objectId?: string;
  onClose: () => void;
  /** When provided, JSON values become editable and Save stages the new value. */
  onSave?: (newValue: unknown) => void;
}

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

export function CellExpandModal({ column, value, objectId, onClose, onSave }: CellExpandModalProps) {
  const { t } = useTranslation();
  const { raw, isJson } = useMemo(() => formatCellValue(value), [value]);
  const jsonCell = useMemo(() => toJsonCellValue(value), [value]);
  const isEditable = Boolean(onSave) && jsonCell !== null;

  const [mode, setMode] = useState<ViewMode>("tree");
  // Bumping treeKey remounts the tree so every node re-reads treeOpen.
  const [treeOpen, setTreeOpen] = useState<boolean | undefined>(undefined);
  const [treeKey, setTreeKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const scheduleTimeout = useSafeTimeout();
  const setAllOpen = (open: boolean) => {
    setTreeOpen(open);
    setTreeKey((k) => k + 1);
  };
  const [draft, setDraft] = useState<unknown>(jsonCell?.tree);
  const [rawText, setRawText] = useState(() => (jsonCell ? pretty(jsonCell.tree) : raw));

  const rawParsed = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(rawText) as unknown };
    } catch {
      return { ok: false as const };
    }
  }, [rawText]);

  const current = mode === "raw" && rawParsed.ok ? rawParsed.value : draft;
  const isDirty = isEditable && pretty(current) !== pretty(jsonCell?.tree);
  const canSwitchToTree = mode === "tree" || rawParsed.ok;
  const isRawInvalid = mode === "raw" && !rawParsed.ok;
  useUnsavedDraft(objectId, isDirty || (isEditable && isRawInvalid));

  const switchMode = (next: ViewMode) => {
    if (next === mode) return;
    if (next === "raw") setRawText(pretty(draft));
    else if (rawParsed.ok) setDraft(rawParsed.value);
    else return;
    setMode(next);
  };

  const handleSave = () => {
    if (!onSave || !jsonCell || isRawInvalid) return;
    onSave(jsonCell.fromString ? JSON.stringify(current) : current);
    onClose();
  };

  const copyText = jsonCell ? (mode === "raw" ? rawText : pretty(draft)) : raw;

  const footer = isEditable ? (
    <>
      <Button onClick={onClose}>{t("cancelButton")}</Button>
      <Button
        variant="primary"
        onClick={handleSave}
        disabled={!isDirty || isRawInvalid}
        disabledReason={isRawInvalid ? t("cellInvalidJson") : t("cellNoChanges")}
      >
        {t("saveButton")}
      </Button>
    </>
  ) : undefined;

  return (
    <Modal
      size="md"
      minWidth={360}
      minHeight={250}
      height={400}
      onClose={onClose}
      title={<span className="font-mono">{column}</span>}
      subtitle={isEditable ? (isRawInvalid ? t("cellInvalidJson") : t("cellTreeEditHint")) : undefined}
      footer={footer}
      footerStart={
        <>
          {isJson && <Badge mono>JSON</Badge>}
          {jsonCell && mode === "tree" && (
            <>
              <IconButton icon="chevrons-ud" label={t("cellExpandAll")} onClick={() => setAllOpen(true)} />
              <IconButton icon="chevrons-du" label={t("cellCollapseAll")} onClick={() => setAllOpen(false)} />
            </>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 h-full min-h-0">
        <div className="flex items-center justify-between gap-2 shrink-0">
          {jsonCell ? (
            <SegmentedControl
              size="sm"
              label={t("cellViewMode")}
              value={mode}
              onChange={(v) => switchMode(v as ViewMode)}
              options={[
                { value: "tree", label: t("cellViewTree"), disabled: !canSwitchToTree },
                { value: "raw", label: t("cellViewRaw") },
              ]}
            />
          ) : (
            <span />
          )}
          <Button
            size="sm"
            icon={copied ? "check" : "copy"}
            onClick={() => {
              void navigator.clipboard.writeText(copyText);
              setCopied(true);
              scheduleTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? t("cellCopied") : t("cellCopy")}
          </Button>
        </div>
        <div className="flex-1 overflow-auto min-h-0 flex flex-col">
          {!jsonCell && (
            <pre className="font-mono text-fg whitespace-pre-wrap break-words leading-relaxed">{raw}</pre>
          )}
          {jsonCell && mode === "tree" && (
            <div className="leading-relaxed" data-testid="json-tree">
              <JsonNode key={treeKey} value={draft} isEditable={isEditable} onChange={setDraft} initialOpen={treeOpen} />
            </div>
          )}
          {jsonCell &&
            mode === "raw" &&
            (isEditable ? (
              <Textarea
                mono
                value={rawText}
                invalid={!rawParsed.ok}
                onChange={(e) => setRawText(e.target.value)}
                aria-label={t("cellViewRaw")}
                className="flex-1"
              />
            ) : (
              <pre className="font-mono text-fg whitespace-pre-wrap break-words leading-relaxed">{rawText}</pre>
            ))}
        </div>
      </div>
    </Modal>
  );
}
