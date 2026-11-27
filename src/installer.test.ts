// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

describe("Unix installer", () => {
  let directory = "";

  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  function runInstaller(
    os: "Linux" | "Darwin",
    sudoFails = false,
    copyFails = false,
    moveFails = false,
    downloadsBaseUrl = ""
  ) {
    directory = mkdtempSync(join(tmpdir(), "ed-installer-test-"));
    const stub = (name: string, body: string) =>
      writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("uname", `if [ "$1" = "-s" ]; then echo ${os}; else echo ${os === "Linux" ? "x86_64" : "arm64"}; fi`);
    stub("dpkg", "exit 0");
    stub("apt-get", "exit 0");
    stub("sudo", sudoFails ? 'if [ "$1" = "dpkg" ]; then exit 1; fi; if [ "$1" = "apt-get" ] && [ "$2" = "install" ] && [ "$3" = "-f" ]; then exit 0; fi; exit 1' : "exit 0");
    stub("curl", `
      case "$*" in
        *api.github.com*|*downloads.easydatabase.app/latest.json*) printf '%s\\n' '{"assets":[{"browser_download_url":"https://example.test/EasyDatabase_0.1.0_${os === "Linux" ? "amd64.deb" : "aarch64.dmg"}"}]}' ;;
        *) while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; : > "$1"; break; fi; shift; done ;;
      esac`);
    if (os === "Darwin") {
      mkdirSync(join(directory, "Applications"));
      mkdirSync(join(directory, "Applications", "EasyDatabase.app"));
      writeFileSync(join(directory, "Applications", "EasyDatabase.app", "old"), "existing app");
      stub("hdiutil", 'while [ "$#" -gt 0 ]; do if [ "$1" = -mountpoint ]; then shift; mkdir -p "$1/EasyDatabase.app"; break; fi; shift; done');
      stub("cp", copyFails ? "exit 1" : 'exec /bin/cp "$@"');
      stub("mv", moveFails ? 'case "$1" in */new.app) exit 1 ;; esac; exec /bin/mv "$@"' : 'exec /bin/mv "$@"');
      stub("rm", 'case "$*" in *"/Applications/"*) : > "$INSTALLER_TEST_DELETE_MARKER" ;; esac');
      stub("xattr", ': > "$INSTALLER_TEST_MARKER"');
    }
    return spawnSync("sh", [resolve("scripts/install.sh")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, EASYDATABASE_VERSION: "latest", EASYDATABASE_DOWNLOADS_BASE_URL: downloadsBaseUrl, EASYDATABASE_MAC_INSTALL_DIR: join(directory, "Applications"), INSTALLER_TEST_MARKER: join(directory, "quarantine-removed"), INSTALLER_TEST_DELETE_MARKER: join(directory, "existing-app-removed") },
    });
  }

  it("does not report success if installing the Debian package fails", () => {
    const result = runInstaller("Linux", true);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Installed. Launch EasyDatabase");
  });

  it("installs a matching Debian release when the package manager succeeds", () => {
    const result = runInstaller("Linux");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Installed. Launch EasyDatabase");
  });

  it("does not remove macOS quarantine attributes automatically", () => {
    const result = runInstaller("Darwin");
    expect(result.status).toBe(0);
    expect(existsSync(join(directory, "quarantine-removed"))).toBe(false);
  });

  it("does not remove an existing macOS app when copying the replacement fails", () => {
    const result = runInstaller("Darwin", false, true);
    expect(result.status).not.toBe(0);
    expect(readFileSync(join(directory, "Applications", "EasyDatabase.app", "old"), "utf8")).toBe("existing app");
  });

  it("restores the existing macOS app if the final replacement fails", () => {
    const result = runInstaller("Darwin", false, false, true);
    expect(result.status).not.toBe(0);
    expect(readFileSync(join(directory, "Applications", "EasyDatabase.app", "old"), "utf8")).toBe("existing app");
  });

  it("uses the downloads mirror latest.json when EASYDATABASE_DOWNLOADS_BASE_URL is set", () => {
    const result = runInstaller("Linux", false, false, false, "https://downloads.easydatabase.app/");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Installed. Launch EasyDatabase");
  });
});
