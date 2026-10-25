/**
 * Authoritative Reference Oracle: URI Parser
 * Derived from PROJECT.md § Interface Contracts
 */

export interface ParsedConnectionUri {
  db_type: "postgres" | "mysql" | "mongodb" | "redis";
  host: string;
  port: number;
  database?: string;
  username?: string;
  password?: string;
  options?: Record<string, string>;
}

const DEFAULT_PORTS: Record<string, number> = {
  postgres: 5432,
  postgresql: 5432,
  mysql: 3306,
  mongodb: 27017,
  "mongodb+srv": 27017,
  redis: 6379,
  rediss: 6379,
};

export function referenceParseConnectionUri(uri: string): ParsedConnectionUri | null {
  if (!uri || typeof uri !== "string") return null;
  const trimmed = uri.trim();
  if (!trimmed) return null;

  try {
    // Determine scheme
    const match = trimmed.match(/^([a-zA-Z0-9+_-]+):\/\/(.*)$/);
    if (!match) return null;

    const rawScheme = match[1].toLowerCase();
    let db_type: ParsedConnectionUri["db_type"];

    if (rawScheme === "postgres" || rawScheme === "postgresql") {
      db_type = "postgres";
    } else if (rawScheme === "mysql") {
      db_type = "mysql";
    } else if (rawScheme === "mongodb" || rawScheme === "mongodb+srv") {
      db_type = "mongodb";
    } else if (rawScheme === "redis" || rawScheme === "rediss") {
      db_type = "redis";
    } else {
      return null;
    }

    // Try standard URL parsing. For mongodb+srv or unusual schemes, Node/URL might need standard format
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      // If URL parsing fails directly (e.g. invalid chars or non-standard format), return null
      return null;
    }

    const host = parsedUrl.hostname;
    if (!host) return null;

    const defaultPort = DEFAULT_PORTS[rawScheme] || 5432;
    const port = parsedUrl.port ? parseInt(parsedUrl.port, 10) : defaultPort;
    if (isNaN(port) || port <= 0 || port > 65535) return null;

    const username = parsedUrl.username ? decodeURIComponent(parsedUrl.username) : undefined;
    const password = parsedUrl.password ? decodeURIComponent(parsedUrl.password) : undefined;

    // Path extraction for database
    let database: string | undefined;
    const pathname = parsedUrl.pathname.replace(/^\//, "");
    if (pathname) {
      database = decodeURIComponent(pathname);
    }

    // Options from query parameters
    let options: Record<string, string> | undefined;
    if (parsedUrl.search) {
      options = {};
      parsedUrl.searchParams.forEach((val, key) => {
        if (options) options[key] = val;
      });
    }

    return {
      db_type,
      host,
      port,
      ...(database ? { database } : {}),
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
      ...(options && Object.keys(options).length > 0 ? { options } : {}),
    };
  } catch {
    return null;
  }
}
