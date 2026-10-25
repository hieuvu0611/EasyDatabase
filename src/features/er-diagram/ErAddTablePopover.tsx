import { useEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { Button, FormField, Input, Popover } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface ErAddTablePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingNames: string[];
  onCreate: (name: string) => void;
  /** The toolbar button that anchors the popover. */
  trigger: ReactElement;
}

const POPOVER_WIDTH = 300;
const VIEWPORT_MARGIN = 8;

interface PopoverPos {
  left: number;
  top: number;
  arrowX: number;
  hasArrow: boolean;
}

export function ErAddTablePopover({
  open,
  onOpenChange,
  existingNames,
  onCreate,
  trigger,
}: ErAddTablePopoverProps) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<PopoverPos>({
    left: 16,
    top: 56,
    arrowX: POPOVER_WIDTH - 60,
    hasArrow: true,
  });

  const trimmed = name.trim();
  const isDuplicate =
    trimmed.length > 0 &&
    existingNames.some((n) => n.toLowerCase() === trimmed.toLowerCase());
  const error = isDuplicate
    ? t("erTableNameExists").replace("{name}", trimmed)
    : undefined;
  const canCreate = trimmed.length > 0 && !isDuplicate;

  useEffect(() => {
    if (!open) return;
    setName("");
    const updatePosition = () => {
      const vw = Math.max(window.innerWidth || 0, 320);
      const effectiveWidth = Math.min(POPOVER_WIDTH, vw - VIEWPORT_MARGIN * 2);
      const r = wrapperRef.current?.getBoundingClientRect();
      if (r && r.width > 0) {
        const idealLeft = r.right - effectiveWidth;
        const left = Math.min(
          Math.max(VIEWPORT_MARGIN, idealLeft),
          vw - effectiveWidth - VIEWPORT_MARGIN
        );
        const arrowX = Math.max(
          16,
          Math.min(effectiveWidth - 20, r.left + r.width / 2 - left - 5)
        );
        setPos({
          left,
          top: Math.max(VIEWPORT_MARGIN, r.bottom + 8),
          arrowX,
          hasArrow: true,
        });
      } else {
        const topAnchor = r && r.bottom > 0 ? r.bottom + 8 : 58;
        setPos({
          left: Math.max(VIEWPORT_MARGIN, vw - effectiveWidth - 16),
          top: topAnchor,
          arrowX: effectiveWidth - 40,
          hasArrow: false,
        });
      }
    };
    updatePosition();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    window.addEventListener("resize", updatePosition);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("resize", updatePosition);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open, onOpenChange]);

  const submit = () => {
    if (!canCreate) return;
    onCreate(trimmed);
    onOpenChange(false);
  };

  return (
    <span
      ref={wrapperRef}
      style={{ position: "relative", display: "inline-flex" }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {trigger}
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                position: "fixed",
                left: pos.left,
                top: pos.top,
                zIndex: "var(--z-popover)",
              }}
            >
              <Popover
                title={t("erAddTableBtn")}
                width={POPOVER_WIDTH}
                arrow={pos.hasArrow}
                arrowX={pos.arrowX}
              >
                <div className="flex flex-col" style={{ gap: "var(--space-3)" }}>
                  <FormField label={t("erPromptNewTableName")} error={error}>
                    <Input
                      autoFocus
                      mono
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t("tdEnterTableNamePlaceholder")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") submit();
                        else if (e.key === "Escape") onOpenChange(false);
                      }}
                    />
                  </FormField>
                  <div className="flex justify-end" style={{ gap: "var(--space-2)" }}>
                    <Button
                      variant="borderless"
                      onClick={() => onOpenChange(false)}
                    >
                      {t("cancelButton")}
                    </Button>
                    <Button
                      variant="primary"
                      onClick={submit}
                      disabled={!canCreate}
                      disabledReason={
                        isDuplicate ? error : t("erTableNameRequired")
                      }
                    >
                      {t("erCreateTableBtn")}
                    </Button>
                  </div>
                </div>
              </Popover>
            </div>,
            document.body
          )
        : null}
    </span>
  );
}
