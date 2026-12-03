import { useEffect, useState } from "react";
import { useThemeStore, type ThemePref } from "../../stores/themeStore";

function resolve(pref: ThemePref): "light" | "dark" {
  if (pref === "system") {
    return typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return pref;
}

/** Mount once at app root: keeps <html data-theme> in sync with the pref. */
export function useTheme(): void {
  const pref = useThemeStore((s) => s.pref);
  useEffect(() => {
    const apply = () => { document.documentElement.dataset.theme = resolve(pref); };
    apply();
    if (pref !== "system" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [pref]);
}

function readDomOrPref(pref: ThemePref): "light" | "dark" {
  const domTheme = document.documentElement.dataset.theme;
  if (domTheme === "light" || domTheme === "dark") return domTheme;
  return resolve(pref);
}

/** Reactive resolved theme ("light" | "dark") following store, OS media query, and <html data-theme>. */
export function useResolvedTheme(): "light" | "dark" {
  const pref = useThemeStore((s) => s.pref);
  const [resolved, setResolved] = useState<"light" | "dark">(() => readDomOrPref(pref));

  useEffect(() => {
    const sync = () => setResolved(readDomOrPref(pref));
    sync();

    const observer =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(sync)
        : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const mq =
      pref === "system" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    mq?.addEventListener("change", sync);

    return () => {
      observer?.disconnect();
      mq?.removeEventListener("change", sync);
    };
  }, [pref]);

  return resolved;
}
