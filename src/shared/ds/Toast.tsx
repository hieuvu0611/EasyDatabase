import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";
import { useTranslation } from "../../hooks/useTranslation";
import { TONE_ICON, type AlertTone } from "./Alert";
import { Button } from "./Button";
import { cx } from "./cx";
import { Icon, renderIcon } from "./Icon";
import { IconButton } from "./IconButton";
import { Spinner } from "./Spinner";

export interface ToastProps {
  tone?: AlertTone;
  title: ReactNode;
  description?: ReactNode;
  action?: { label: string; onClick?: () => void };
  loading?: boolean;
  onDismiss?: () => void;
}

function ToastRoot({ tone = "info", title, description, action, loading, onDismiss }: ToastProps) {
  const { t } = useTranslation();
  return (
    <div className={cx("ed-toast", `ed-toast-${tone}`)} role={tone === "destructive" ? "alert" : "status"}>
      <span className="ed-toast-glyph">{loading ? <Spinner size={14} /> : renderIcon(TONE_ICON[tone], 16)}</span>
      <div className="ed-toast-main">
        <div className="ed-toast-title">{title}</div>
        {description ? <div className="ed-toast-desc">{description}</div> : null}
        {action ? (
          <div className="ed-toast-action">
            <Button size="sm" variant="secondary" onClick={action.onClick}>{action.label}</Button>
          </div>
        ) : null}
      </div>
      {onDismiss ? <IconButton icon="x" label={t("dsDismiss")} onClick={onDismiss} tooltip={false} /> : null}
    </div>
  );
}

function ToastStack({ children }: { children?: ReactNode }) {
  return <div className="ed-toast-stack" aria-live="polite">{children}</div>;
}

export const Toast = Object.assign(ToastRoot, { Stack: ToastStack });

export type ToastType = "success" | "error" | "info" | "default";

interface ToastItem {
  id: string;
  message: string;
  type: ToastType;
}

interface ToastContextValue {
  toast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextValue>({ toast: () => {} });
export const useToast = () => useContext(ToastContext);

const TOAST_TONE_CLASS: Record<ToastType, string> = {
  success: "ed-toast-success",
  error: "ed-toast-destructive",
  info: "",
  default: "",
};

const TOAST_ICONS: Record<ToastType, React.ElementType | null> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
  default: null,
};

/** How long a toast stays when the pointer is not over it; hovering pauses the countdown. */
export const TOAST_DURATION_MS = 2600;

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

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, type: ToastType = "default") => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-2), { id, message, type }]);
  }, []);

  const dismiss = useCallback((id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);

  const contextValue = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="ed-toast-stack fixed bottom-[88px] right-4 z-[var(--z-toast)] max-w-[calc(100vw-32px)] pointer-events-none"
        >
          {toasts.map((t) => (
            <div key={t.id} className="pointer-events-auto">
              <ToastBubble item={t} onDismiss={dismiss} />
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
