import { useEffect, useMemo, useRef, useState } from "react";
import { CURSOR_MODEL_PRESETS } from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import { Button, ListRow, Popover, SearchField } from "../../shared/ds";

type Preset = (typeof CURSOR_MODEL_PRESETS)[number];

interface AddModelPopoverProps {
  onAdd: (preset?: Preset) => void;
}

/** "Add model" button opening a searchable preset list (instead of a wall of chips). */
export function AddModelPopover({ onAdd }: AddModelPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const presets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CURSOR_MODEL_PRESETS.filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.model.toLowerCase().includes(q)
    );
  }, [query]);

  const pick = (preset?: Preset) => {
    onAdd(preset);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={rootRef} style={{ position: "relative", display: "inline-flex" }}>
      <Button
        variant="primary"
        icon="plus"
        data-testid="ai-add-model-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {t("stAddModel")}
      </Button>
      {open && (
        <Popover
          title={t("stAddModel")}
          width={340}
          arrow={false}
          style={{ position: "absolute", right: 0, top: "calc(100% + 8px)", zIndex: "var(--z-popover)" }}
        >
          <div className="flex flex-col gap-2">
            <SearchField
              value={query}
              onValueChange={setQuery}
              placeholder={t("stSearchPresets")}
              aria-label={t("stSearchPresets")}
              autoFocus
            />
            <div className="flex max-h-72 flex-col overflow-y-auto" role="listbox">
              <div data-testid="ai-add-custom-model-btn">
                <ListRow leading="plus" label={t("stCustomModel")} onClick={() => pick()} />
              </div>
              {presets.map((preset) => (
                <div key={preset.idPrefix} data-testid={`ai-preset-${preset.idPrefix}`}>
                  <ListRow
                    label={preset.name}
                    description={preset.model}
                    onClick={() => pick(preset)}
                  />
                </div>
              ))}
              {presets.length === 0 && (
                <p className="ed-t-body" style={{ margin: 0, padding: 8, color: "var(--text-secondary)" }}>
                  {t("stNoPresetMatch")}
                </p>
              )}
            </div>
          </div>
        </Popover>
      )}
    </div>
  );
}
