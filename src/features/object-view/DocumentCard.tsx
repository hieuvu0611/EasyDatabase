import { memo, useState, Fragment } from "react";
import { Badge, Button, Checkbox, IconButton, Input, Select, type MenuEntry, MenuButton } from "../../shared/ds";
import { JsonNode, detectBsonType } from "../../shared/ui/JsonTree";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { useSafeTimeout } from "../../hooks/useSafeTimeout";
import { DocDeleteDialog, EditDocumentModal } from "./DocumentDialogs";
import {
  FIELD_TYPES,
  convertToType,
  defaultForType,
  formatDocPkDisplay,
  isCurrentType,
  serializeDocPkKey,
  type FieldType,
} from "./documentFieldTypes";

/** Fields shown before the user expands the card. */
const COLLAPSED_FIELDS = 6;
const COPIED_RESET_MS = 1200;
const ID_PREVIEW_CHARS = 30;

export interface DocumentCardProps {
  objectId: string;
  doc: Record<string, unknown>;
  index: number;
  primaryKey?: string;
  onDelete?: (doc: Record<string, unknown>) => Promise<void>;
  onEdit?: (pkValue: unknown, json: string) => Promise<void>;
  onUpdateField?: (pkValue: unknown, key: string, newValue: unknown) => Promise<void>;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  isMongo?: boolean;
}

export const DocumentCard = memo(function DocumentCard({
  objectId, doc, index, primaryKey = "_id", onDelete, onEdit, onUpdateField, isSelected, onToggleSelect, isMongo = false,
}: DocumentCardProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const scheduleTimeout = useSafeTimeout();
  const [copied, setCopied] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // Tri-state: undefined = per-node defaults; true/false = forced. `treeEpoch` remounts nodes so the override applies.
  const [forcedOpen, setForcedOpen] = useState<boolean | undefined>(undefined);
  const [treeEpoch, setTreeEpoch] = useState(0);
  const [isAddingField, setIsAddingField] = useState(false);
  const [newFieldName, setNewFieldName] = useState("");
  const [newFieldType, setNewFieldType] = useState<FieldType>("string");

  const pkValue =
    doc[primaryKey] !== undefined
      ? doc[primaryKey]
      : doc._id !== undefined
      ? doc._id
      : doc.id;
  const hasPk = pkValue !== undefined && pkValue !== null;
  const idDisplay = hasPk ? formatDocPkDisplay(pkValue) : "";
  const idSelectKey = hasPk ? serializeDocPkKey(pkValue) : null;
  const entries = Object.entries(doc);
  const shown = expanded ? entries : entries.slice(0, COLLAPSED_FIELDS);
  const hiddenCount = entries.length - COLLAPSED_FIELDS;

  const handleToggleAll = () => {
    const next = forcedOpen === true ? false : true;
    setForcedOpen(next);
    if (next) setExpanded(true);
    setTreeEpoch((n) => n + 1);
  };

  const handleCopy = () => {
    void navigator.clipboard.writeText(JSON.stringify(doc, null, 2));
    setCopied(true);
    scheduleTimeout(() => setCopied(false), COPIED_RESET_MS);
  };

  const handleDelete = async () => {
    setShowDelete(false);
    if (!onDelete) return;
    setDeleting(true);
    try { await onDelete(doc); } finally { setDeleting(false); }
  };

  /** Replaces the whole document, then toasts the outcome. Returns whether it succeeded. */
  const replaceDoc = async (next: Record<string, unknown>, successMsg: string): Promise<boolean> => {
    if (!onEdit || !hasPk) return false;
    try {
      await onEdit(pkValue, JSON.stringify(next));
      toast(successMsg, "success");
      return true;
    } catch (e) {
      toast(t("docFieldFailed").replace("{error}", String(e)), "error");
      return false;
    }
  };

  const handleDeleteField = (key: string) => {
    const { [key]: _removed, ...rest } = doc;
    return replaceDoc(rest, t("docFieldDeleted"));
  };

  const handleChangeType = (key: string, type: FieldType) =>
    replaceDoc({ ...doc, [key]: convertToType(doc[key], type) }, t("docTypeChanged").replace("{type}", type));

  const handleAddField = async () => {
    const name = newFieldName.trim();
    if (!name) return;
    if (name in doc) { toast(t("docFieldExists"), "error"); return; }
    if (await replaceDoc({ ...doc, [name]: defaultForType(newFieldType) }, t("docFieldAdded"))) {
      setIsAddingField(false);
    }
  };

  const fieldMenu = (key: string, value: unknown): MenuEntry[] => [
    { heading: t("docChangeType") },
    ...FIELD_TYPES.map((type) => ({
      label: isCurrentType(value, type, detectBsonType(value)) ? `${type} ✓` : type,
      onSelect: () => void handleChangeType(key, type),
    })),
    ...(key !== primaryKey
      ? [{ separator: true as const }, { label: t("docDeleteField"), icon: "trash", danger: true, onSelect: () => void handleDeleteField(key) }]
      : []),
  ];

  return (
    <>
      <div
        className="ed-card"
        style={{ background: isSelected ? "var(--selection)" : undefined }}
      >
        <header className="ed-card-head" style={{ padding: "6px var(--space-3)" }}>
          {idSelectKey ? (
            <Checkbox checked={isSelected} aria-label={t("docSelectCard")} onChange={() => onToggleSelect(idSelectKey)} />
          ) : null}
          <span className="ed-t-caption" style={{ fontFamily: "var(--font-mono)" }}>#{index + 1}</span>
          {idDisplay ? (
            <span className="ed-t-caption" style={{ fontFamily: "var(--font-mono)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={idDisplay}>
              {idDisplay.length > ID_PREVIEW_CHARS ? `${idDisplay.slice(0, ID_PREVIEW_CHARS)}…` : idDisplay}
            </span>
          ) : null}
          <span style={{ flex: 1 }} />
          <IconButton size="sm" icon="chevrons-ud" label={forcedOpen === true ? t("docCollapseAll") : t("docExpandAll")} onClick={handleToggleAll} />
          <IconButton size="sm" icon={copied ? "check" : "copy"} label={t("docCopyJson")} onClick={handleCopy} />
          {onEdit ? <IconButton size="sm" icon="pencil" label={t("docEditJson")} onClick={() => setShowEdit(true)} /> : null}
          {onDelete ? <IconButton size="sm" icon="trash" label={t("docDeleteDoc")} disabled={deleting} onClick={() => setShowDelete(true)} /> : null}
        </header>
        <div style={{ padding: "var(--space-2) var(--space-3)" }}>
          <div className="ed-kv" style={{ gridTemplateColumns: "minmax(80px, max-content) minmax(0, 1fr) auto" }}>
            {shown.map(([key, value]) => {
              const bson = detectBsonType(value);
              const editable = key !== primaryKey && !!onUpdateField;
              return (
                <Fragment key={key}>
                  <span className="ed-kv-k" title={key}>
                    {key} {bson ? <Badge size="xs" mono>{bson}</Badge> : null}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <JsonNode
                      key={treeEpoch}
                      value={value}
                      depth={0}
                      initialOpen={forcedOpen}
                      isEditable={editable}
                      onChange={(newValue) => (onUpdateField && hasPk ? onUpdateField(pkValue, key, newValue) : Promise.resolve())}
                    />
                  </div>
                  {isMongo && onEdit ? (
                    <MenuButton label={t("docFieldActions")} items={fieldMenu(key, value)} />
                  ) : (
                    <span />
                  )}
                </Fragment>
              );
            })}
          </div>
          <div className="flex items-center gap-2 flex-wrap" style={{ paddingTop: entries.length > 0 ? "var(--space-2)" : 0 }}>
            {hiddenCount > 0 ? (
              <Button size="sm" variant="borderless" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
                {expanded ? t("docShowLess") : t("docShowAll").replace("{n}", String(entries.length))}
              </Button>
            ) : null}
            {isMongo && onEdit && !isAddingField ? (
              <Button size="sm" variant="borderless" icon="plus" onClick={() => { setIsAddingField(true); setNewFieldName(""); setNewFieldType("string"); }}>
                {t("docAddField")}
              </Button>
            ) : null}
            {isAddingField ? (
              <div className="flex items-center gap-2 min-w-0">
                <Input
                  size="sm"
                  mono
                  autoFocus
                  placeholder={t("docFieldName")}
                  aria-label={t("docFieldName")}
                  value={newFieldName}
                  onChange={(e) => setNewFieldName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") void handleAddField(); if (e.key === "Escape") setIsAddingField(false); }}
                />
                <Select
                  size="sm"
                  aria-label={t("docChangeType")}
                  value={newFieldType}
                  options={[...FIELD_TYPES]}
                  onChange={(e) => setNewFieldType(e.target.value as FieldType)}
                />
                <IconButton size="sm" icon="check" label={t("docAddField")} onClick={() => void handleAddField()} />
                <IconButton size="sm" icon="x" label={t("docCancel")} onClick={() => setIsAddingField(false)} />
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {showDelete ? <DocDeleteDialog doc={doc} index={index} onConfirm={handleDelete} onCancel={() => setShowDelete(false)} /> : null}
      {showEdit && onEdit ? (
        <EditDocumentModal
          objectId={objectId}
          doc={doc}
          pkValue={pkValue}
          onSave={async (id, json) => { await onEdit(id, json); setShowEdit(false); }}
          onCancel={() => setShowEdit(false)}
        />
      ) : null}
    </>
  );
});
