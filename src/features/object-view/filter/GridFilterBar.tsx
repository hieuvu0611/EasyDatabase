import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { Alert, Badge, Button, IconButton, Input } from "../../../shared/ds";
import type { ColumnInfo } from "../../../shared/types";
import { useTranslation } from "../../../hooks/useTranslation";
import { useToast } from "../../../shared/ds";
import { currentEgressPolicy, isTableAllowed } from "../../../lib/egressPolicy";
import {
  normalizeQuotes,
  extractFilterAndSort,
  getFilterSuggestions,
  getOrderBySuggestions,
  type SuggestionItem,
} from "./filterUtils";
import {
  getFilterHistory,
  saveFilterToHistory,
  removeFilterFromHistory,
  clearFilterHistoryStorage,
} from "./filterHistoryStore";
import { generateSqlFilterFromAi, fixFilterErrorWithAi } from "./aiFilterHelper";

export interface MongoFilterOptions {
  project: string;
  onProjectChange: (project: string) => void;
  skip: number;
  onSkipChange: (skip: number) => void;
  limit: number;
  onLimitChange: (limit: number) => void;
}

interface GridFilterBarProps {
  connId: string;
  table: string;
  engine: string;
  columns: ColumnInfo[];
  appliedFilter: string;
  orderBy?: string;
  isPaused: boolean;
  filterError?: string | null;
  mongoOptions?: MongoFilterOptions;
  onApplyFilter: (filter: string, orderBy?: string) => void;
  onOrderByChange?: (orderBy: string) => void;
  onTogglePause: () => void;
  onClearFilter: () => void;
}

export function GridFilterBar({
  connId,
  table,
  engine,
  columns,
  appliedFilter,
  orderBy = "",
  isPaused,
  filterError,
  mongoOptions,
  onApplyFilter,
  onOrderByChange,
  onTogglePause,
  onClearFilter,
}: GridFilterBarProps) {
  const { t } = useTranslation();
  const { toast } = useToast();

  const [text, setText] = useState(appliedFilter);
  const [orderByText, setOrderByText] = useState(orderBy);
  const [showOptions, setShowOptions] = useState(false);

  // Autocomplete state
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);
  const [selectedSuggestionIdx, setSelectedSuggestionIdx] = useState(0);

  // Order By Autocomplete state
  const [showOrderSuggestions, setShowOrderSuggestions] = useState(false);
  const [orderSuggestions, setOrderSuggestions] = useState<SuggestionItem[]>([]);
  const [selectedOrderSuggestionIdx, setSelectedOrderSuggestionIdx] = useState(0);
  const orderInputRef = useRef<HTMLInputElement>(null);

  // History state
  const [showHistory, setShowHistory] = useState(false);
  const [historyItems, setHistoryItems] = useState<string[]>([]);

  // Error tooltip state
  const [showErrorTooltip, setShowErrorTooltip] = useState(false);

  // AI Prompt & Fix state
  const [showAiPrompt, setShowAiPrompt] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiFixLoading, setAiFixLoading] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [anchorRect, setAnchorRect] = useState<{ top: number; left: number; width: number } | null>(null);

  const isMongo = engine === "mongodb";

  const hasOpenPopup = Boolean(
    (filterError && showErrorTooltip) ||
      showOptions ||
      showAiPrompt ||
      (showSuggestions && suggestions.length > 0) ||
      showHistory,
  );

  // Track anchor position in viewport coordinates for the portaled popup container.
  useLayoutEffect(() => {
    if (!hasOpenPopup) {
      setAnchorRect(null);
      return;
    }
    const updateAnchor = (e?: Event) => {
      if (e?.type === "scroll" && e.target instanceof Node && popoverRef.current?.contains(e.target)) {
        return;
      }
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const bodyWidth = document.body.getBoundingClientRect().width;
      if (bodyWidth === 0) {
        setAnchorRect({ top: 0, left: 8, width: 320 });
        return;
      }
      if (rect.width === 0 && rect.height === 0) {
        setAnchorRect(null);
        return;
      }
      const vw = window.innerWidth;
      const width = Math.min(Math.max(rect.width, 320), Math.max(240, vw - 16));
      const left = Math.max(8, Math.min(rect.left, vw - width - 8));
      const top = rect.bottom + 4;
      setAnchorRect({ top, left, width });
    };
    updateAnchor();
    window.addEventListener("resize", updateAnchor);
    window.addEventListener("scroll", updateAnchor, true);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => updateAnchor()) : null;
    if (ro && containerRef.current) ro.observe(containerRef.current);
    return () => {
      window.removeEventListener("resize", updateAnchor);
      window.removeEventListener("scroll", updateAnchor, true);
      ro?.disconnect();
    };
  }, [hasOpenPopup]);

  // Sync internal text state when appliedFilter or orderBy changes externally
  useEffect(() => {
    setText(appliedFilter);
  }, [appliedFilter]);

  useEffect(() => {
    setOrderByText(orderBy);
  }, [orderBy]);

  // Load history from localStorage when connId/table changes
  useEffect(() => {
    if (connId && table) {
      setHistoryItems(getFilterHistory(connId, table));
    }
  }, [connId, table]);

  // Close popups on click outside or Escape
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const inContainer = containerRef.current?.contains(target) ?? false;
      const inPopover = popoverRef.current?.contains(target) ?? false;
      if (!inContainer && !inPopover) {
        setShowHistory(false);
        setShowSuggestions(false);
        setShowOrderSuggestions(false);
        setShowErrorTooltip(false);
        setShowOptions(false);
        setShowAiPrompt(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (showOptions || showAiPrompt || showHistory || showSuggestions || showOrderSuggestions)) {
        e.preventDefault();
        e.stopPropagation();
        setShowOptions(false);
        setShowAiPrompt(false);
        setShowHistory(false);
        setShowSuggestions(false);
        setShowOrderSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [showOptions, showAiPrompt, showHistory, showSuggestions, showOrderSuggestions]);

  const updateSuggestions = useCallback(
    (currentVal: string, cursorOffset: number) => {
      if (isMongo) {
        setSuggestions([]);
        return;
      }
      const items = getFilterSuggestions(currentVal, cursorOffset, columns, engine);
      setSuggestions(items);
      setSelectedSuggestionIdx(0);
      setShowSuggestions(items.length > 0 && currentVal.length > 0);
    },
    [columns, engine, isMongo]
  );

  const updateOrderSuggestions = useCallback(
    (currentVal: string, cursorOffset: number) => {
      if (isMongo) {
        setOrderSuggestions([]);
        return;
      }
      const items = getOrderBySuggestions(currentVal, cursorOffset, columns, engine);
      setOrderSuggestions(items);
      setSelectedOrderSuggestionIdx(0);
      setShowOrderSuggestions(items.length > 0);
    },
    [columns, engine, isMongo]
  );

  const handleApplyOrderSuggestion = (suggestion: SuggestionItem) => {
    if (!orderInputRef.current) return;
    const input = orderInputRef.current;
    const cursor = input.selectionStart ?? orderByText.length;
    const prefix = orderByText.slice(0, cursor);
    const suffix = orderByText.slice(cursor);

    const match = prefix.match(/([a-zA-Z0-9_"]+)$/);
    const replaceFrom = match ? prefix.length - match[0].length : cursor;
    const newText = orderByText.slice(0, replaceFrom) + suggestion.insertText + suffix;

    setOrderByText(newText);
    onOrderByChange?.(newText);
    setShowOrderSuggestions(false);

    setTimeout(() => {
      input.focus();
      const newCursor = replaceFrom + suggestion.insertText.length;
      input.setSelectionRange(newCursor, newCursor);
    }, 0);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Normalize curly quotes on typing to prevent macOS smart punctuation issues
    const normalized = normalizeQuotes(e.target.value);
    setText(normalized);
    const cursor = e.target.selectionStart ?? normalized.length;
    updateSuggestions(normalized, cursor);
  };

  const handleApply = (rawToApply?: string, customOrder?: string) => {
    const target = rawToApply !== undefined ? rawToApply : text;
    let finalFilter = target.trim();
    let finalOrder = customOrder !== undefined ? customOrder : orderByText;

    if (!isMongo) {
      // Check if user typed "ORDER BY" inside the filter input
      const extracted = extractFilterAndSort(target);
      finalFilter = extracted.filter;
      if (extracted.orderBy) {
        finalOrder = extracted.orderBy;
        setOrderByText(finalOrder);
        onOrderByChange?.(finalOrder);
      }
    }

    setShowSuggestions(false);
    setShowHistory(false);
    setShowAiPrompt(false);

    if (finalFilter) {
      const nextHistory = saveFilterToHistory(connId, table, finalFilter);
      setHistoryItems(nextHistory);
    }

    onApplyFilter(finalFilter, finalOrder);
  };

  const handleApplySuggestion = (suggestion: SuggestionItem) => {
    if (!inputRef.current) return;
    const input = inputRef.current;
    const cursor = input.selectionStart ?? text.length;
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);

    const match = prefix.match(/([a-zA-Z0-9_"]+)$/);
    const replaceFrom = match ? prefix.length - match[0].length : cursor;
    const newText = text.slice(0, replaceFrom) + suggestion.insertText + suffix;

    setText(newText);
    setShowSuggestions(false);

    setTimeout(() => {
      input.focus();
      const newCursor = replaceFrom + suggestion.insertText.length;
      input.setSelectionRange(newCursor, newCursor);
    }, 0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (showSuggestions && suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedSuggestionIdx((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedSuggestionIdx((prev) => (prev - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const selected = suggestions[selectedSuggestionIdx];
        if (selected) {
          handleApplySuggestion(selected);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setShowSuggestions(false);
        return;
      }
    }

    if (e.key === "Enter") {
      e.preventDefault();
      handleApply();
    }
  };

  const handleRemoveHistoryItem = (e: React.MouseEvent, item: string) => {
    e.stopPropagation();
    const next = removeFilterFromHistory(connId, table, item);
    setHistoryItems(next);
  };

  const handleClearAllHistory = (e: React.MouseEvent) => {
    e.stopPropagation();
    clearFilterHistoryStorage(connId, table);
    setHistoryItems([]);
  };

  // AI Filter Generation
  const handleGenerateAi = async () => {
    if (!aiPrompt.trim()) return;
    if (!isTableAllowed(currentEgressPolicy(), table)) {
      toast(t("sqlAiBlockedByPolicy").replace("{table}", table), "error");
      return;
    }
    setAiLoading(true);
    try {
      const generated = await generateSqlFilterFromAi(aiPrompt, columns, engine);
      if (generated) {
        setText(generated);
        handleApply(generated);
        setAiPrompt("");
        setShowAiPrompt(false);
        toast(t("aiFilterApplied"), "success");
      }
    } catch (e) {
      toast(`${t("aiFilterError")}: ${e}`, "error");
    } finally {
      setAiLoading(false);
    }
  };

  // AI Error Fix
  const handleAiFix = async () => {
    if (!filterError) return;
    if (!isTableAllowed(currentEgressPolicy(), table)) {
      toast(t("sqlAiBlockedByPolicy").replace("{table}", table), "error");
      return;
    }
    setAiFixLoading(true);
    try {
      const fixed = await fixFilterErrorWithAi(text, filterError, columns, engine);
      if (fixed) {
        setText(fixed);
        handleApply(fixed);
        setShowErrorTooltip(false);
        toast(t("aiFilterFixed"), "success");
      }
    } catch (e) {
      toast(`${t("aiFilterFixFailed")}: ${e}`, "error");
    } finally {
      setAiFixLoading(false);
    }
  };

  const renderSuggestions = (
    items: SuggestionItem[],
    selectedIdx: number,
    onPick: (item: SuggestionItem) => void,
    typeLabel: (item: SuggestionItem) => string,
    inline = false,
  ) => (
    <div
      role="listbox"
      className={
        inline
          ? "ed-menu max-h-56 overflow-y-auto mt-1.5"
          : "ed-menu max-h-56 overflow-y-auto"
      }
      style={{ width: "100%", maxWidth: "none" }}
    >
      {items.map((item, idx) => (
        <div
          key={`${item.type}-${item.label}-${idx}`}
          role="option"
          aria-selected={idx === selectedIdx}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(item);
          }}
          className={`ed-menu-item ${idx === selectedIdx ? "is-active" : ""}`}
        >
          <Badge size="xs" mono>
            {typeLabel(item)}
          </Badge>
          <span className="ed-menu-label font-mono">{item.label}</span>
          {item.detail && <span className="text-xs text-muted font-mono shrink-0">{item.detail}</span>}
        </div>
      ))}
    </div>
  );

  const hasExtraOptions = Boolean(
    orderByText ||
      (mongoOptions &&
        (mongoOptions.project.trim() || mongoOptions.skip > 0 || mongoOptions.limit > 0)),
  );

  const trailing = (
    <>
      {isPaused && appliedFilter && <Badge tone="warning">{t("filterPausedBadge")}</Badge>}
      {filterError && (
        <IconButton
          icon="alert"
          variant="destructive"
          label={t("filterSyntaxError")}
          onClick={() => setShowErrorTooltip(!showErrorTooltip)}
        />
      )}
      <IconButton
        icon="sparkles"
        label={t("aiFilterAsk")}
        pressed={showAiPrompt}
        onClick={() => setShowAiPrompt(!showAiPrompt)}
      />
      <IconButton
        icon="history"
        label={t("filterHistoryTitle")}
        pressed={showHistory}
        onClick={() => {
          setShowHistory(!showHistory);
          setShowSuggestions(false);
        }}
      />
      <IconButton
        icon="sort"
        label={t("filterOptionsToggle")}
        pressed={showOptions || hasExtraOptions}
        onClick={() => setShowOptions(!showOptions)}
      />
      {appliedFilter && (
        <IconButton
          icon={isPaused ? "eye-off" : "eye"}
          label={isPaused ? t("filterResume") : t("filterPause")}
          pressed={isPaused}
          onClick={onTogglePause}
        />
      )}
    </>
  );

  const portaledContent =
    hasOpenPopup && anchorRect
      ? createPortal(
          <div
            ref={popoverRef}
            style={{
              position: "fixed",
              top: anchorRect.top,
              left: anchorRect.left,
              width: anchorRect.width,
              zIndex: "var(--z-toast)",
            }}
            className="flex flex-col gap-1.5"
          >
            {filterError && showErrorTooltip && (
              <Alert
                tone="destructive"
                title={t("filterSyntaxError")}
                details={filterError}
                onDismiss={() => setShowErrorTooltip(false)}
                actions={
                  <Button size="sm" icon="sparkles" loading={aiFixLoading} onClick={handleAiFix}>
                    {aiFixLoading ? t("aiFixing") : t("aiFixFilterBtn")}
                  </Button>
                }
              />
            )}

            {showOptions && (
              <div className="ed-popover" style={{ width: "100%", maxWidth: "none" }}>
                <div className="flex flex-wrap items-center gap-2">
                  {mongoOptions && (
                    <>
                      <span className="text-xs font-medium text-muted shrink-0">
                        {t("filterMongoProjectLabel")}
                      </span>
                      <Input
                        size="sm"
                        mono
                        className="flex-1 min-w-[140px]"
                        value={mongoOptions.project}
                        autoComplete="off"
                        onChange={(e) => mongoOptions.onProjectChange(normalizeQuotes(e.target.value))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleApply(undefined, orderByText);
                          }
                        }}
                        placeholder={t("filterMongoProjectPlaceholder")}
                      />
                    </>
                  )}
                  <span className="text-xs font-medium text-muted shrink-0">
                    {isMongo ? t("filterMongoSortLabel") : t("filterOrderByLabel")}
                  </span>
                  <Input
                    ref={orderInputRef}
                    size="sm"
                    mono
                    className="flex-1 min-w-[140px]"
                    value={orderByText}
                    autoComplete="off"
                    onChange={(e) => {
                      const val = normalizeQuotes(e.target.value);
                      setOrderByText(val);
                      onOrderByChange?.(val);
                      const cursor = e.target.selectionStart ?? val.length;
                      updateOrderSuggestions(val, cursor);
                    }}
                    onFocus={() => {
                      const cursor = orderInputRef.current?.selectionStart ?? orderByText.length;
                      updateOrderSuggestions(orderByText, cursor);
                    }}
                    onKeyDown={(e) => {
                      if (showOrderSuggestions && orderSuggestions.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setSelectedOrderSuggestionIdx((prev) => (prev + 1) % orderSuggestions.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setSelectedOrderSuggestionIdx(
                            (prev) => (prev - 1 + orderSuggestions.length) % orderSuggestions.length,
                          );
                          return;
                        }
                        if (e.key === "Enter" || e.key === "Tab") {
                          e.preventDefault();
                          const selected = orderSuggestions[selectedOrderSuggestionIdx];
                          if (selected) {
                            handleApplyOrderSuggestion(selected);
                            return;
                          }
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setShowOrderSuggestions(false);
                          return;
                        }
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleApply(undefined, orderByText);
                      }
                    }}
                    placeholder={
                      isMongo ? t("filterMongoSortPlaceholder") : t("filterOrderByPlaceholder")
                    }
                  />
                  {mongoOptions && (
                    <>
                      <span className="text-xs font-medium text-muted shrink-0">
                        {t("filterMongoSkipLabel")}
                      </span>
                      <Input
                        size="sm"
                        mono
                        type="number"
                        className="w-20"
                        value={mongoOptions.skip > 0 ? String(mongoOptions.skip) : ""}
                        onChange={(e) =>
                          mongoOptions.onSkipChange(Math.max(0, parseInt(e.target.value, 10) || 0))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleApply(undefined, orderByText);
                          }
                        }}
                        placeholder="0"
                      />
                      <span className="text-xs font-medium text-muted shrink-0">
                        {t("filterMongoLimitLabel")}
                      </span>
                      <Input
                        size="sm"
                        mono
                        type="number"
                        className="w-20"
                        value={mongoOptions.limit > 0 ? String(mongoOptions.limit) : ""}
                        onChange={(e) =>
                          mongoOptions.onLimitChange(Math.max(0, parseInt(e.target.value, 10) || 0))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleApply(undefined, orderByText);
                          }
                        }}
                        placeholder={t("filterMongoLimitPlaceholder")}
                      />
                    </>
                  )}
                  {hasExtraOptions && (
                    <Button
                      size="sm"
                      variant="borderless"
                      onClick={() => {
                        setOrderByText("");
                        onOrderByChange?.("");
                        if (mongoOptions) {
                          mongoOptions.onProjectChange("");
                          mongoOptions.onSkipChange(0);
                          mongoOptions.onLimitChange(0);
                        }
                        handleApply(undefined, "");
                      }}
                    >
                      {t("filterClear")}
                    </Button>
                  )}
                </div>
                {showOrderSuggestions &&
                  orderSuggestions.length > 0 &&
                  renderSuggestions(
                    orderSuggestions,
                    selectedOrderSuggestionIdx,
                    handleApplyOrderSuggestion,
                    (item) => (item.type === "column" ? t("filterColumnsSuggested") : t("filterOrderSuggested")),
                    true,
                  )}
              </div>
            )}

            {showAiPrompt && (
              <div className="ed-popover flex items-center gap-2" style={{ width: "100%", maxWidth: "none" }}>
                <Input
                  size="sm"
                  className="flex-1"
                  leadingIcon="sparkles"
                  value={aiPrompt}
                  autoComplete="off"
                  onChange={(e) => setAiPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleGenerateAi();
                  }}
                  placeholder={t("aiFilterPromptPlaceholder")}
                />
                <Button
                  size="sm"
                  loading={aiLoading}
                  disabled={!aiPrompt.trim()}
                  disabledReason={t("aiFilterPromptRequired")}
                  onClick={handleGenerateAi}
                >
                  {t("aiGenerateBtn")}
                </Button>
              </div>
            )}

            {showSuggestions &&
              suggestions.length > 0 &&
              renderSuggestions(suggestions, selectedSuggestionIdx, handleApplySuggestion, (item) =>
                item.type === "column" ? t("filterColumnsSuggested") : t("filterOperatorsSuggested"),
              )}

            {showHistory && (
              <div
                className="ed-menu max-h-56 overflow-y-auto"
                style={{ width: "100%", maxWidth: "none" }}
              >
                <div className="ed-menu-heading flex items-center justify-between">
                  <span className="text-xs font-semibold text-muted">{t("filterHistoryTitle")}</span>
                  {historyItems.length > 0 && (
                    <Button size="sm" variant="borderless" onMouseDown={handleClearAllHistory}>
                      {t("filterClearHistory")}
                    </Button>
                  )}
                </div>
                {historyItems.length === 0 ? (
                  <div className="px-3 py-3 text-center text-xs text-muted">{t("filterNoHistory")}</div>
                ) : (
                  historyItems.map((item) => (
                    <div
                      key={item}
                      role="option"
                      aria-selected={false}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setText(item);
                        setShowHistory(false);
                        handleApply(item);
                      }}
                      className="ed-menu-item"
                    >
                      <span className="ed-menu-label font-mono">{item}</span>
                      <IconButton
                        icon="x"
                        size="sm"
                        label={t("filterRemoveHistoryItem")}
                        onMouseDown={(e) => handleRemoveHistoryItem(e, item)}
                      />
                    </div>
                  ))
                )}
              </div>
            )}
          </div>,
          document.body,
        )
      : null;

  return (
    <div ref={containerRef} className="ed-grid-filter-wrap relative flex items-center flex-1 min-w-[160px] max-w-2xl mx-1">
      <Input
        ref={inputRef}
        size="md"
        mono
        className="w-full min-w-0"
        leadingIcon="filter"
        value={text}
        invalid={Boolean(filterError)}
        autoComplete="off"
        onChange={handleInputChange}
        onFocus={() => {
          if (text.trim() && !isMongo) {
            const cursor = inputRef.current?.selectionStart ?? text.length;
            updateSuggestions(text, cursor);
          }
        }}
        onKeyDown={handleKeyDown}
        placeholder={isMongo ? t("filterPlaceholderMongo") : t("filterPlaceholder")}
        onClear={() => {
          setText("");
          onClearFilter();
        }}
        trailing={trailing}
      />
      {portaledContent}
    </div>
  );
}
