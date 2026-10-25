import { Button, EmptyState } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface GridEmptyStateProps {
  isMongo: boolean;
  onAddRow: () => void;
}

/**
 * Shown below the grid header when a table has no rows. `sticky left-0 w-full` pins it to the
 * visible viewport, so it stays centred even when the table is wider than the screen.
 */
export function GridEmptyState({ isMongo, onAddRow }: GridEmptyStateProps) {
  const { t } = useTranslation();
  return (
    <div className="sticky left-0 w-full flex-1 min-h-[220px] flex items-center justify-center">
      <EmptyState
        icon="table"
        title={isMongo ? t("gridNoDocuments") : t("gridNoRows")}
        description={t("gridEmptyHint")}
        actions={
          <Button variant="primary" icon="plus" onClick={onAddRow}>
            {isMongo ? t("gridAddDocument") : t("gridAddRow")}
          </Button>
        }
      />
    </div>
  );
}
