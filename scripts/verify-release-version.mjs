import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function extractCargoPackageVersion(cargoTomlText) {
  const lines = cargoTomlText.split(/\r?\n/);
  let inPackageSection = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("[")) {
      inPackageSection = line === "[package]";
      continue;
    }
    if (!inPackageSection) continue;
    const match = line.match(/^version\s*=\s*"([^"]+)"/);
    if (match) return match[1].trim();
  }
  throw new Error("Could not find [package] version in Cargo.toml.");
}

export function verifyReleaseVersion({ tag, rootDir }) {
  const cleanTag = String(tag || "").trim();
  const expected = cleanTag.replace(/^v/, "");
  if (!expected || expected === cleanTag) {
    throw new Error(`Release tag must start with 'v' (got '${cleanTag}').`);
  }

  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(rootDir, "package.json"), "utf8")
  );
  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(rootDir, "src-tauri", "tauri.conf.json"), "utf8")
  );
  const cargoToml = fs.readFileSync(
    path.join(rootDir, "src-tauri", "Cargo.toml"),
    "utf8"
  );
  const cargoVersion = extractCargoPackageVersion(cargoToml);

  const mismatches = [];
  if (pkgJson.version !== expected) {
    mismatches.push(`package.json (${pkgJson.version})`);
  }
  if (tauriConf.version !== expected) {
    mismatches.push(`src-tauri/tauri.conf.json (${tauriConf.version})`);
  }
  if (cargoVersion !== expected) {
    mismatches.push(`src-tauri/Cargo.toml (${cargoVersion})`);
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Tag ${cleanTag} expects version ${expected}, but found mismatches in: ${mismatches.join(", ")}`
    );
  }

  return expected;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const tag = process.argv[2];
  const rootDir = process.argv[3] || process.cwd();
  const verified = verifyReleaseVersion({ tag, rootDir });
  console.log(`Verified release version ${verified} for tag ${tag}.`);
}
