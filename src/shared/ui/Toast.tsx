import { createContext, useContext, useState, useCallback, useEffect, useMemo } from "react";
import { CheckCircle2, AlertCircle, Info } from "lucide-react";
import { Icon, IconButton } from "../ds";
import { useTranslation } from "../../hooks/useTranslation";

// ── Types ─────────────────────────────────────────────────────────────────────

export type ToastType = "success" | "error" | "info" | "default";

interface ToastItem { id: string; message: string; type: ToastType; }
interface ToastContextValue { toast: (message: string, type?: ToastType) => void; }

// ── Context ───────────────────────────────────────────────────────────────────

const ToastContext = createContext<ToastContextValue>({ toast: () => {} });
export const useToast = () => useContext(ToastContext);

// ── Styles ────────────────────────────────────────────────────────────────────

// Rendered with the design-system toast recipe (.ed-toast in shared/ds/ds.css), so it follows the theme.
const TOAST_TONE_CLASS: Record<ToastType, string> = {
  success: "ed-toast-success",
  error:   "ed-toast-destructive",
  info:    "",
  default: "",
};

const TOAST_ICONS: Record<ToastType, React.ElementType | null> = {
  success: CheckCircle2,
  error:   AlertCircle,
  info:    Info,
  default: null,
};

/** How long a toast stays when the pointer is not over it; hovering pauses the countdown. */
export const TOAST_DURATION_MS = 2600;

// ── Single toast ──────────────────────────────────────────────────────────────

function ToastBubble({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  const { t } = useTranslation();
  const toneClass = TOAST_TONE_CLASS[item.type];
  const ToneIcon = TOAST_ICONS[item.type];
  const [isHovered, setIsHovered] = useState(false);

  // Restart the full countdown whenever the pointer leaves, so a toast being read never vanishes.
  useEffect(() => {
    if (isHovered) return;
    const timer = setTimeout(() => onDismiss(item.id), TOAST_DURATION_MS);
    return () => clearTimeout(timer);
  }, [isHovered, item.id, onDismiss]);

  return (
    <div
      role="status"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`ed-toast ${toneClass}`}
    >
      {ToneIcon && <span className="ed-toast-glyph"><ToneIcon size={16} /></span>}
      <span className="flex-1 min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] max-h-40 overflow-y-auto select-text">
        {item.message}
      </span>
      <IconButton
        size="sm"
        icon={<Icon name="x" size={18} />}
        label={t("dsDismissToast")}
        onClick={() => onDismiss(item.id)}
      />
    </div>
  );
}

// ── Provider ──────────────────────────────────────────────────────────────────

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, type: ToastType = "default") => {
    const id = crypto.randomUUID();
    setToasts(prev => [...prev.slice(-2), { id, message, type }]);
  }, []);

  const dismiss = useCallback((id: string) => setToasts(prev => prev.filter(t => t.id !== id)), []);

  const contextValue = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="ed-toast-stack fixed bottom-9 right-4 z-[var(--z-toast)] max-w-[calc(100vw-32px)] pointer-events-none"
        >
          {toasts.map(t => (
            <div key={t.id} className="pointer-events-auto">
              <ToastBubble item={t} onDismiss={dismiss} />
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
