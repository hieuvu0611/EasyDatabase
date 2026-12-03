import { Select, type SelectOption } from "../../shared/ds";
import { useWorkspaceStore, objectViewOf, type ObjectViewKind, type OpenObject } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import type { TranslationKey } from "../../lib/i18n/mapping";

interface ViewOption {
  value: ObjectViewKind;
  label: TranslationKey;
  icon: string;
  iconColor: string;
}

const VIEW_OPTIONS: ViewOption[] = [
  { value: "table", iconColor: "var(--accent-text)", icon: "table", label: "viewModeTable" },
  { value: "tree", iconColor: "var(--success)", icon: "git-fork", label: "viewModeTree" },
  { value: "text", iconColor: "var(--syntax-string)", icon: "terminal", label: "viewModeText" },
  { value: "structure", iconColor: "var(--syntax-keyword)", icon: "columns", label: "tabStructure" },
  { value: "indexes", iconColor: "var(--warning)", icon: "key", label: "tabIndexes" },
  { value: "ddl", iconColor: "var(--syntax-number)", icon: "file-code", label: "tabDdl" },
];

/** Single switch between the six views of an open table (more than five choices, so a Select rather than a SegmentedControl). */
export function ObjectViewSwitcher({ object }: { object: OpenObject }) {
  const { t } = useTranslation();
  const current = useWorkspaceStore((s) => objectViewOf(s.objectViews, object));
  const setObjectView = useWorkspaceStore((s) => s.setObjectView);
  // DDL has no MongoDB equivalent.
  const views = object.engine === "mongodb" ? VIEW_OPTIONS.filter((v) => v.value !== "ddl") : VIEW_OPTIONS;
  const options: SelectOption[] = views.map((v) => ({ value: v.value, label: t(v.label), icon: v.icon, iconColor: v.iconColor }));

  return (
    <Select
      size="md"
      aria-label={t("viewModeLabel")}
      options={options}
      value={current}
      searchable={false}
      onChange={(e) => setObjectView(object.id, e.target.value as ObjectViewKind)}
    />
  );
}
