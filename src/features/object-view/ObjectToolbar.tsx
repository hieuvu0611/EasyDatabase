import type { ReactNode } from "react";
import { Toolbar } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface ObjectToolbarProps {
  /** Left: the view switcher (ObjectViewSwitcher). */
  viewSwitcher: ReactNode;
  /** Middle: actions that belong to the current view (filter, add row, ...). */
  children?: ReactNode;
  /** Right, fixed across views: refresh and the overflow menu. */
  trailing?: ReactNode;
}

/** One toolbar for all six table views so the layout does not jump when the view changes. */
export function ObjectToolbar({ viewSwitcher, children, trailing }: ObjectToolbarProps) {
  const { t } = useTranslation();
  return (
    <Toolbar label={t("objectToolbarLabel")} className="ed-subtoolbar" style={{ flexShrink: 0 }}>
      <Toolbar.Group>{viewSwitcher}</Toolbar.Group>
      <div className="ed-toolbar-actions">{children}</div>
      <Toolbar.Group>{trailing}</Toolbar.Group>
    </Toolbar>
  );
}
