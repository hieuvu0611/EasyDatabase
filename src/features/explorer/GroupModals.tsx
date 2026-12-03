import { useMemo, useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Button, Checkbox, EngineBadge, FormField, Input, ListRow, Modal, Radio, SearchField } from "../../shared/ds";
import { toDsEngine } from "../connection/engineMeta";
import type { ConnectionConfig } from "../../shared/types";

const LIST_MAX_HEIGHT = 240;
const NEW_GROUP_VALUE = "__new__";
const NO_GROUP_VALUE = "";

interface MoveGroupModalProps {
  conn: ConnectionConfig;
  existingGroups: string[];
  onClose: () => void;
  onMove: (conn: ConnectionConfig, newGroup?: string) => Promise<void>;
}

export function MoveGroupModal({ conn, existingGroups, onClose, onMove }: MoveGroupModalProps) {
  const { t } = useTranslation();
  const currentGroup = conn.group?.trim() ?? NO_GROUP_VALUE;
  const [choice, setChoice] = useState(currentGroup);
  const [newGroupName, setNewGroupName] = useState("");
  const [loading, setLoading] = useState(false);

  const isNew = choice === NEW_GROUP_VALUE;
  const target = isNew ? newGroupName.trim() : choice;
  const reason = isNew && !target ? t("grpNameRequired") : !isNew && target === currentGroup ? t("grpUnchanged") : undefined;

  const submit = async () => {
    if (reason || loading) return;
    setLoading(true);
    try {
      await onMove(conn, target || undefined);
      onClose();
    } finally {
      setLoading(false);
    }
  };

  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); void submit(); }
  };

  return (
    <Modal
      size="sm"
      icon="folder"
      title={t("moveToGroup")}
      subtitle={conn.name}
      onClose={onClose}
      footer={
        <>
          <Button variant="borderless" onClick={onClose}>{t("cancelButton")}</Button>
          <Button variant="primary" loading={loading} disabled={Boolean(reason)} disabledReason={reason} onClick={() => void submit()}>
            {t("grpMoveBtn")}
          </Button>
        </>
      }
    >
      <div role="radiogroup" aria-label={t("grpListLabel")} className="flex flex-col gap-1" onKeyDown={onEnter}>
        <Radio name="move-group" label={t("grpNoGroup")} checked={choice === NO_GROUP_VALUE} onChange={() => setChoice(NO_GROUP_VALUE)} />
        {existingGroups.map((grp) => (
          <Radio key={grp} name="move-group" label={grp} checked={choice === grp} onChange={() => setChoice(grp)} />
        ))}
        <Radio name="move-group" label={t("grpNewGroupOption")} checked={isNew} onChange={() => setChoice(NEW_GROUP_VALUE)} />
        {isNew ? (
          <FormField label={t("grpNameLabel")} required>
            <Input data-autofocus value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} placeholder={t("newGroupPlaceholder")} />
          </FormField>
        ) : null}
      </div>
    </Modal>
  );
}

interface CreateGroupModalProps {
  savedConnections: ConnectionConfig[];
  onClose: () => void;
  onCreate: (groupName: string, selectedConnIds: string[]) => Promise<void>;
}

export function CreateGroupModal({ savedConnections, onClose, onCreate }: CreateGroupModalProps) {
  const { t } = useTranslation();
  const [groupName, setGroupName] = useState("");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);

  const cleanName = groupName.trim();
  const nameTaken = savedConnections.some((c) => c.group?.trim() === cleanName) && cleanName !== "";
  const reason = !cleanName ? t("grpNameRequired") : nameTaken ? t("grpNameExists") : undefined;

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? savedConnections.filter((c) => c.name.toLowerCase().includes(q)) : savedConnections;
  }, [savedConnections, search]);
  const allVisibleSelected = visible.length > 0 && visible.every((c) => selectedIds.has(c.id));

  const toggleConn = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAllVisible = () =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const c of visible) {
        if (allVisibleSelected) next.delete(c.id);
        else next.add(c.id);
      }
      return next;
    });

  const submit = async () => {
    if (reason || loading) return;
    setLoading(true);
    try {
      await onCreate(cleanName, Array.from(selectedIds));
      onClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      size="sm"
      icon="folder-plus"
      title={t("createGroup")}
      subtitle={t("grpCreateHint")}
      onClose={onClose}
      footerStart={<span className="ed-t-caption">{t("grpSelectedCount").replace("{n}", String(selectedIds.size)).replace("{total}", String(savedConnections.length))}</span>}
      footer={
        <>
          <Button variant="borderless" onClick={onClose}>{t("cancelButton")}</Button>
          <Button variant="primary" loading={loading} disabled={Boolean(reason)} disabledReason={reason} onClick={() => void submit()}>
            {t("createGroup")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && !(e.target as HTMLInputElement).type.startsWith("search")) { e.preventDefault(); void submit(); } }}>
        <FormField label={t("grpNameLabel")} required error={nameTaken ? t("grpNameExists") : undefined}>
          <Input data-autofocus value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder={t("newGroupPlaceholder")} />
        </FormField>
        <div className="flex flex-col gap-2">
          <SearchField value={search} onValueChange={setSearch} placeholder={t("grpSearchConnections")} aria-label={t("grpSearchConnections")} />
          <Checkbox
            label={t("grpSelectAll")}
            checked={allVisibleSelected}
            indeterminate={!allVisibleSelected && visible.some((c) => selectedIds.has(c.id))}
            disabled={visible.length === 0}
            onChange={toggleAllVisible}
          />
          <div role="group" aria-label={t("grpConnections")} className="overflow-y-auto" style={{ maxHeight: LIST_MAX_HEIGHT }}>
            {visible.length === 0 ? <div className="ed-t-caption" style={{ padding: 8 }}>{t("grpNoMatches")}</div> : null}
            {visible.map((conn) => (
              <ListRow
                key={conn.id}
                role="listitem"
                selected={selectedIds.has(conn.id)}
                leading={
                  <span onClick={(e) => e.stopPropagation()}>
                    <Checkbox aria-label={conn.name} checked={selectedIds.has(conn.id)} onChange={() => toggleConn(conn.id)} />
                  </span>
                }
                label={conn.name}
                badges={<EngineBadge engine={toDsEngine(conn.db_type)} hideLabel />}
                meta={conn.group}
                onClick={() => toggleConn(conn.id)}
              />
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

interface RenameGroupModalProps {
  oldName: string;
  onClose: () => void;
  onRename: (oldName: string, newName: string) => Promise<void>;
}

export function RenameGroupModal({ oldName, onClose, onRename }: RenameGroupModalProps) {
  const { t } = useTranslation();
  const [newName, setNewName] = useState(oldName);
  const [loading, setLoading] = useState(false);
  const clean = newName.trim();
  const reason = !clean ? t("grpNameRequired") : undefined;

  const submit = async () => {
    if (reason || loading) return;
    if (clean === oldName) {
      onClose();
      return;
    }
    setLoading(true);
    try {
      await onRename(oldName, clean);
      onClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      size="sm"
      icon="pencil"
      title={t("renameGroup")}
      subtitle={oldName}
      onClose={onClose}
      footer={
        <>
          <Button variant="borderless" onClick={onClose}>{t("cancelButton")}</Button>
          <Button variant="primary" loading={loading} disabled={Boolean(reason)} disabledReason={reason} onClick={() => void submit()}>
            {t("saveButton")}
          </Button>
        </>
      }
    >
      <FormField label={t("grpNameLabel")} required>
        <Input
          data-autofocus
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submit(); } }}
        />
      </FormField>
    </Modal>
  );
}
