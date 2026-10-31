import type { SslConfig } from "../../shared/types";
import type { ParsedConnectionUri } from "./uriParser";

type SslMode = SslConfig["mode"];

export interface UriSslResult {
  /** SSL settings the URL asks for; undefined when it says nothing about SSL. */
  ssl?: SslConfig;
  /** Query options the connection form cannot represent (shown to the user, not sent). */
  ignored: string[];
}

const PG_MODES: Record<string, SslMode> = {
  disable: "disable",
  prefer: "prefer",
  require: "require",
  "verify-ca": "verify-ca",
  "verify-full": "verify-full",
};

const MYSQL_MODES: Record<string, SslMode> = {
  disabled: "disable",
  preferred: "prefer",
  required: "require",
  verify_ca: "verify-ca",
  verify_identity: "verify-full",
  ...PG_MODES,
};

interface EngineKeys {
  modeKeys: string[];
  /** Boolean `ssl=true|false` switch some drivers (node-postgres, Heroku URLs) use. */
  boolKey: string;
  modes: Record<string, SslMode>;
  ca: string;
  cert: string;
  key: string;
}

const ENGINE_KEYS: Partial<Record<ParsedConnectionUri["db_type"], EngineKeys>> = {
  postgres: { modeKeys: ["sslmode"], boolKey: "ssl", modes: PG_MODES, ca: "sslrootcert", cert: "sslcert", key: "sslkey" },
  mysql: { modeKeys: ["ssl-mode", "sslmode"], boolKey: "ssl", modes: MYSQL_MODES, ca: "ssl-ca", cert: "ssl-cert", key: "ssl-key" },
};

const REDIS_TLS: SslConfig = { enabled: true, mode: "require", skip_verify: false };
const BOOL_MODES: Record<string, SslMode> = { true: "require", "1": "require", false: "disable", "0": "disable" };

/** SSL settings and unsupported options carried by a pasted connection URL. */
export function sslFromUri(parsed: ParsedConnectionUri): UriSslResult {
  // MongoDB keeps the whole URL as its connection string, so every option reaches the driver.
  if (parsed.db_type === "mongodb") return { ignored: [] };
  const options = parsed.options ?? {};
  const keys = ENGINE_KEYS[parsed.db_type];
  if (!keys) {
    const ignored = Object.keys(options);
    return parsed.db_type === "redis" && parsed.use_tls ? { ssl: REDIS_TLS, ignored } : { ignored };
  }

  const ignored: string[] = [];
  let mode: SslMode | undefined;
  const paths: Pick<SslConfig, "ca_cert_path" | "client_cert_path" | "client_key_path"> = {};
  for (const [name, value] of Object.entries(options)) {
    if (keys.modeKeys.includes(name)) {
      const mapped = keys.modes[value.toLowerCase()];
      if (mapped) mode = mapped;
      else ignored.push(`${name}=${value}`);
    } else if (name === keys.boolKey) {
      const mapped = BOOL_MODES[value.toLowerCase()];
      if (mapped) mode = mode ?? mapped;
      else ignored.push(`${name}=${value}`);
    } else if (name === keys.ca) paths.ca_cert_path = value;
    else if (name === keys.cert) paths.client_cert_path = value;
    else if (name === keys.key) paths.client_key_path = value;
    else ignored.push(name);
  }

  const hasPaths = Object.keys(paths).length > 0;
  if (mode === undefined && !hasPaths) return { ignored };
  if (mode === "disable") return { ssl: { enabled: false, mode: "disable", skip_verify: false }, ignored };
  return { ssl: { enabled: true, mode: mode ?? "prefer", ...paths, skip_verify: false }, ignored };
}
