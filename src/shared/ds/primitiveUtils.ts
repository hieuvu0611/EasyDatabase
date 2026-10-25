import type { Tone } from "./types";

/** Legacy tone aliases still accepted by the reference components. */
export type LegacyTone = "ok" | "warn" | "danger" | "info";
export type ToneInput = Tone | LegacyTone;

/** Legacy button/icon-button variant aliases. */
export type LegacyVariant = "subtle" | "ghost" | "danger" | "danger-solid";

export const ICON_BY_SIZE = { sm: 14, md: 16, lg: 18 } as const;

const TONE_ALIAS: Record<LegacyTone, Tone> = {
  ok: "success",
  warn: "warning",
  danger: "destructive",
  info: "accent",
};

const VARIANT_ALIAS: Record<LegacyVariant, string> = {
  subtle: "secondary",
  ghost: "borderless",
  danger: "destructive",
  "danger-solid": "destructive-primary",
};

export function resolveTone(tone: ToneInput): Tone {
  return tone in TONE_ALIAS ? TONE_ALIAS[tone as LegacyTone] : (tone as Tone);
}

export function resolveVariant(variant: string): string {
  return variant in VARIANT_ALIAS ? VARIANT_ALIAS[variant as LegacyVariant] : variant;
}
