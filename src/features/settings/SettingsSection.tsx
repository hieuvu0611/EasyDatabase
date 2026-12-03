import type { ReactNode } from "react";
import { SectionLabel } from "../../shared/ds";

interface SettingsPageProps {
  title: string;
  description?: string;
  children: ReactNode;
}

/** Page wrapper: content column capped at ~720px with a title and optional description. */
export function SettingsPage({ title, description, children }: SettingsPageProps) {
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-4 md:px-6 md:py-6">
      <header>
        <h1 className="ed-t-title2" style={{ margin: 0 }}>
          {title}
        </h1>
        {description ? (
          <p className="ed-t-body" style={{ margin: "4px 0 0", color: "var(--text-secondary)" }}>
            {description}
          </p>
        ) : null}
      </header>
      {children}
    </div>
  );
}

interface SettingsGroupProps {
  title?: string;
  children: ReactNode;
}

/** A sentence-case group heading followed by its rows. */
export function SettingsGroup({ title, children }: SettingsGroupProps) {
  return (
    <section className="flex flex-col gap-3">
      {title ? <SectionLabel>{title}</SectionLabel> : null}
      {children}
    </section>
  );
}
