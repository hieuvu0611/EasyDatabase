/**
 * Direct Connection URI Parser
 * Supports PostgreSQL, MySQL, MongoDB, Redis connection strings
 */

export interface ParsedConnectionUri {
  db_type: "postgres" | "mysql" | "mongodb" | "redis";
  host: string;
  port: number;
  database?: string;
  username?: string;
  password?: string;
  use_tls?: boolean;
  ssl?: boolean;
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

function safeDecode(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function parseConnectionUri(uri: string): ParsedConnectionUri | null {
  if (!uri || typeof uri !== "string") return null;
  const trimmed = uri.trim();
  if (!trimmed) return null;

  try {
    const match = trimmed.match(/^([a-zA-Z0-9+_-]+):\/\/(.*)$/);
    if (!match) return null;

    const rawScheme = match[1].toLowerCase();
    const rest = match[2];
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

    const authorityEnd = rest.search(/[/?#]/);
    const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
    const pathAndQuery = authorityEnd === -1 ? "" : rest.slice(authorityEnd);
    const atIdx = authority.lastIndexOf("@");
    const userInfo = atIdx === -1 ? "" : authority.slice(0, atIdx);
    let hostsPart = atIdx === -1 ? authority : authority.slice(atIdx + 1);
    if (!hostsPart) return null;

    let username: string | undefined;
    let password: string | undefined;
    if (userInfo) {
      const colonIdx = userInfo.indexOf(":");
      if (colonIdx === -1) {
        username = safeDecode(userInfo) || undefined;
      } else {
        const rawUser = userInfo.slice(0, colonIdx);
        const rawPass = userInfo.slice(colonIdx + 1);
        username = rawUser ? safeDecode(rawUser) : undefined;
        password = rawPass ? safeDecode(rawPass) : undefined;
      }
    }

    if ((rawScheme === "mongodb" || rawScheme === "mongodb+srv") && hostsPart.includes(",")) {
      const hostEntries = hostsPart.split(",").map((h) => h.trim()).filter(Boolean);
      if (hostEntries.length === 0) return null;
      for (const h of hostEntries) {
        const colonIdx = h.lastIndexOf(":");
        if (colonIdx !== -1 && !h.endsWith("]")) {
          const p = parseInt(h.slice(colonIdx + 1), 10);
          if (isNaN(p) || p <= 0 || p > 65535) return null;
        }
      }
      hostsPart = hostEntries[0];
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(`http://${hostsPart}${pathAndQuery}`);
    } catch {
      return null;
    }

    const host = parsedUrl.hostname;
    if (!host) return null;

    const defaultPort = DEFAULT_PORTS[rawScheme] || 5432;
    const port = parsedUrl.port ? parseInt(parsedUrl.port, 10) : defaultPort;
    if (isNaN(port) || port <= 0 || port > 65535) return null;

    let database: string | undefined;
    const pathname = parsedUrl.pathname.replace(/^\//, "");
    if (pathname) {
      database = safeDecode(pathname);
    }

    let options: Record<string, string> | undefined;
    if (parsedUrl.search) {
      options = {};
      parsedUrl.searchParams.forEach((val, key) => {
        if (options) options[key] = val;
      });
    }

    const useTls = rawScheme === "mongodb+srv" || rawScheme === "rediss";

    return {
      db_type,
      host,
      port,
      ...(database ? { database } : {}),
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
      ...(useTls ? { use_tls: true, ssl: true } : {}),
      ...(options && Object.keys(options).length > 0 ? { options } : {}),
    };
  } catch {
    return null;
  }
}
