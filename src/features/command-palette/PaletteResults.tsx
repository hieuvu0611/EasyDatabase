import { useRef } from "react";
import { Button, Kbd, ListRow, SectionLabel } from "../../shared/ds";
import type { TranslationKey } from "../../lib/i18n/mapping";
import type { RankedGroup } from "./paletteSearch";
import type { PaletteCategory, PaletteItem } from "./paletteTypes";

export const HEADER_KEY: Record<PaletteCategory, TranslationKey> = {
  commands: "cmdHeaderCommands", connections: "cmdHeaderConnections", tabs: "cmdHeaderTabs",
  tables: "cmdHeaderTables", columns: "cmdHeaderColumns", snippets: "cmdHeaderSnippets", history: "cmdHeaderHistory",
};

const ICON_SIZE = 16;

const CATEGORY_ICON_COLOR: Record<PaletteCategory, string> = {
  commands: "var(--icon-teal)",
  connections: "var(--icon-blue)",
  tabs: "var(--icon-blue)",
  tables: "var(--icon-blue)",
  columns: "var(--icon-purple)",
  snippets: "var(--icon-amber)",
  history: "var(--icon-teal)",
};

interface Props {
  groups: RankedGroup<PaletteItem>[];
  selectedIndex: number;
  showHeaders: boolean;
  t: (key: TranslationKey) => string;
  onHover: (index: number) => void;
  onSelect: (item: PaletteItem) => void;
  onShowCategory: (category: PaletteCategory) => void;
}

export function PaletteResults({ groups, selectedIndex, showHeaders, t, onHover, onSelect, onShowCategory }: Props) {
  const offsets = groups.reduce<number[]>((acc, _g, i) => [...acc, i === 0 ? 0 : acc[i - 1] + groups[i - 1].items.length], []);
  // The browser fires mousemove when the list scrolls under a resting pointer; only a real pointer move may steal the keyboard selection.
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const pointerMoved = (e: React.MouseEvent) => {
    const prev = lastPointer.current;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    return prev !== null && (prev.x !== e.clientX || prev.y !== e.clientY);
  };

  return (
    <div role="listbox">
      {groups.map((group, gi) => (
        <div key={group.category} className={showHeaders && gi > 0 ? "pt-2" : undefined}>
          {showHeaders && (
            <SectionLabel
              actions={group.total > group.items.length ? (
                <Button size="sm" variant="borderless" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => onShowCategory(group.category)}>
                  +{group.total - group.items.length} {t("cmdMoreResults")}
                </Button>
              ) : undefined}
            >
              {t(HEADER_KEY[group.category])}
            </SectionLabel>
          )}
          {group.items.map((item, ii) => {
            const index = offsets[gi] + ii;
            const selected = index === selectedIndex;
            const Icon = item.icon;
            return (
              <div
                key={item.id}
                data-index={index}
                data-group-start={showHeaders && ii === 0 ? "true" : undefined}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={(e) => { if (pointerMoved(e) && !selected) onHover(index); }}
              >
                <ListRow
                  density="comfortable"
                  selected={selected}
                  leading={<Icon size={ICON_SIZE} style={{ color: item.iconColor ?? CATEGORY_ICON_COLOR[item.category] }} />}
                  label={item.label}
                  description={item.description}
                  meta={selected ? <Kbd>↵</Kbd> : undefined}
                  onClick={() => onSelect(item)}
                />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
