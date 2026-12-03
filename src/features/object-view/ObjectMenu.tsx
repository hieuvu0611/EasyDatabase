import { useEffect, useState } from "react";
import { MenuButton, type MenuEntry } from "../../shared/ds";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import { ENGINE_META } from "../connection/engineMeta";
import { ExportModal } from "../export/ExportModal";
import { ImportModal } from "./ImportModal";
import { MockDataModal } from "./MockDataModal";

type OpenModal = "export" | "import" | "mock" | null;

interface Props {
  object: OpenObject;
  /** View-specific entries (e.g. Manage columns, Auto reload), shown after the table actions. */
  extraItems?: MenuEntry[];
}

/** The single ⋮ menu of an open table: Export / Import / Mock plus view-specific entries. */
export function ObjectMenu({ object, extraItems }: Props) {
  const { t } = useTranslation();
  const bumpDataVersion = useWorkspaceStore((s) => s.bumpDataVersion);
  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  const [modal, setModal] = useState<OpenModal>(null);
  const close = () => setModal(null);
  const reload = () => bumpDataVersion(object.id);

  useEffect(() => {
    if (activeObjectId !== object.id) setModal(null);
  }, [activeObjectId, object.id]);

  const items: MenuEntry[] = [
    { label: t("exportTableAction"), icon: "download", onSelect: () => setModal("export") },
    { label: t("importDataAction"), icon: "upload", onSelect: () => setModal("import") },
    ...(ENGINE_META[object.engine].supportsMockData
      ? [{ label: t("generateMockDataAction"), icon: "sparkles" as const, onSelect: () => setModal("mock") }]
      : []),
    ...(extraItems && extraItems.length > 0 ? [{ separator: true as const }, ...extraItems] : []),
  ];

  return (
    <>
      <MenuButton items={items} icon="more-h" label={t("dataActionsLabel")} />
      {modal === "export" && (
        <ExportModal
          connId={object.connId}
          namespace={object.database}
          tables={[object.table]}
          initialSelection={[object.table]}
          supportsSql={ENGINE_META[object.engine].supportsSqlExport}
          onClose={close}
        />
      )}
      {modal === "import" && (
        <ImportModal
          connId={object.connId}
          table={object.table}
          database={object.database}
          engine={object.engine}
          onClose={close}
          onSuccess={reload}
        />
      )}
      {modal === "mock" && (
        <MockDataModal
          connId={object.connId}
          table={object.table}
          database={object.database}
          onClose={close}
          onSuccess={reload}
        />
      )}
    </>
  );
}
