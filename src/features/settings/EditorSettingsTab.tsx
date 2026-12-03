import type { Settings } from "../../stores/settingsStore";
import { FormField, Input, Select, Switch } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { SettingsGroup, SettingsPage } from "./SettingsSection";

interface EditorSettingsTabProps {
  draft: Settings;
  setEditor: <K extends keyof Settings["editor"]>(
    key: K,
    val: Settings["editor"][K]
  ) => void;
  setQuery: <K extends keyof Settings["query"]>(
    key: K,
    val: Settings["query"][K]
  ) => void;
}

export function EditorSettingsTab({
  draft,
  setEditor,
  setQuery,
}: EditorSettingsTabProps) {
  const { t } = useTranslation();

  return (
    <SettingsPage title={t("editorSettingsTab")} description={t("stEditorDesc")}>
      <SettingsGroup title={t("stEditorSection")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label={t("editorKeymapLabel")}>
            <Select
              value={draft.editor.keymap}
              onChange={(e) => setEditor("keymap", e.target.value)}
              options={[
                { value: "default", label: t("keymapDefault") },
                { value: "vim", label: "Vim" },
                { value: "emacs", label: "Emacs" },
                { value: "sublime", label: "Sublime" },
              ]}
            />
          </FormField>
          <FormField label={t("tabSizeLabel")} hint={t("stTabSizeHint")}>
            <Input
              type="number"
              className="w-28"
              min={2}
              max={8}
              value={draft.editor.tab_size}
              onChange={(e) => setEditor("tab_size", Number(e.target.value))}
            />
          </FormField>
        </div>
        <Switch
          label={t("formatOnSaveLabel")}
          description={t("stFormatOnSaveHint")}
          checked={draft.editor.format_on_save}
          onChange={(v) => setEditor("format_on_save", v)}
        />
        <Switch
          label={t("wordWrapLabel")}
          description={t("stWordWrapHint")}
          checked={draft.editor.word_wrap}
          onChange={(v) => setEditor("word_wrap", v)}
        />
        <Switch
          label={t("autoCloseBracketsLabel")}
          description={t("stAutoCloseHint")}
          checked={draft.editor.auto_close_brackets}
          onChange={(v) => setEditor("auto_close_brackets", v)}
        />
      </SettingsGroup>

      <SettingsGroup title={t("queryExecutionSection")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label={t("defaultLimitLabel")} hint={t("stDefaultLimitHint")}>
            <Input
              type="number"
              className="w-36"
              min={1}
              value={draft.query.default_limit}
              onChange={(e) => setQuery("default_limit", Number(e.target.value))}
            />
          </FormField>
          <FormField label={t("maxRowsInMemoryLabel")} hint={t("stMaxRowsHint")}>
            <Input
              type="number"
              className="w-36"
              min={100}
              value={draft.query.max_rows_in_memory}
              onChange={(e) =>
                setQuery("max_rows_in_memory", Number(e.target.value))
              }
            />
          </FormField>
        </div>
        <Switch
          label={t("dangerWarningNoWhereLabel")}
          description={t("stWhereHint")}
          checked={draft.query.danger_warning_no_where}
          onChange={(v) => setQuery("danger_warning_no_where", v)}
        />
      </SettingsGroup>
    </SettingsPage>
  );
}
