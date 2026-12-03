import {
  AlertTriangle, ArrowLeftRight, ArrowUpDown, Bot, Check, CheckCircle2, ChevronDown, ChevronLeft,
  ChevronRight, ChevronsDownUp, ChevronsLeft, ChevronsRight, ChevronsUpDown, Columns3, Copy, Database, Download,
  Eye, EyeOff, ExternalLink, FileCode2, Filter, Folder, FolderPlus, GitFork, History, Info, KeyRound, LogOut,
  Maximize2, Minus, Monitor, Moon, MoreHorizontal, MoreVertical, PanelLeft, Pencil, Pin, PinOff, Play, Plug, Plus,
  RefreshCw, Search, Settings, Sparkles, Square, Sun, Table2, Terminal, Trash2, Upload, X, XCircle,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { cx } from "./cx";
import type { IconRef } from "./types";

/** Names used by the reference design system, mapped onto lucide-react. */
const ICONS: Record<string, LucideIcon> = {
  search: Search, x: X, check: Check, plus: Plus, minus: Minus,
  "chevron-right": ChevronRight, "chevron-left": ChevronLeft, "chevron-down": ChevronDown,
  "chevrons-ud": ChevronsUpDown, "chevrons-du": ChevronsDownUp, "chevrons-left": ChevronsLeft, "chevrons-right": ChevronsRight,
  "more-h": MoreHorizontal, "more-v": MoreVertical, info: Info, "check-circle": CheckCircle2,
  "x-circle": XCircle, alert: AlertTriangle, copy: Copy, database: Database, table: Table2,
  terminal: Terminal, play: Play, stop: Square, settings: Settings, filter: Filter, refresh: RefreshCw,
  trash: Trash2, pencil: Pencil, pin: Pin, "pin-off": PinOff, download: Download, upload: Upload, folder: Folder,
  "folder-plus": FolderPlus, "file-code": FileCode2, plug: Plug, sparkles: Sparkles, history: History, sort: ArrowUpDown,
  columns: Columns3, key: KeyRound, bot: Bot, "log-out": LogOut, sun: Sun, moon: Moon,
  monitor: Monitor, external: ExternalLink, maximize: Maximize2, "git-fork": GitFork,
  "arrow-lr": ArrowLeftRight, eye: Eye, "eye-off": EyeOff, "panel-left": PanelLeft,
};

export interface IconProps {
  name: string;
  size?: number;
  label?: string;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}

export function Icon({ name, size = 15, label, strokeWidth = 1.75, className, style }: IconProps) {
  const Glyph = ICONS[name] ?? Info;
  return (
    <Glyph
      className={cx("ed-icon", className)}
      data-icon={name}
      size={size}
      strokeWidth={strokeWidth}
      style={style}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
    />
  );
}

/** A string is an Icon name; anything else is rendered as given. */
export function renderIcon(icon: IconRef, size: number): ReactNode {
  if (!icon) return null;
  return typeof icon === "string" ? <Icon name={icon} size={size} /> : icon;
}
