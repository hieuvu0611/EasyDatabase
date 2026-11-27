// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildUpdaterManifest,
  loadEntriesFromDir,
} from "../scripts/build-updater-manifest.mjs";
import {
  extractCargoPackageVersion,
  verifyReleaseVersion,
} from "../scripts/verify-release-version.mjs";

describe("buildUpdaterManifest", () => {
  let tempDir = "";

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  const sampleEntries = {
    "darwin-aarch64": [
      { fileName: "EasyDatabase.app.tar.gz", signature: "sig-arm64" },
    ],
    "darwin-x86_64": [
      { fileName: "EasyDatabase.app.tar.gz", signature: "sig-x64" },
    ],
    "linux-x86_64": [
      { fileName: "EasyDatabase_0.1.0_amd64.AppImage", signature: "sig-linux" },
    ],
    "windows-x86_64": [
      { fileName: "EasyDatabase_0.1.0_x64_en-US.msi", signature: "sig-win-msi" },
      { fileName: "EasyDatabase_0.1.0_x64-setup.exe", signature: "sig-win-nsis" },
    ],
  };

  it("builds distinct macOS urls and Windows msi/nsis/default entries", () => {
    const manifest = buildUpdaterManifest({
      tag: "v0.1.0",
      baseUrl: "https://downloads.easydatabase.app/",
      pubDate: "2026-11-25T10:00:00Z",
      notes: "Bug fixes",
      entries: sampleEntries,
    });

    expect(manifest.version).toBe("0.1.0");
    expect(manifest.notes).toBe("Bug fixes");
    expect(manifest.pub_date).toBe("2026-11-25T10:00:00Z");
    expect(manifest.platforms["darwin-aarch64"]).toEqual({
      signature: "sig-arm64",
      url: "https://downloads.easydatabase.app/releases/v0.1.0/updater/darwin-aarch64/EasyDatabase.app.tar.gz",
    });
    expect(manifest.platforms["darwin-x86_64"]).toEqual({
      signature: "sig-x64",
      url: "https://downloads.easydatabase.app/releases/v0.1.0/updater/darwin-x86_64/EasyDatabase.app.tar.gz",
    });
    expect(manifest.platforms["linux-x86_64"]).toEqual({
      signature: "sig-linux",
      url: "https://downloads.easydatabase.app/releases/v0.1.0/updater/linux-x86_64/EasyDatabase_0.1.0_amd64.AppImage",
    });
    expect(manifest.platforms["windows-x86_64-msi"].signature).toBe("sig-win-msi");
    expect(manifest.platforms["windows-x86_64-nsis"].signature).toBe("sig-win-nsis");
    expect(manifest.platforms["windows-x86_64"]).toEqual(
      manifest.platforms["windows-x86_64-msi"]
    );
  });

  it("loads .sig files from staged platform folders", () => {
    tempDir = mkdtempSync(join(tmpdir(), "ed-updater-sigs-"));
    for (const [dir, list] of Object.entries(sampleEntries)) {
      mkdirSync(join(tempDir, dir), { recursive: true });
      for (const item of list) {
        writeFileSync(join(tempDir, dir, `${item.fileName}.sig`), `${item.signature}\n`);
      }
    }
    const loaded = loadEntriesFromDir(tempDir);
    const manifest = buildUpdaterManifest({
      tag: "v0.1.0",
      baseUrl: "https://downloads.easydatabase.app",
      entries: loaded,
    });
    expect(Object.keys(manifest.platforms)).toEqual([
      "darwin-aarch64",
      "darwin-x86_64",
      "linux-x86_64",
      "windows-x86_64-msi",
      "windows-x86_64-nsis",
      "windows-x86_64",
    ]);
  });

  it("rejects missing required platforms or empty signatures", () => {
    expect(() =>
      buildUpdaterManifest({
        tag: "v0.1.0",
        baseUrl: "https://downloads.easydatabase.app",
        entries: { ...sampleEntries, "linux-x86_64": [] },
      })
    ).toThrow(/linux-x86_64/);

    expect(() =>
      buildUpdaterManifest({
        tag: "v0.1.0",
        baseUrl: "https://downloads.easydatabase.app",
        entries: {
          ...sampleEntries,
          "darwin-aarch64": [{ fileName: "EasyDatabase.app.tar.gz", signature: "   " }],
        },
      })
    ).toThrow(/Empty signature/);
  });
});

describe("verifyReleaseVersion", () => {
  let tempDir = "";

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("verifies matching repository versions", () => {
    const pkg = JSON.parse(
      readFileSync(resolve("package.json"), "utf8")
    ) as { version: string };
    expect(
      verifyReleaseVersion({
        tag: `v${pkg.version}`,
        rootDir: resolve("."),
      })
    ).toBe(pkg.version);
  });

  it("ignores dependency versions outside [package] in Cargo.toml and reports mismatches", () => {
    const cargoVersion = extractCargoPackageVersion(
      '[dependencies]\nserde = { version = "1" }\n[package]\nname = "app"\nversion = "0.2.0"\n'
    );
    expect(cargoVersion).toBe("0.2.0");

    tempDir = mkdtempSync(join(tmpdir(), "ed-ver-test-"));
    mkdirSync(join(tempDir, "src-tauri"), { recursive: true });
    writeFileSync(join(tempDir, "package.json"), JSON.stringify({ version: "0.2.0" }));
    writeFileSync(
      join(tempDir, "src-tauri", "tauri.conf.json"),
      JSON.stringify({ version: "0.1.0" })
    );
    writeFileSync(
      join(tempDir, "src-tauri", "Cargo.toml"),
      '[package]\nname = "easydatabase"\nversion = "0.2.0"\n'
    );

    expect(() =>
      verifyReleaseVersion({ tag: "v0.2.0", rootDir: tempDir })
    ).toThrow(/tauri\.conf\.json/);
  });
});
