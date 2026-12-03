import { memo, useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from "react";
import { usePaletteStore } from "./useCommandPalette";
import { usePaletteItems } from "./usePaletteItems";
import { createPaletteRanker, parseQuery } from "./paletteSearch";
import { runPaletteAction } from "./paletteActions";
import { PaletteResults } from "./PaletteResults";
import { PaletteFooter, PalettePrefixHelp } from "./PaletteFooter";
import { SEARCH_CATEGORIES, type SearchCategory, type PaletteItem } from "./paletteTypes";
import { Alert, CountBadge, EmptyState, Modal, SearchField, SegmentedControl, Spinner, useToast } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { TranslationKey } from "../../lib/i18n/mapping";

const CHIP_KEY: Record<SearchCategory, TranslationKey> = {
  all: "cmdCatAll", commands: "cmdCatCommands", connections: "cmdCatConnections", tabs: "cmdCatTabs",
  tables: "cmdCatTables", columns: "cmdCatColumns", snippets: "cmdCatSnippets", history: "cmdCatHistory",
};
const IME_KEYCODE = 229;
/** Fixed height so the sheet never jumps while results change; capped for short windows (800×600). */
const PALETTE_HEIGHT = "min(560px, 76vh)";
const PAGE_STEP = 8;
const PALETTE_LIST_ID = "ed-command-palette-results";
/** Categories that only have items once a database is connected. */
const DB_CATEGORIES: ReadonlySet<SearchCategory> = new Set(["tables", "columns"]);
const rankPaletteItems = createPaletteRanker<PaletteItem>();

/** Keeps `row` visible inside `list` without scrolling any ancestor (scrollIntoView would also scroll the modal body). */
function revealRow(list: HTMLElement, row: HTMLElement) {
  const target = row.dataset.groupStart && row.parentElement ? row.parentElement : row;
  const l = list.getBoundingClientRect();
  const top = target.getBoundingClientRect().top;
  const bottom = row.getBoundingClientRect().bottom;
  if (top < l.top) list.scrollTop -= l.top - top;
  else if (bottom > l.bottom) list.scrollTop += bottom - l.bottom;
}

interface CommandPaletteProps {
  onNewConnection: () => void;
  onOpenSettings: () => void;
  onRequestExit?: () => void;
}

export const CommandPalette = memo(function CommandPalette(props: CommandPaletteProps) {
  const open = usePaletteStore((s) => s.open);
  return open ? <CommandPaletteDialog {...props} /> : null;
});

function CommandPaletteDialog({ onNewConnection, onOpenSettings, onRequestExit }: CommandPaletteProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const setOpen = usePaletteStore((s) => s.setOpen);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const { items, catalog } = usePaletteItems(onNewConnection, onOpenSettings, onRequestExit);

  const [raw, setRaw] = useState("");
  const [category, setCategory] = useState<SearchCategory>("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const deferredRaw = useDeferredValue(raw);
  const parsed = useMemo(() => parseQuery(deferredRaw), [deferredRaw]);
  const ranked = useMemo(() => rankPaletteItems(items, parsed, category), [items, parsed, category]);
  const flat = useMemo(() => ranked.groups.flatMap((g) => g.items), [ranked]);
  const activeCategory = parsed.category ?? category;
  const safeIndex = Math.min(selectedIndex, Math.max(flat.length - 1, 0));

  // Categories that exist in the catalog at all: stable while typing, so the filter bar does not jump.
  const presentCategories = useMemo(() => new Set<SearchCategory>(items.map((i) => i.category)), [items]);
  const visibleCategories = SEARCH_CATEGORIES.filter((cat) => cat === "all" || cat === activeCategory || presentCategories.has(cat));

  const loading = catalog.some((c) => c.snapshot?.status === "loading");
  const failed = catalog.filter((c) => c.snapshot?.status === "error");

  useEffect(() => { setSelectedIndex(0); }, [raw, category]);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (safeIndex === 0) { list.scrollTop = 0; return; }
    const row = list.querySelector<HTMLElement>(`[data-index="${safeIndex}"]`);
    if (row) revealRow(list, row);
  }, [safeIndex, flat]);

  const select = (item: PaletteItem | undefined) => {
    if (!item) return;
    close();
    void runPaletteAction(item.action, (message) => toast(message, "error"));
  };

  const pickCategory = (next: SearchCategory) => {
    if (parsed.category) setRaw(parsed.term);
    setCategory(next);
  };

  const move = (delta: number) => setSelectedIndex(Math.max(0, Math.min(safeIndex + delta, flat.length - 1)));

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === IME_KEYCODE) return;
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "PageDown") { e.preventDefault(); move(PAGE_STEP); }
    else if (e.key === "PageUp") { e.preventDefault(); move(-PAGE_STEP); }
    else if (e.key === "Enter") { e.preventDefault(); select(flat[safeIndex]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Tab") {
      e.preventDefault();
      const i = Math.max(visibleCategories.indexOf(activeCategory), 0);
      const n = visibleCategories.length;
      pickCategory(visibleCategories[(i + (e.shiftKey ? -1 : 1) + n) % n]);
    }
  };

  return (
    <Modal
      open
      size="lg"
      style={{ width: 640 }}
      icon="search"
      iconSize="sm"
      title={t("cmdDialogLabel")}
      onClose={close}
      height={PALETTE_HEIGHT}
      minWidth={420}
      minHeight={360}
      footerStart={<PaletteFooter t={t} />}
      footer={<PalettePrefixHelp t={t} />}
    >
      {/* pt-1 keeps the search field's 2px focus ring inside the body's scroll box (it was clipped at the top). */}
      <div onKeyDown={onKeyDown} className="flex flex-col gap-3 flex-1 min-h-0 pt-1">
        <SearchField
          data-autofocus
          size="md"
          className="shrink-0"
          value={raw}
          onValueChange={setRaw}
          loading={loading}
          placeholder={t("cmdSearchPlaceholder")}
          aria-label={t("cmdDialogLabel")}
          aria-controls={PALETTE_LIST_ID}
        />

        <div className="overflow-x-auto shrink-0 py-1 px-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)]">
          <SegmentedControl
            size="sm"
            label={t("cmdCategoryFilterLabel")}
            value={activeCategory}
            onChange={(v) => pickCategory(v as SearchCategory)}
            options={visibleCategories.map((cat) => ({
              value: cat,
              label: <span className="inline-flex items-center gap-1.5"><span>{t(CHIP_KEY[cat])}</span><CountBadge count={ranked.counts[cat]} /></span>,
            }))}
          />
        </div>

        {failed.length > 0 ? (
          <div className="shrink-0">
            <Alert
              tone="warning"
              compact
              details={failed.map(({ conn, snapshot }) => `${conn.name}: ${snapshot?.error ?? ""}`).join("\n")}
            >
              {t("cmdCatalogFailed")} {failed.map(({ conn }) => conn.name).join(", ")}
            </Alert>
          </div>
        ) : null}

        <div ref={listRef} id={PALETTE_LIST_ID} className="flex-1 overflow-y-auto min-h-0 -mx-1 px-1">
          {flat.length === 0 ? (
            loading ? (
              <EmptyState size="inline" icon={<Spinner size={20} />} title={t("cmdCatalogLoading")} />
            ) : (
              <EmptyState
                icon="search"
                title={t("cmdNoResultsTitle")}
                description={t(catalog.length === 0 && DB_CATEGORIES.has(activeCategory) ? "cmdNoActiveConnection" : "cmdNoResultsDesc")}
              />
            )
          ) : (
            <PaletteResults
              groups={ranked.groups}
              selectedIndex={safeIndex}
              showHeaders={activeCategory === "all"}
              t={t}
              onHover={setSelectedIndex}
              onSelect={select}
              onShowCategory={pickCategory}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
