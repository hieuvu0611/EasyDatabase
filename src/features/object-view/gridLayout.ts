export const DEFAULT_COL_WIDTH = 180;
export const MIN_COL_WIDTH = 60;
export const MAX_COL_WIDTH = 1200;
/** Width of the sticky checkbox column. */
export const CHECKBOX_COL_WIDTH = 36;

/**
 * Fixed height of a view-mode cell's content: the tallest of the 18px minimum, a
 * 15px icon button with `p-0.5`, and one `--table-font-size` line. Kept in sync with
 * `rowHeightPx` so the row virtualizer's estimate is exact at every font size.
 */
export const CELL_CONTENT_HEIGHT_CLASS = "h-[max(18px,calc(15px+0.25rem),var(--table-font-size,1rem))]";

/** Row height in px for a root font size and table font size: cell content + `py-0.5` (0.25rem) + 1px bottom border. */
export function rowHeightPx(rootFontPx: number, tableFontPx: number = rootFontPx): number {
  const rem = rootFontPx;
  const content = Math.max(18, 15 + 0.25 * rem, tableFontPx);
  return content + 0.25 * rem + 1;
}
