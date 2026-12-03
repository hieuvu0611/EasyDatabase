import { useEffect, useState } from "react";
import { IconButton, SearchField } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

const FILTER_MAX_WIDTH = 420;

/** SQL WHERE filter box of the Tree view; Enter or the filter icon applies it. */
export function DocumentFilterField({ initialFilter, onApply }: { initialFilter: string; onApply: (filter: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(initialFilter);
  useEffect(() => setText(initialFilter), [initialFilter]);

  return (
    <div className="flex items-center gap-1 flex-1 min-w-0" style={{ maxWidth: FILTER_MAX_WIDTH }}>
      <SearchField
        className="flex-1 min-w-0"
        value={text}
        onValueChange={(v) => {
          setText(v);
          if (v === "") onApply("");
        }}
        onKeyDown={(e) => e.key === "Enter" && onApply(text)}
        placeholder={t("docFilterPlaceholder")}
        aria-label={t("docFilterLabel")}
        autoComplete="off"
        spellCheck={false}
      />
      <IconButton icon="filter" label={t("docFilterLabel")} onClick={() => onApply(text)} />
    </div>
  );
}
