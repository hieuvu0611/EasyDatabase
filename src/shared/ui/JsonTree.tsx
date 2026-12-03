import { useState } from "react";
import { ChevronRight, ChevronDown } from "lucide-react";
import { Button, IconButton, Spinner, Input } from "../ds";
import { useTranslation } from "../../hooks/useTranslation";
import {
  rebuildExtendedJsonScalar,
  unwrapExtendedJsonScalar,
} from "../bsonExtendedJson";

const tone = (token: string) => ({ color: `var(--${token})` });
const STR = tone("syntax-string");
const NUM = tone("syntax-number");
const KW = tone("syntax-keyword");
const IDENT = tone("syntax-ident");

// ── JSON tree ─────────────────────────────────────────────────────────────────

export function detectBsonType(value: unknown): string | null {
  const extScalar = unwrapExtendedJsonScalar(value);
  if (extScalar) return extScalar.bsonType;
  if (typeof value === "string") {
    if (/^[0-9a-f]{24}$/.test(value)) return "ObjectId";
    if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/.test(value)) return "Date";
  }
  return null;
}

export function JsonNode({
  value,
  depth = 0,
  onChange,
  isEditable = false,
  initialOpen,
}: {
  value: unknown;
  depth?: number;
  onChange?: (newValue: unknown) => void;
  isEditable?: boolean;
  /** Overrides the default open state for this node and all descendants (expand/collapse all). */
  initialOpen?: boolean;
}) {
  const { t } = useTranslation();
  const isArrayLarge = Array.isArray(value) && value.length > 5;
  const [open, setOpen] = useState(initialOpen ?? (depth < 1 && !isArrayLarge));
  const [isEditing, setIsEditing] = useState(false);
  const [editValueText, setEditValueText] = useState("");
  const [updating, setUpdating] = useState(false);
  const extScalar = unwrapExtendedJsonScalar(value);

  const handleSaveLocal = async () => {
    let parsedVal: unknown;
    if (extScalar) {
      parsedVal = rebuildExtendedJsonScalar(value, editValueText);
    } else {
      try {
        parsedVal = JSON.parse(editValueText);
      } catch {
        if (editValueText === "true") parsedVal = true;
        else if (editValueText === "false") parsedVal = false;
        else if (!isNaN(Number(editValueText)) && editValueText.trim() !== "")
          parsedVal = Number(editValueText);
        else parsedVal = editValueText;
      }
    }
    setUpdating(true);
    try {
      if (onChange) {
        await onChange(parsedVal);
      }
      setIsEditing(false);
    } catch (e) {
      console.error(e);
    } finally {
      setUpdating(false);
    }
  };

  const renderPrimitive = () => {
    let element: React.ReactNode;
    if (value === null || value === undefined)
      element = <span className="text-muted italic select-none">null</span>;
    else if (extScalar) {
      if (extScalar.bsonType === "ObjectId") {
        element = (
          <span className="font-mono break-all">
            <span className="font-medium" style={IDENT}>ObjectId</span>
            <span className="text-muted">(</span>
            <span style={STR}>&quot;{extScalar.displayValue}&quot;</span>
            <span className="text-muted">)</span>
          </span>
        );
      } else if (extScalar.bsonType === "Date") {
        element = (
          <span className="font-mono break-all">
            <span className="font-medium" style={IDENT}>ISODate</span>
            <span className="text-muted">(</span>
            <span style={STR}>&quot;{extScalar.displayValue}&quot;</span>
            <span className="text-muted">)</span>
          </span>
        );
      } else if (
        extScalar.bsonType === "Decimal128" ||
        extScalar.bsonType === "Int64" ||
        extScalar.bsonType === "Int32" ||
        extScalar.bsonType === "Double"
      ) {
        element = <span className="font-mono" style={NUM}>{extScalar.displayValue}</span>;
      } else {
        element = (
          <span className="font-mono break-all" style={STR}>
            {extScalar.displayValue}
          </span>
        );
      }
    } else if (typeof value === "boolean")
      element = <span className="font-mono" style={KW}>{String(value)}</span>;
    else if (typeof value === "number")
      element = <span className="font-mono" style={NUM}>{value}</span>;
    else if (typeof value === "string") {
      const bsonType = detectBsonType(value);
      if (bsonType === "ObjectId") {
        element = (
          <span className="font-mono break-all">
            <span className="font-medium" style={IDENT}>ObjectId</span>
            <span className="text-muted">(</span>
            <span style={STR}>&quot;{value}&quot;</span>
            <span className="text-muted">)</span>
          </span>
        );
      } else if (bsonType === "Date") {
        element = (
          <span className="font-mono break-all">
            <span className="font-medium" style={IDENT}>ISODate</span>
            <span className="text-muted">(</span>
            <span style={STR}>&quot;{value}&quot;</span>
            <span className="text-muted">)</span>
          </span>
        );
      } else {
        const display = value.length > 90 ? `${value.slice(0, 90)}…` : value;
        element = <span className="font-mono break-words" style={STR} title={value.length > 90 ? value : undefined}>&quot;{display}&quot;</span>;
      }
    } else {
      element = <span className="text-fg font-mono">{String(value)}</span>;
    }

    if (isEditable) {
      return (
        <span
          onDoubleClick={(e) => {
            e.stopPropagation();
            setIsEditing(true);
            setEditValueText(
              extScalar
                ? extScalar.editValue
                : typeof value === "object"
                ? JSON.stringify(value)
                : String(value)
            );
          }}
          className="cursor-pointer hover:bg-hover px-1 rounded transition-colors"
          title={t("docEditValue")}
        >
          {element}
        </span>
      );
    }
    return element;
  };

  if (isEditing) {
    return (
      <div className="flex items-center gap-1.5 min-w-0 w-full" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
        <Input
          size="sm"
          mono
          value={editValueText}
          onChange={(e) => setEditValueText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleSaveLocal();
            if (e.key === "Escape") setIsEditing(false);
          }}
          autoComplete="off"
          spellCheck={false}
          className="flex-1 min-w-0"
          autoFocus
          disabled={updating}
          aria-label={t("docEditValue")}
        />
        {updating ? (
          <Spinner size={14} />
        ) : (
          <IconButton icon="check" size="sm" label={t("docSaveChanges")} onClick={handleSaveLocal} />
        )}
        <IconButton icon="x" size="sm" label={t("docCancel")} onClick={() => setIsEditing(false)} disabled={updating} />
      </div>
    );
  }

  if (value === null || value === undefined || typeof value !== "object" || extScalar !== null) {
    return renderPrimitive();
  }

  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-muted font-mono">[]</span>;
    return (
      <span>
        <Button
          size="sm"
          variant="borderless"
          icon={open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          onClick={() => setOpen((v) => !v)}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-expanded={open}
        >
          Array({value.length})
        </Button>
        {open && (
          <div className="ml-3 mt-0.5 space-y-0.5 border-l border-border pl-2">
            {value.map((item, i) => (
              <div key={i} className="flex gap-1.5 items-baseline">
                <span className="text-faint font-mono text-xs shrink-0">{i}</span>
                <JsonNode
                  value={item}
                  depth={depth + 1}
                  isEditable={isEditable}
                  initialOpen={initialOpen}
                  onChange={(childNewValue) => {
                    const updatedValue = [...value];
                    updatedValue[i] = childNewValue;
                    return onChange?.(updatedValue);
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </span>
    );
  }

  // Object
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) return <span className="text-muted font-mono">{"{}"}</span>;
  return (
    <span>
      <Button
          size="sm"
          variant="borderless"
          icon={open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          onClick={() => setOpen((v) => !v)}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-expanded={open}
        >
          Object({entries.length})
        </Button>
      {open && (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-border pl-2">
          {entries.map(([k, v]) => (
            <div key={k} className="flex gap-1.5 items-baseline">
              <span className="text-fg/90 font-mono text-xs shrink-0">{k}:</span>
              <JsonNode
                value={v}
                depth={depth + 1}
                isEditable={isEditable}
                initialOpen={initialOpen}
                onChange={(childNewValue) => {
                  const updatedValue = { ...value, [k]: childNewValue };
                  return onChange?.(updatedValue);
                }}
              />
            </div>
          ))}
        </div>
      )}
    </span>
  );
}
