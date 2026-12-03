import type { ReactNode } from "react";
import { Icon, IconButton, type MenuEntry } from "../../shared/ds";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import { ObjectToolbar } from "./ObjectToolbar";
import { ObjectViewSwitcher } from "./ObjectViewSwitcher";
import { ObjectMenu } from "./ObjectMenu";

interface Props {
  object: OpenObject;
  /** View-specific actions (filter, add row, copy ...). */
  children?: ReactNode;
  /** Overrides the default refresh (bump data version). */
  onRefresh?: () => void;
  isRefreshing?: boolean;
  /** Extra entries for the ⋮ menu. */
  menuItems?: MenuEntry[];
}

/** The identical toolbar of all six table views: switcher | view actions | Refresh + ⋮. */
export function ObjectViewToolbar({ object, children, onRefresh, isRefreshing, menuItems }: Props) {
  const { t } = useTranslation();
  const bumpDataVersion = useWorkspaceStore((s) => s.bumpDataVersion);
  return (
    <ObjectToolbar
      viewSwitcher={<ObjectViewSwitcher object={object} />}
      trailing={
        <>
          <IconButton
            icon={<Icon name="refresh" size={16} className={isRefreshing ? "animate-spin" : undefined} />}
            label={t("refreshAction")}
            onClick={onRefresh ?? (() => bumpDataVersion(object.id))}
          />
          <ObjectMenu object={object} extraItems={menuItems} />
        </>
      }
    >
      {children}
    </ObjectToolbar>
  );
}
