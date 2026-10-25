import { useState } from "react";
import { createPortal } from "react-dom";
import { open as nativeOpen } from "@tauri-apps/plugin-dialog";
import { Button, FormField, Input, SegmentedControl } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { useSettingsStore } from "../../stores/settingsStore";
import { S3ObjectPicker } from "../cloud/S3ObjectPicker";
import { backupExtension, linkExistingCheckpoint, type CheckpointTarget } from "./checkpointJobs";

interface Props {
  target: CheckpointTarget;
  /** Modal footer element the primary action is rendered into. */
  footerSlot: HTMLElement | null;
}

/** Where the existing backup comes from: a typed path/link, a file on this machine, or S3. */
type LinkSourceKind = "typed" | "local" | "s3";

/** `s3://b/dir/public_v1.sql` or `/x/public_v1.sql` → `public_v1`: a default version name. */
const nameFromLink = (link: string) => (link.split(/[\\/]/).pop() ?? "").replace(/\.[^.]+$/, "");

/** Save a backup that already exists — typed link, local file or S3 object — as a version. */
export function LinkVersionForm({ target, footerSlot }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const bucket = useSettingsStore((s) => s.settings.backup.s3?.bucket ?? null);
  const [kind, setKind] = useState<LinkSourceKind>("typed");
  const [link, setLink] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const s3Prefix = bucket ? `s3://${bucket}/` : null;
  const disabledReason = !link.trim() ? t("checkpointNeedLink") : !name.trim() ? t("checkpointNeedName") : null;
  const sourceHints: Record<LinkSourceKind, string> = {
    typed: t("checkpointSourceTypedHint"),
    local: t("checkpointSourceLocalHint"),
    s3: t("checkpointSourceS3Hint"),
  };

  const applyLink = (next: string) => {
    setLink(next);
    // Only prefill; never overwrite a name the user already typed.
    if (!name.trim()) setName(nameFromLink(next.trim()));
  };

  const changeKind = (next: LinkSourceKind) => {
    setKind(next);
    setLink("");
  };

  const handleBrowse = async () => {
    try {
      const selected = await nativeOpen({
        multiple: false,
        directory: false,
        filters: [{ name: "Backup File", extensions: [backupExtension(target.engine)] }],
      });
      if (selected) applyLink(selected);
    } catch (e) {
      toast(`${t("failedOpenDialog")}: ${e}`, "error");
    }
  };

  const handleLink = async () => {
    const version = { name: name.trim(), note: note.trim() };
    try {
      await linkExistingCheckpoint(target, version, link.trim());
      setLink("");
      setName("");
      setNote("");
      toast(`${t("checkpointLinked")}: ${version.name}`, "success");
    } catch (e) {
      toast(`${t("checkpointFailed")}: ${e}`, "error");
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <FormField label={t("checkpointSourceLabel")} hint={bucket ? sourceHints[kind] : `${sourceHints[kind]} ${t("checkpointSourceS3Disabled")}`}>
        <SegmentedControl
          size="sm"
          fullWidth
          label={t("checkpointSourceLabel")}
          value={kind}
          onChange={(v) => changeKind(v as LinkSourceKind)}
          options={[
            { value: "typed", label: t("ckSrcTyped") },
            { value: "local", label: t("ckSrcLocal") },
            { value: "s3", label: t("storageS3"), disabled: !bucket },
          ]}
        />
      </FormField>

      {kind === "typed" && (
        <FormField label={t("checkpointLinkLabel")} required hint={t("checkpointLinkTooltip")}>
          <Input
            mono
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onBlur={() => !name.trim() && link.trim() && setName(nameFromLink(link.trim()))}
            placeholder={t("checkpointLinkPlaceholder")}
          />
        </FormField>
      )}

      {kind === "local" && (
        <FormField label={t("checkpointLinkLabel")} required>
          <Input
            mono
            readOnly
            value={link}
            title={link || undefined}
            placeholder={`${t("checkpointNoFileChosen")} (.${backupExtension(target.engine)})`}
            trailing={<Button size="sm" variant="borderless" icon="folder" onClick={() => void handleBrowse()}>{t("browseBtn")}</Button>}
          />
        </FormField>
      )}

      {kind === "s3" && s3Prefix && (
        <S3ObjectPicker
          namespace={target.namespace}
          selectedKey={link.startsWith(s3Prefix) ? link.slice(s3Prefix.length) : null}
          onSelect={(key) => applyLink(`${s3Prefix}${key}`)}
        />
      )}

      <FormField label={t("ckNameLabel")} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("checkpointNamePlaceholder")} maxLength={100} />
      </FormField>
      <FormField label={t("ckNoteLabel")} optional>
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("checkpointNotePlaceholder")} maxLength={1000} />
      </FormField>
      {footerSlot && createPortal(
        <Button
          variant="primary"
          icon="plus"
          onClick={() => void handleLink()}
          disabled={disabledReason != null}
          disabledReason={disabledReason ?? undefined}
        >
          {t("linkCheckpointBtn")}
        </Button>,
        footerSlot,
      )}
    </div>
  );
}
