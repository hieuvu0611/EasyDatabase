import { useState } from "react";
import { SegmentedControl } from "./SegmentedControl";
import { DsGalleryLayouts } from "./DsGalleryLayouts";
import { DsGalleryPrimitives } from "./DsGalleryPrimitives";

type Theme = "light" | "dark";

/** Dev-only page (open with `?ds-demo`): every ds component in one theme-switchable view. */
export function DsGallery() {
  const [theme, setTheme] = useState<Theme>(
    document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light",
  );
  const apply = (next: string) => {
    const value: Theme = next === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", value);
    setTheme(value);
  };
  return (
    <main className="h-full overflow-y-auto bg-[var(--canvas)] p-6 text-[var(--text-primary)]">
      <div className="mb-6 flex items-center gap-3">
        <h1 className="ed-t-title2">Design system gallery</h1>
        <SegmentedControl label="Theme" value={theme} onChange={apply} options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
      </div>
      <DsGalleryPrimitives />
      <div className="mt-6"><DsGalleryLayouts /></div>
    </main>
  );
}
