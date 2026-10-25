import { Kbd, Tooltip } from "../../shared/ds";
import type { TranslationKey } from "../../lib/i18n/mapping";

const HINTS: ReadonlyArray<{ keys: string; label: TranslationKey }> = [
  { keys: "↑↓", label: "cmdHelpMove" },
  { keys: "↵", label: "cmdHelpSelect" },
  { keys: "Tab", label: "cmdHelpTab" },
  { keys: "Esc", label: "cmdHelpClose" },
];

type T = (key: TranslationKey) => string;

export function PaletteFooter({ t }: { t: T }) {
  return (
    <div className="flex items-center gap-x-4 gap-y-1 flex-wrap min-w-0 select-none ed-t-caption" style={{ color: "var(--text-secondary)" }}>
      {HINTS.map((h) => (
        <span key={h.keys} className="flex items-center gap-1.5 whitespace-nowrap">
          <Kbd>{h.keys}</Kbd>
          {t(h.label)}
        </span>
      ))}
    </div>
  );
}

/** `/x term` prefixes, discoverable without taking vertical space from the results. */
export function PalettePrefixHelp({ t }: { t: T }) {
  return (
    <Tooltip label={t("cmdPrefixList")}>
      <span
        className="flex items-center gap-1.5 whitespace-nowrap select-none ed-t-caption"
        style={{ color: "var(--text-secondary)" }}
      >
        <Kbd>/</Kbd>
        {t("cmdHelpPrefixes")}
      </span>
    </Tooltip>
  );
}
