import { useEffect, useState } from "react";
import { SearchField } from "../../shared/ds";

const FILTER_DEBOUNCE_MS = 200;

export function ExplorerSearch({ label, initialValue = "", onFilterChange }: { label: string; initialValue?: string; onFilterChange: (value: string) => void }) {
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    const timer = setTimeout(() => onFilterChange(value), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value, onFilterChange]);

  return <SearchField size="md" className="w-full" value={value} onValueChange={setValue} placeholder={label} aria-label={label} />;
}
