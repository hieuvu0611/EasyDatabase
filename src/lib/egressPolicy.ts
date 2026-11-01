import { useSettingsStore } from "../stores/settingsStore";

/**
 * One policy for everything that leaves the app towards an AI provider
 * (agent tools, console AI, ER AI, memory). Today it covers the blocked-table
 * list and the row-sample switch from Settings → Privacy (`context_blacklist_tables`,
 * `send_row_samples`).
 *
 * Reference detection in SQL/MQL text is deliberately conservative: any word
 * equal to a blocked table name denies the text. It is defence in depth, not
 * a parser-grade guarantee.
 */
export interface EgressPolicy {
  readonly blockedTables: ReadonlySet<string>;
  /** Whether query result rows may be sent to the provider. */
  readonly allowRowSamples: boolean;
}

function shortName(name: string): string {
  const trimmed = name.trim();
  let lastDot = -1;
  let quote: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "`" || ch === "'") {
      quote = ch;
    } else if (ch === "[") {
      quote = "]";
    } else if (ch === ".") {
      lastDot = i;
    }
  }
  const tail = (lastDot >= 0 ? trimmed.slice(lastDot + 1) : trimmed).trim();
  return tail
    .replace(/^["`'[\]]+|["`'[\]]+$/g, "")
    .trim()
    .toLowerCase();
}

export function createEgressPolicy(
  blockedTables: readonly string[] = [],
  allowRowSamples = true
): EgressPolicy {
  return {
    allowRowSamples,
    // Matched by bare table name, so "audit.payments" also blocks "payments" in any schema.
    blockedTables: new Set(
      blockedTables.map(shortName).filter(Boolean)
    ),
  };
}

/** Policy built from the current Settings → AI configuration. */
export function currentEgressPolicy(): EgressPolicy {
  const { ai } = useSettingsStore.getState().settings;
  return createEgressPolicy(
    ai.context_blacklist_tables ?? [],
    ai.send_row_samples ?? true
  );
}

export function isTableAllowed(policy: EgressPolicy, tableName: string): boolean {
  return !policy.blockedTables.has(shortName(tableName));
}

export function filterAllowedTables<T>(
  policy: EgressPolicy,
  items: readonly T[],
  getName: (item: T) => string
): T[] {
  return items.filter((item) => isTableAllowed(policy, getName(item)));
}

/** Returns the first blocked table mentioned in `text`, or null. */
export function findBlockedReference(policy: EgressPolicy, text: string): string | null {
  if (policy.blockedTables.size === 0) return null;
  const lower = text.toLowerCase();
  for (const token of lower.split(/[^\p{L}\p{N}_$-]+/u)) {
    const trimmed = token.replace(/^-+|-+$/g, "");
    if (trimmed && policy.blockedTables.has(trimmed)) return trimmed;
  }
  for (const word of lower.split(/[^\p{L}\p{N}_$]+/u)) {
    if (word && policy.blockedTables.has(word)) return word;
  }
  for (const entry of policy.blockedTables) {
    if (!/^[\p{L}\p{N}_$-]+$/u.test(entry) && lower.includes(entry)) {
      return entry;
    }
  }
  return null;
}

/** Replaces mentions of blocked tables (e.g. inside a DB error message) before text goes back to the provider. */
export function redactBlockedReferences(policy: EgressPolicy, text: string): string {
  if (policy.blockedTables.size === 0) return text;
  return text.replace(/[\p{L}\p{N}_$]+(?:-[\p{L}\p{N}_$]+)*/gu, (token) => {
    if (policy.blockedTables.has(token.toLowerCase())) {
      return "[hidden table]";
    }
    return token.replace(/[\p{L}\p{N}_$]+/gu, (word) =>
      policy.blockedTables.has(word.toLowerCase()) ? "[hidden table]" : word
    );
  });
}
