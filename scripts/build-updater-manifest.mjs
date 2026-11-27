import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const UPDATER_PLATFORM_SPECS = [
  {
    key: "darwin-aarch64",
    dir: "darwin-aarch64",
    patterns: [/\.app\.tar\.gz$/],
    required: true,
  },
  {
    key: "darwin-x86_64",
    dir: "darwin-x86_64",
    patterns: [/\.app\.tar\.gz$/],
    required: true,
  },
  {
    key: "linux-x86_64",
    dir: "linux-x86_64",
    patterns: [/\.AppImage$/],
    required: true,
  },
  {
    key: "windows-x86_64-msi",
    dir: "windows-x86_64",
    patterns: [/\.msi$/],
    required: false,
  },
  {
    key: "windows-x86_64-nsis",
    dir: "windows-x86_64",
    patterns: [/-setup\.exe$/],
    required: false,
  },
];

function trimSlash(url) {
  return url.replace(/\/+$/, "");
}

function findMatchingArtifact(dirEntries, patterns) {
  for (const pattern of patterns) {
    const match = dirEntries.find((entry) => pattern.test(entry.fileName));
    if (match) return match;
  }
  return null;
}

/**
 * Build a Tauri v2 updater manifest from per-platform signed artifacts.
 *
 * @param {object} params
 * @param {string} params.tag Release tag such as `v0.1.0`
 * @param {string} params.baseUrl Public base URL such as `https://downloads.easydatabase.app`
 * @param {string} [params.pubDate] RFC 3339 timestamp
 * @param {string} [params.notes] Release notes text
 * @param {Record<string, Array<{ fileName: string; signature: string }>>} params.entries
 */
export function buildUpdaterManifest({ tag, baseUrl, pubDate, notes, entries }) {
  const cleanTag = String(tag || "").trim();
  if (!cleanTag) {
    throw new Error("Release tag is required.");
  }
  const version = cleanTag.replace(/^v/, "");
  if (!version) {
    throw new Error(`Invalid release tag: ${cleanTag}`);
  }
  const cleanBaseUrl = trimSlash(String(baseUrl || "").trim());
  if (!cleanBaseUrl) {
    throw new Error("DOWNLOADS_BASE_URL is required.");
  }

  const platforms = {};

  for (const spec of UPDATER_PLATFORM_SPECS) {
    const dirEntries = entries?.[spec.dir] ?? [];
    const match = findMatchingArtifact(dirEntries, spec.patterns);
    if (!match) {
      if (spec.required) {
        throw new Error(`Missing updater artifact for ${spec.key} in ${spec.dir}.`);
      }
      continue;
    }
    const signature = String(match.signature || "").trim();
    if (!signature) {
      throw new Error(`Empty signature for ${spec.key} (${match.fileName}).`);
    }
    platforms[spec.key] = {
      signature,
      url: `${cleanBaseUrl}/releases/${encodeURIComponent(cleanTag)}/updater/${spec.dir}/${encodeURIComponent(match.fileName)}`,
    };
  }

  const windowsDefault =
    platforms["windows-x86_64-msi"] ?? platforms["windows-x86_64-nsis"];
  if (!windowsDefault) {
    throw new Error("Missing Windows updater artifact (.msi or -setup.exe) in windows-x86_64.");
  }
  platforms["windows-x86_64"] = { ...windowsDefault };

  return {
    version,
    notes: notes?.trim() || `EasyDatabase ${cleanTag}`,
    pub_date: pubDate || new Date().toISOString(),
    platforms,
  };
}

export function loadEntriesFromDir(rootDir) {
  const entries = {};
  if (!fs.existsSync(rootDir)) {
    throw new Error(`Updater signature directory does not exist: ${rootDir}`);
  }
  for (const dirent of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const platformDir = path.join(rootDir, dirent.name);
    const list = [];
    for (const file of fs.readdirSync(platformDir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".sig")) continue;
      const artifactName = file.name.slice(0, -4);
      const signature = fs.readFileSync(path.join(platformDir, file.name), "utf8").trim();
      list.push({ fileName: artifactName, signature });
    }
    entries[dirent.name] = list;
  }
  return entries;
}

function parseCliArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith("--") || value === undefined) {
      throw new Error(`Invalid CLI arguments near: ${key ?? ""}`);
    }
    parsed[key.slice(2)] = value;
  }
  return parsed;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  const entries = loadEntriesFromDir(args["sigs-dir"] || "");
  const manifest = buildUpdaterManifest({
    tag: args.tag,
    baseUrl: args["base-url"],
    pubDate: args["pub-date"],
    notes: args.notes,
    entries,
  });
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, json, "utf8");
  } else {
    process.stdout.write(json);
  }
}
