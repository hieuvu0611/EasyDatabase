import type { ReactNode } from "react";

export interface KbdProps {
  children: ReactNode;
}
export interface KbdGroupProps {
  /** "⌘+K" or ["⌘","K"] */
  keys: string | string[];
}

export function Kbd({ children }: KbdProps) {
  return <kbd className="ed-kbd">{children}</kbd>;
}

export function KbdGroup({ keys }: KbdGroupProps) {
  const list = Array.isArray(keys) ? keys : String(keys).split("+");
  return (
    <span className="ed-kbd-group">
      {list.map((k, i) => (
        <Kbd key={i}>{k}</Kbd>
      ))}
    </span>
  );
}
