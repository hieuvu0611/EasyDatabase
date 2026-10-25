import { Select } from "../shared/ds";
import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { Plus, X, Check, Filter, ChevronDown, Sparkles, Loader2 } from "lucide-react";
import { generateRawFiltersFromAi } from "../features/object-view/filter/aiFilterHelper";
import type { FilterCondition } from "../stores/viewStore";
import CodeMirror from "@uiw/react-codemirror";
import { oneDark } from "@codemirror/theme-one-dark";
import { StreamLanguage } from "@codemirror/language";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { linter, type Diagnostic } from "@codemirror/lint";
import { EditorView, keymap } from "@codemirror/view";
import { Prec } from "@codemirror/state";
import { useThemeStore } from "../stores/themeStore";
import { parseMongoQuery, ejsonToMongoShell } from "../lib/mongoQueryParser";
import { currentEgressPolicy, isTableAllowed } from "../lib/egressPolicy";
import { useTranslation } from "../hooks/useTranslation";

interface ColumnMeta { name: string; data_type?: string; }

interface Props {
  columns: string[];
  columnMeta?: ColumnMeta[];
  /** Table/collection being filtered; used to honour the AI privacy settings. */
  tableName?: string;
  filters: FilterCondition[];
  onChange: (filters: FilterCondition[]) => void;
  onApply: () => void;
  // MongoDB mode
  isMongo?: boolean;
  mongoFilter?: string;
  onMongoFilterChange?: (f: string) => void;
  mongoProject?: string;
  onMongoProjectChange?: (p: string) => void;
  mongoSort?: string;
  onMongoSortChange?: (s: string) => void;
  mongoSkip?: number;
  onMongoSkipChange?: (s: number) => void;
  mongoLimit?: number;
  onMongoLimitChange?: (l: number) => void;
  hasActiveFilter?: boolean;
  prefix?: React.ReactNode;
  onClear?: () => void;
}

const SYNTAX_EXAMPLES = [
  '{ "status": "active" }',
  '{ "age": { "$gt": 18 } }',
  '{ "name": /pattern/i }',
];

const MONGO_OPERATORS = [
  { name: "$eq", desc: "Matches values that are equal" },
  { name: "$ne", desc: "Matches values that are not equal" },
  { name: "$gt", desc: "Matches values greater than specified" },
  { name: "$gte", desc: "Matches values greater/equal than specified" },
  { name: "$lt", desc: "Matches values less than specified" },
  { name: "$lte", desc: "Matches values less/equal than specified" },
  { name: "$in", desc: "Matches any values in array" },
  { name: "$nin", desc: "Matches none of values in array" },
  { name: "$exists", desc: "Matches documents with the field" },
  { name: "$regex", desc: "Matches values matching regex pattern" },
  { name: "$elemMatch", desc: "Matches documents where array elements match query" },
  { name: "$and", desc: "Logical AND" },
  { name: "$or", desc: "Logical OR" },
];

const OPERATORS = ["=", "!=", ">", ">=", "<", "<=", "LIKE", "ILIKE", "IS NULL", "IS NOT NULL"];
const NO_VALUE_OPS = new Set(["IS NULL", "IS NOT NULL"]);

function newFilter(column: string): FilterCondition {
  return { id: crypto.randomUUID(), column, operator: "=", value: "" };
}

interface AiFilterResult { column: string; operator: string; value: string; }

function isValidMongoQuery(s: string): boolean {
  if (!s.trim()) return true;
  try { parseMongoQuery(s); return true; } catch { return false; }
}

// MQL (MongoDB Query Language) syntax highlighting for FilterBar
const mqlLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;

    if (stream.match(/^["'][^"']*["']/)) return "string";
    if (stream.match(/^""/)) return "string";

    if (stream.match(/^-?\d+\.?\d*/)) return "number";

    if (stream.match(/^true\b/)) return "keyword";
    if (stream.match(/^false\b/)) return "keyword";
    if (stream.match(/^null\b/)) return "keyword";

    if (stream.match(/^[{}[\]():,]/)) return "bracket";
    if (stream.match(/^[<>]=?|==|!=|\+|\-|\*|\/|\$]/)) return "operator";

    if (stream.match(/^\$\w+/)) return "keyword";

    if (stream.match(/^(ObjectId|ISODate|UUID|BinData|HexData|MD5|NumberInt|NumberLong|NumberDecimal|Double|Decimal128|Timestamp|RegExp|MinKey|MaxKey|DBRef)\b/)) {
      return "builtin";
    }

    if (stream.match(/^[a-zA-Z_]\w*/)) {
      return "variable";
    }

    stream.next();
    return null;
  },
});

const mongoLinter = (view: EditorView): Diagnostic[] => {
  const diagnostics: Diagnostic[] = [];
  const text = view.state.doc.toString().trim();
  if (!text) return diagnostics;

  const stack: { char: string; index: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "{" || char === "[" || char === "(") {
      stack.push({ char, index: i });
    } else if (char === "}" || char === "]" || char === ")") {
      const last = stack.pop();
      if (!last) {
        diagnostics.push({
          from: i,
          to: i + 1,
          severity: "error",
          message: `Unmatched closing character '${char}'`,
        });
      } else {
        const matches = (last.char === "{" && char === "}") ||
                        (last.char === "[" && char === "]") ||
                        (last.char === "(" && char === ")");
        if (!matches) {
          diagnostics.push({
            from: last.index,
            to: last.index + 1,
            severity: "error",
            message: `Mismatched opening character '${last.char}'`,
          });
          diagnostics.push({
            from: i,
            to: i + 1,
            severity: "error",
            message: `Mismatched closing character '${char}'`,
          });
        }
      }
    }
  }
  while (stack.length > 0) {
    const unclosed = stack.pop()!;
    diagnostics.push({
      from: unclosed.index,
      to: unclosed.index + 1,
      severity: "error",
      message: `Unclosed character '${unclosed.char}'`,
    });
  }

  if (diagnostics.length > 0) {
    return diagnostics;
  }

  const opRegex = /\$\w+/g;
  let match;
  const validOps = new Set([
    "$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin",
    "$and", "$or", "$not", "$nor",
    "$exists", "$type",
    "$expr", "$jsonSchema", "$mod", "$regex", "$options", "$text", "$where",
    "$all", "$elemMatch", "$size",
    "$comment",
    "$geoWithin", "$geoIntersects", "$near", "$nearSphere",
    "$meta", "$slice",
  ]);

  while ((match = opRegex.exec(text)) !== null) {
    if (!validOps.has(match[0])) {
      diagnostics.push({
        from: match.index,
        to: match.index + match[0].length,
        severity: "warning",
        message: `Unknown MongoDB operator '${match[0]}'`,
      });
    }
  }

  const objectIdRegex = /\bObjectId\(([^)]*)\)/g;
  while ((match = objectIdRegex.exec(text)) !== null) {
    const arg = match[1].trim();
    if (!arg) {
      diagnostics.push({
        from: match.index,
        to: match.index + match[0].length,
        severity: "error",
        message: "ObjectId requires a 24-character hexadecimal string argument",
      });
    } else {
      const cleanArg = arg.replace(/^["']|["']$/g, '');
      const hexRegex = /^[0-9a-fA-F]{24}$/;
      if (!hexRegex.test(cleanArg)) {
        const startPos = match.index + match[0].indexOf(match[1]);
        diagnostics.push({
          from: startPos,
          to: startPos + match[1].length,
          severity: "error",
          message: `Invalid ObjectId: must be exactly 24 hex characters. Got '${cleanArg}' (length: ${cleanArg.length})`,
        });
      }
    }
  }

  const isoDateRegex = /\bISODate\(([^)]*)\)/g;
  while ((match = isoDateRegex.exec(text)) !== null) {
    const arg = match[1].trim();
    if (!arg) {
      diagnostics.push({
        from: match.index,
        to: match.index + match[0].length,
        severity: "error",
        message: "ISODate requires a date string argument, e.g. ISODate('2026-01-01')",
      });
    } else {
      const cleanArg = arg.replace(/^["']|["']$/g, '');
      const dateVal = Date.parse(cleanArg);
      if (isNaN(dateVal)) {
        const startPos = match.index + match[0].indexOf(match[1]);
        diagnostics.push({
          from: startPos,
          to: startPos + match[1].length,
          severity: "error",
          message: `Invalid date format for ISODate: '${cleanArg}'`,
        });
      }
    }
  }

  try {
    parseMongoQuery(text);
  } catch (err: any) {
    let errorMsg = err.message || String(err);
    if (errorMsg.startsWith("Failed to parse MongoDB query: ")) {
      errorMsg = errorMsg.replace("Failed to parse MongoDB query: ", "");
    }
    diagnostics.push({
      from: 0,
      to: text.length,
      severity: "error",
      message: `Syntax Error: ${errorMsg}`,
    });
  }

  return diagnostics;
};

const editorTheme = EditorView.theme({
  "&": {
    background: "transparent !important",
    minHeight: "18px",
    height: "18px",
    fontSize: "var(--desc-font-size, 11px) !important",
  },
  "&.cm-focused": {
    outline: "none !important",
  },
  ".cm-scroller": {
    overflow: "hidden !important",
    fontFamily: "var(--font-mono, monospace) !important",
  },
  ".cm-content": {
    padding: "0px !important",
  },
  ".cm-cursor": {
    borderLeftColor: "var(--fg) !important",
  },
  ".cm-line": {
    padding: "0px !important",
    lineHeight: "18px !important",
  },
  ".cm-placeholder": {
    lineHeight: "18px !important",
    color: "var(--muted) !important",
    opacity: "0.6 !important",
  }
});

// ── Filter chip (UI-12) ───────────────────────────────────────────────────────

function FilterChip({ filter, columns, onUpdate, onRemove, onApply }: {
  filter: FilterCondition;
  columns: string[];
  onUpdate: (id: string, patch: Partial<FilterCondition>) => void;
  onRemove: (id: string) => void;
  onApply: () => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  const label = NO_VALUE_OPS.has(filter.operator)
    ? `${filter.column} ${filter.operator}`
    : `${filter.column} ${filter.operator} ${filter.value || "…"}`;

  if (!expanded) {
    return (
      <span className="inline-flex items-center gap-1.5 bg-accent/10 border border-accent/25 text-accent-text text-xs rounded-full pl-2.5 pr-1 py-0.5 max-w-[180px]">
        <span className="truncate">{label}</span>
        <button onClick={() => setExpanded(true)} aria-label={t("filterChipEdit")} className="hover:bg-accent/20 rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55">
          <ChevronDown size={14} />
        </button>
        <button onClick={() => onRemove(filter.id)} aria-label={t("filterChipRemove")} className="hover:bg-accent/20 rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55">
          <X size={14} />
        </button>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 bg-elevated border border-border rounded-xl px-2 py-1 flex-wrap">
      <Select size="sm" aria-label={filter.column} value={filter.column} options={columns}
        onChange={e => onUpdate(filter.id, { column: e.target.value })} />
      <Select size="sm" aria-label={filter.operator} value={filter.operator} options={OPERATORS}
        onChange={e => onUpdate(filter.id, { operator: e.target.value })} />
      {!NO_VALUE_OPS.has(filter.operator) && (
        <input value={filter.value} onChange={e => onUpdate(filter.id, { value: e.target.value })}
          onKeyDown={e => { if (e.key === "Enter") { setExpanded(false); onApply(); } }}
          placeholder={t("filterChipValuePlaceholder")}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="bg-transparent text-xs text-fg font-mono outline-none focus-visible:ring-2 focus-visible:ring-accent/55 border-b border-border focus:border-accent/60 min-w-[60px] max-w-[100px]"
        />
      )}
      <button onClick={() => { setExpanded(false); onApply(); }} aria-label={t("filterChipApply")}
        className="text-ok hover:text-ok/80 px-1 rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55"><Check size={14} /></button>
      <button onClick={() => onRemove(filter.id)} aria-label={t("filterChipRemove")}
        className="text-muted hover:text-danger/80 rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/55"><X size={14} /></button>
    </span>
  );
}

// ── Main FilterBar ────────────────────────────────────────────────────────────

export function FilterBar({
  columns,
  columnMeta,
  tableName,
  filters,
  onChange,
  onApply,
  isMongo,
  mongoFilter = "",
  onMongoFilterChange,
  mongoProject = "",
  onMongoProjectChange,
  mongoSort = "",
  onMongoSortChange,
  mongoSkip = 0,
  onMongoSkipChange,
  mongoLimit = 0,
  onMongoLimitChange,
  hasActiveFilter: _hasActiveFilter,
  prefix,
  onClear
}: Props) {
  const { t } = useTranslation();
  const [showOptions, setShowOptions] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [inputFocused, setInputFocused] = useState(false);

  const cmRef = useRef<any>(null);

  // Build field list for suggestions from columnMeta if available, else columns
  const fieldSuggestions: ColumnMeta[] = columnMeta && columnMeta.length > 0
    ? columnMeta
    : columns.map(c => ({ name: c }));

  const pref = useThemeStore((s) => s.pref);
  const isDark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  const add    = () => { if (!columns.length) return; onChange([...filters, newFilter(columns[0])]); };
  const remove = (id: string) => onChange(filters.filter(f => f.id !== id));
  const update = (id: string, patch: Partial<FilterCondition>) =>
    onChange(filters.map(f => f.id === id ? { ...f, ...patch } : f));
  const clear  = () => {
    setAiPrompt("");
    setAiError(null);
    if (onClear) {
      onClear();
    } else {
      onChange([]);
      onMongoFilterChange?.("");
      onMongoProjectChange?.("");
      onMongoSortChange?.("");
      onMongoSkipChange?.(0);
      onMongoLimitChange?.(0);
      setTimeout(() => {
        onApply();
      }, 0);
    }
  };

  const handleAi = async () => {
    if (!aiPrompt.trim()) return;
    if (tableName && !isTableAllowed(currentEgressPolicy(), tableName)) {
      setAiError(t("sqlAiBlockedByPolicy").replace("{table}", tableName));
      return;
    }
    setAiLoading(true); setAiError(null);
    try {
      if (isMongo) {
        const meta = columnMeta ?? columns.map(c => ({ name: c }));
        const raw = await generateRawFiltersFromAi(
          aiPrompt,
          JSON.stringify(meta),
          true,
        );
        try {
          const parsed = JSON.parse(raw);
          const shellSyntax = ejsonToMongoShell(parsed);
          onMongoFilterChange?.(shellSyntax);
          setAiPrompt("");
        } catch (e) {
          setAiError("AI didn't return valid MongoDB EJSON: " + String(e));
        }
      } else {
        const meta = columnMeta ?? columns.map(c => ({ name: c }));
        const raw = await generateRawFiltersFromAi(
          aiPrompt,
          JSON.stringify(meta),
          false,
        );
        const parsed: AiFilterResult[] = JSON.parse(raw);
        if (!Array.isArray(parsed) || !parsed.length) { setAiError("No filters inferred."); return; }
        const valid = parsed.filter(f => columns.includes(f.column));
        if (!valid.length) { setAiError("AI returned unknown columns."); return; }
        onChange([...filters, ...valid.map(f => ({
          id: crypto.randomUUID(),
          column: f.column,
          operator: OPERATORS.includes(f.operator) ? f.operator : "=",
          value: f.value ?? "",
        }))]);
        setAiPrompt("");
      }
    } catch (e) {
      setAiError(String(e));
    } finally {
      setAiLoading(false);
    }
  };

  const mongoJsonValid  = isValidMongoQuery(mongoFilter);
  const projectValid = isValidMongoQuery(mongoProject);
  const sortValid = isValidMongoQuery(mongoSort);
  const canApply = mongoJsonValid && projectValid && sortValid;

  const hasMongoFilter  = (mongoFilter.trim() !== "" && mongoFilter.trim() !== "{}") ||
                         (mongoProject.trim() !== "") ||
                         (mongoSort.trim() !== "") ||
                         (mongoSkip > 0) ||
                         (mongoLimit > 0);

  const hasFilters = isMongo ? hasMongoFilter : filters.length > 0;

  const applyRef = useRef({ canApply, onApply });
  useEffect(() => {
    applyRef.current = { canApply, onApply };
  }, [canApply, onApply]);

  const mongoCompletionSource = useCallback((context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[\$a-zA-Z_]\w*/);
    if (!word && !context.explicit) return null;

    const text = word ? word.text : "";
    const from = word ? word.from : context.pos;

    const options: any[] = [];

    // 1. Suggest operators if starting with $ or explicitly triggered
    if (text.startsWith("$") || context.explicit) {
      const operators = MONGO_OPERATORS.map(op => ({
        label: op.name,
        type: "keyword",
        detail: op.desc
      }));
      options.push(...operators);
      options.push(
        { label: "$nor", type: "keyword", detail: "Logical NOR" },
        { label: "$all", type: "keyword", detail: "Matches arrays containing all elements" },
        { label: "$size", type: "keyword", detail: "Selects documents if array is specified size" }
      );
    }

    // 2. Suggest special MongoDB types (ObjectId, ISODate, etc.)
    const types = [
      { label: "ObjectId", type: "type", detail: "ObjectId constructor" },
      { label: "ISODate", type: "type", detail: "ISO-8601 Date constructor" },
      { label: "UUID", type: "type", detail: "UUID constructor" },
      { label: "BinData", type: "type", detail: "Binary data constructor" },
      { label: "NumberInt", type: "type", detail: "32-bit integer wrapper" },
      { label: "NumberLong", type: "type", detail: "64-bit integer wrapper" },
      { label: "NumberDecimal", type: "type", detail: "Decimal128 wrapper" },
      { label: "Double", type: "type", detail: "Double precision float wrapper" },
      { label: "Decimal128", type: "type", detail: "Decimal128 constructor" },
      { label: "Timestamp", type: "type", detail: "Timestamp constructor" },
      { label: "RegExp", type: "type", detail: "Regular expression constructor" },
      { label: "MinKey", type: "type", detail: "Minimum key value" },
      { label: "MaxKey", type: "type", detail: "Maximum key value" },
    ];
    options.push(...types);

    // 3. Suggest fields from column schema
    const fields = fieldSuggestions.map(f => ({
      label: f.name,
      type: "property",
      detail: f.data_type || "field"
    }));
    options.push(...fields);

    const filtered = options.filter(o => o.label.toLowerCase().includes(text.toLowerCase()));

    return {
      from,
      options: filtered,
      validFor: /^[\$a-zA-Z_]\w*$/,
    };
  }, [fieldSuggestions]);

  // Memoize cmExtensions so they don't recreate on every keypress!
  const cmExtensions = useMemo(() => {
    return [
      mqlLanguage,
      autocompletion({ override: [mongoCompletionSource] }),
      linter(mongoLinter),
      editorTheme,
      Prec.highest(
        keymap.of([
          {
            key: "Enter",
            run: () => {
              if (applyRef.current.canApply) {
                applyRef.current.onApply();
              }
              return true;
            },
          },
          {
            key: "Escape",
            run: (view) => {
              view.contentDOM.blur();
              return true;
            },
          },
        ])
      ),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const text = update.state.doc.toString();
          if (text.includes("\n")) {
            const cleanText = text.replace(/\r?\n/g, " ");
            update.view.dispatch({
              changes: { from: 0, to: update.state.doc.length, insert: cleanText },
            });
          }
        }
      }),
    ];
  }, [mongoCompletionSource]);

  const [open, setOpen] = useState(false);

  const handleBracketAutoClose = (
    e: React.KeyboardEvent<HTMLInputElement>,
    setter?: (s: string) => void
  ) => {
    const input = e.currentTarget;
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    const val = input.value;

    let closingChar = "";
    if (e.key === "{") closingChar = "}";
    else if (e.key === "[") closingChar = "]";
    else if (e.key === "(") closingChar = ")";
    else if (e.key === '"') closingChar = '"';
    else if (e.key === "'") closingChar = "'";

    if (closingChar) {
      e.preventDefault();
      const newVal = val.slice(0, start) + e.key + closingChar + val.slice(end);
      setter?.(newVal);
      setTimeout(() => {
        input.setSelectionRange(start + 1, start + 1);
      }, 0);
    }
  };

  const formatJsonFields = () => {
    const formatField = (val: string, setter?: (s: string) => void) => {
      if (!val.trim()) return;
      try {
        const parsed = JSON.parse(val);
        setter?.(JSON.stringify(parsed, null, 2));
      } catch {}
    };
    formatField(mongoFilter, onMongoFilterChange);
    formatField(mongoProject, onMongoProjectChange);
    formatField(mongoSort, onMongoSortChange);
  };

  // ── MongoDB mode ──────────────────────────────────────────────────────────
  if (isMongo) {
    return (
      <div className="shrink-0 border-b border-border bg-surface/40">
        <div className="flex flex-col gap-2 p-3">
          {/* Top Row: Filter Input + Buttons */}
          <div className="flex items-center gap-2">
            {prefix}
            {prefix && <div className="h-4 w-px bg-border mx-1 shrink-0" />}
            <Filter size={15} className={hasMongoFilter ? "text-accent-text shrink-0" : "text-muted/60 shrink-0"} />
  
            {/* MQL input via CodeMirror */}
            <div className="relative flex-1 min-w-0">
              <div 
                className={`w-full bg-elevated border rounded-xl px-3 py-1.5 transition-colors ${
                  mongoFilter && !mongoJsonValid
                    ? "border-danger/40 focus-within:border-danger"
                    : mongoFilter.trim() !== "" && mongoFilter.trim() !== "{}"
                      ? "border-accent/35 focus-within:border-accent/60"
                      : "border-border hover:border-muted focus-within:border-accent/50"
                }`}
              >
                <CodeMirror
                  ref={cmRef}
                  value={mongoFilter}
                  onChange={val => onMongoFilterChange?.(val)}
                  onFocus={() => setInputFocused(true)}
                  onBlur={() => setInputFocused(false)}
                  theme={isDark ? oneDark : "light"}
                  extensions={cmExtensions}
                  placeholder='Filter: { "field": "value", "age": { "$gt": 18 } }'
                  basicSetup={{
                    lineNumbers: false,
                    foldGutter: false,
                    highlightActiveLineGutter: false,
                    highlightActiveLine: false,
                    dropCursor: false,
                    allowMultipleSelections: false,
                    indentOnInput: false,
                  }}
                />
              </div>

              {/* Syntax hints — shown below input when focused and empty */}
              {inputFocused && !mongoFilter && (
                <div className="absolute left-0 top-full mt-1 w-full z-20 flex flex-wrap gap-1 px-1">
                  {SYNTAX_EXAMPLES.map(ex => (
                    <button
                      key={ex}
                      type="button"
                      onMouseDown={e => {
                        e.preventDefault();
                        onMongoFilterChange?.(ex);
                        cmRef.current?.view?.focus();
                      }}
                      className="text-xs font-mono text-muted hover:text-fg bg-elevated border border-border rounded px-1.5 py-0.5 transition-colors cursor-pointer"
                    >
                      {ex}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Options Toggle */}
            <button
              onClick={() => setShowOptions(!showOptions)}
              className={`flex items-center gap-1 px-2 py-1.5 rounded-xl border transition-colors cursor-pointer ${
                showOptions
                  ? "bg-hover text-fg border-border"
                  : "text-muted hover:bg-hover hover:text-fg border-transparent"
              }`}
              style={{ fontSize: "var(--desc-font-size, 11px)" }}
            >
              <span>Options</span>
              <ChevronDown size={14} className={`transition-transform duration-200 ${showOptions ? "rotate-180" : ""}`} />
            </button>
  
            {/* AI prompt */}
            <div className="flex items-center gap-1 shrink-0">
              <Sparkles size={15} className="text-accent-text shrink-0" />
              <input value={aiPrompt} onChange={e => setAiPrompt(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") handleAi(); }}
                placeholder="Ask AI…"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className="bg-elevated border border-border hover:border-muted focus:border-accent/50 rounded-xl px-2 py-1 text-fg placeholder:text-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-accent/55 transition-colors w-28"
                style={{ fontSize: "var(--desc-font-size, 11px)" }}
              />
              <button onClick={handleAi} disabled={aiLoading || !aiPrompt.trim()}
                className="p-1 rounded-lg text-accent-text hover:text-accent-text/80 hover:bg-accent/10 disabled:opacity-40 transition-colors">
                {aiLoading ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
              </button>
            </div>
  
            {/* Action buttons */}
            <div className="flex items-center gap-1 shrink-0">
              {canApply && hasMongoFilter && (
                <button
                  onClick={formatJsonFields}
                  className="text-muted hover:text-fg px-2 py-1 rounded-lg hover:bg-hover transition-colors"
                  style={{ fontSize: "var(--desc-font-size, 11px)" }}
                >
                  Beautify
                </button>
              )}
              {hasMongoFilter && (
                <>
                  <button onClick={() => canApply && onApply()} disabled={!canApply}
                    className="text-ok hover:text-ok/80 font-semibold px-2.5 py-1 rounded-lg hover:bg-ok/10 disabled:opacity-40 transition-colors shrink-0"
                    style={{ fontSize: "var(--desc-font-size, 11px)" }}
                  >
                    Find
                  </button>
                  <button onClick={clear}
                    className="text-muted hover:text-fg px-2 py-1 rounded-lg hover:bg-hover transition-colors shrink-0"
                    style={{ fontSize: "var(--desc-font-size, 11px)" }}
                  >
                    Reset
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Bottom Row (Advanced Options Panel) */}
          {showOptions && (
            <div className="grid grid-cols-4 gap-2 pt-2 border-t border-border/40 mt-1 animate-in fade-in slide-in-from-top-1 duration-200">
              {/* Project */}
              <div className="flex flex-col gap-1 col-span-1">
                <span 
                  className="font-semibold text-muted/80"
                  style={{ fontSize: "calc(var(--desc-font-size, 11px) - 2px)" }}
                >
                  Project
                </span>
                <input
                  value={mongoProject}
                  onChange={e => onMongoProjectChange?.(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" && canApply) onApply();
                    handleBracketAutoClose(e, onMongoProjectChange);
                  }}
                  placeholder='{ "field": 1, "_id": 0 }'
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className={`bg-elevated border rounded-xl px-2.5 py-1 font-mono text-fg placeholder:text-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-accent/55 transition-colors ${
                    mongoProject && !projectValid ? "border-danger/40 focus:border-danger" : "border-border focus:border-accent/40"
                  }`}
                  style={{ fontSize: "var(--desc-font-size, 11px)" }}
                />
              </div>

              {/* Sort */}
              <div className="flex flex-col gap-1 col-span-1">
                <span 
                  className="font-semibold text-muted/80"
                  style={{ fontSize: "calc(var(--desc-font-size, 11px) - 2px)" }}
                >
                  Sort
                </span>
                <input
                  value={mongoSort}
                  onChange={e => onMongoSortChange?.(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" && canApply) onApply();
                    handleBracketAutoClose(e, onMongoSortChange);
                  }}
                  placeholder='{ "age": -1 }'
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className={`bg-elevated border rounded-xl px-2.5 py-1 font-mono text-fg placeholder:text-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-accent/55 transition-colors ${
                    mongoSort && !sortValid ? "border-danger/40 focus:border-danger" : "border-border focus:border-accent/40"
                  }`}
                  style={{ fontSize: "var(--desc-font-size, 11px)" }}
                />
              </div>

              {/* Skip */}
              <div className="flex flex-col gap-1 col-span-1">
                <span 
                  className="font-semibold text-muted/80"
                  style={{ fontSize: "calc(var(--desc-font-size, 11px) - 2px)" }}
                >
                  Skip
                </span>
                <input
                  type="number"
                  min={0}
                  value={mongoSkip || ""}
                  onChange={e => onMongoSkipChange?.(parseInt(e.target.value) || 0)}
                  onKeyDown={e => { if (e.key === "Enter" && canApply) onApply(); }}
                  placeholder="0"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="bg-elevated border border-border rounded-xl px-2.5 py-1 font-mono text-fg placeholder:text-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-accent/55 transition-colors focus:border-accent/40"
                  style={{ fontSize: "var(--desc-font-size, 11px)" }}
                />
              </div>

              {/* Limit */}
              <div className="flex flex-col gap-1 col-span-1">
                <span 
                  className="font-semibold text-muted/80"
                  style={{ fontSize: "calc(var(--desc-font-size, 11px) - 2px)" }}
                >
                  Limit
                </span>
                <input
                  type="number"
                  min={0}
                  value={mongoLimit || ""}
                  onChange={e => onMongoLimitChange?.(parseInt(e.target.value) || 0)}
                  onKeyDown={e => { if (e.key === "Enter" && canApply) onApply(); }}
                  placeholder="Defaults to page size"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="bg-elevated border border-border rounded-xl px-2.5 py-1 font-mono text-fg placeholder:text-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-accent/55 transition-colors focus:border-accent/40"
                  style={{ fontSize: "var(--desc-font-size, 11px)" }}
                />
              </div>
            </div>
          )}
        </div>
        {aiError && (
          <div className="mx-3 mb-1.5 px-3 py-1.5 bg-danger/10 border border-danger/20 rounded-xl flex items-center justify-between">
            <span className="text-xs text-danger">{aiError}</span>
            <button onClick={() => setAiError(null)} className="text-danger hover:text-danger/80"><X size={14} /></button>
          </div>
        )}
      </div>
    );
  }
 
  // ── SQL mode (Postgres / MySQL) — chips style (UI-12) ─────────────────────
  return (
    <div className="shrink-0 border-b border-border bg-surface/40">
      <div className="flex items-center gap-2 px-3 py-1.5 flex-wrap">
 
        {prefix}
        {prefix && <div className="h-4 w-px bg-border mx-1 shrink-0" />}
 
        {/* Filter toggle */}
        <button onClick={() => setOpen(v => !v)}
          className={`flex items-center gap-1.5 text-xs rounded-xl px-2 py-1 transition-colors shrink-0 ${
            filters.length > 0
              ? "text-accent-text bg-accent/10 border border-accent/20"
              : "text-muted hover:text-fg hover:bg-hover border border-transparent"
          }`}>
          <Filter size={15} />
          {filters.length > 0 ? `${filters.length}` : "Filter"}
          <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
 
        {/* Active filter chips (UI-12) */}
        {filters.map(f => (
          <FilterChip key={f.id} filter={f} columns={columns}
            onUpdate={update} onRemove={id => { remove(id); if (filters.length <= 1) onApply(); }}
            onApply={onApply} />
        ))}
 
        {/* AI input */}
        <div className="flex items-center gap-1 flex-1 min-w-[160px]">
          <div className="relative flex-1 min-w-0">
            <Sparkles size={15} className="absolute left-2 top-1/2 -translate-y-1/2 text-accent-text pointer-events-none" />
            <input value={aiPrompt} onChange={e => setAiPrompt(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") handleAi(); }}
              placeholder={'Ask AI to filter… e.g. "email contains gmail"'}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className="w-full bg-elevated border border-border/60 hover:border-muted focus:border-accent/50 rounded-xl pl-5.5 pr-2 py-1 text-xs text-fg placeholder:text-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-accent/55 transition-colors"
            />
          </div>
          <button onClick={handleAi} disabled={aiLoading || !aiPrompt.trim() || !columns.length}
            className="shrink-0 flex items-center gap-1 text-xs text-accent-text hover:text-accent-text/80 bg-accent/10 hover:bg-accent/15 border border-accent/20 disabled:opacity-40 rounded-xl px-2 py-1 transition-colors">
            {aiLoading ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
            {aiLoading ? "…" : "Filter"}
          </button>
        </div>
 
        {/* Action buttons */}
        {hasFilters && (
          <>
            <button onClick={onApply}
              className="text-xs text-ok hover:text-ok/80 font-semibold px-2 py-1 rounded-xl hover:bg-ok/10 transition-colors shrink-0">
              Apply
            </button>
            <button onClick={clear}
              className="text-xs text-muted hover:text-fg px-1.5 py-1 rounded-xl hover:bg-hover transition-colors shrink-0">
              Clear
            </button>
          </>
        )}
 
        <button onClick={add} disabled={!columns.length}
          className="shrink-0 flex items-center gap-1 text-xs text-muted hover:text-fg px-2 py-1 rounded-xl hover:bg-hover transition-colors disabled:opacity-30 border border-transparent hover:border-border/60">
          <Plus size={15} /> Add
        </button>
      </div>
 
      {/* Expanded filter editor (when no chips clicked) */}
      {open && filters.length > 0 && false && (
        <div className="px-3 pb-3 space-y-1.5">
          <button onClick={onApply}
            className="text-xs font-semibold text-ok px-3 py-1.5 rounded-xl bg-ok/10 hover:bg-ok/15 border border-ok/20 transition-colors">
            Apply filters
          </button>
        </div>
      )}
 
      {aiError && (
        <div className="mx-3 mb-1.5 px-3 py-1.5 bg-danger/10 border border-danger/20 rounded-xl flex items-center justify-between">
          <span className="text-xs text-danger">{aiError}</span>
          <button onClick={() => setAiError(null)} className="text-danger hover:text-danger/80"><X size={14} /></button>
        </div>
      )}
    </div>
  );
}
