// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

describe("Unix installer", () => {
  let directory = "";
  const readOnlyDirs: string[] = [];

  afterEach(() => {
    for (const dir of readOnlyDirs.splice(0)) {
      if (existsSync(dir)) chmodSync(dir, 0o755);
    }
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
    stub("id", "echo 1000");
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

  it("falls back to AppImage on Linux when dpkg exists without apt-get", () => {
    directory = mkdtempSync(join(tmpdir(), "ed-installer-fallback-"));
    const restrictedBin = join(directory, "bin");
    const homeDir = join(directory, "home");
    mkdirSync(restrictedBin);
    mkdirSync(homeDir);

    for (const tool of ["sh", "grep", "sed", "head", "mktemp", "rm", "basename", "mkdir", "cp", "chmod", "id"]) {
      const source = ["/bin", "/usr/bin"].map((dir) => join(dir, tool)).find((candidate) => existsSync(candidate));
      if (source) symlinkSync(source, join(restrictedBin, tool));
    }

    const stub = (name: string, body: string) =>
      writeFileSync(join(restrictedBin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("uname", 'if [ "$1" = "-s" ]; then echo Linux; else echo x86_64; fi');
    stub("dpkg", "exit 0");
    stub("curl", `
      case "$*" in
        *api.github.com*|*latest.json*) printf '%s\\n' '{"assets":[{"browser_download_url":"https://example.test/EasyDatabase_0.1.0_amd64.deb"},{"browser_download_url":"https://example.test/EasyDatabase_0.1.0_amd64.AppImage"}]}' ;;
        *) while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; printf 'appimage' > "$1"; break; fi; shift; done ;;
      esac`);

    const result = spawnSync("sh", [resolve("scripts/install.sh")], {
      encoding: "utf8",
      env: { ...process.env, PATH: restrictedBin, HOME: homeDir, TMPDIR: directory, EASYDATABASE_VERSION: "latest", EASYDATABASE_DOWNLOADS_BASE_URL: "" },
    });

    const installed = join(homeDir, ".local", "bin", "easydatabase.AppImage");
    expect(result.status).toBe(0);
    expect(existsSync(installed)).toBe(true);
    expect(statSync(installed).mode & 0o111).not.toBe(0);
    expect(result.stdout).toContain(installed);
  });

  it("makes the temp dir 0755 and downloaded .deb 0644 before running apt-get", () => {
    directory = mkdtempSync(join(tmpdir(), "ed-installer-perms-"));
    const stub = (name: string, body: string) =>
      writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("uname", 'if [ "$1" = "-s" ]; then echo Linux; else echo x86_64; fi');
    stub("dpkg", "exit 0");
    stub("apt-get", "exit 0");
    stub("id", "echo 1000");
    stub("curl", `
      case "$*" in
        *api.github.com*|*latest.json*) printf '%s\\n' '{"assets":[{"browser_download_url":"https://example.test/EasyDatabase_0.1.0_amd64.deb"}]}' ;;
        *) while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; printf 'deb' > "$1"; break; fi; shift; done ;;
      esac`);
    stub("sudo", `
      if [ "$1" != "apt-get" ] || [ "$2" != "install" ] || [ "$3" != "-y" ]; then
        echo "unexpected sudo args: $*" >&2
        exit 1
      fi
      FILE="$4"
      DIR="$(dirname "$FILE")"
      mode_of() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
      DIR_MODE="$(mode_of "$DIR")"
      FILE_MODE="$(mode_of "$FILE")"
      if [ "$DIR_MODE" != "755" ] || [ "$FILE_MODE" != "644" ]; then
        echo "bad modes dir=$DIR_MODE file=$FILE_MODE" >&2
        exit 1
      fi
      exit 0`);

    const result = spawnSync("sh", [resolve("scripts/install.sh")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, EASYDATABASE_VERSION: "latest", EASYDATABASE_DOWNLOADS_BASE_URL: "" },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Installed. Launch EasyDatabase");
  });

  it("installs a .deb directly without sudo when running as root", () => {
    directory = mkdtempSync(join(tmpdir(), "ed-installer-root-"));
    const aptMarker = join(directory, "apt-called");
    const stub = (name: string, body: string) =>
      writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("uname", 'if [ "$1" = "-s" ]; then echo Linux; else echo x86_64; fi');
    stub("dpkg", "exit 0");
    stub("id", "echo 0");
    stub("sudo", 'echo "sudo should not be called as root" >&2; exit 99');
    stub("apt-get", `: > "$APT_CALLED_MARKER"\nexit 0`);
    stub("curl", `
      case "$*" in
        *api.github.com*|*latest.json*) printf '%s\\n' '{"assets":[{"browser_download_url":"https://example.test/EasyDatabase_0.1.0_amd64.deb"}]}' ;;
        *) while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; printf 'deb' > "$1"; break; fi; shift; done ;;
      esac`);

    const result = spawnSync("sh", [resolve("scripts/install.sh")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, EASYDATABASE_VERSION: "latest", EASYDATABASE_DOWNLOADS_BASE_URL: "", APT_CALLED_MARKER: aptMarker },
    });

    expect(result.status).toBe(0);
    expect(existsSync(aptMarker)).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0)(
    "fails fast with mkdir-p and EASYDATABASE_MAC_INSTALL_DIR hints when the macOS target directory is not writable",
    () => {
      directory = mkdtempSync(join(tmpdir(), "ed-installer-mac-ro-"));
      const readOnlyApps = join(directory, "ReadOnlyApps");
      const curlMarker = join(directory, "curl-called");
      mkdirSync(readOnlyApps, { mode: 0o755 });
      const stub = (name: string, body: string) =>
        writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      stub("uname", 'if [ "$1" = "-s" ]; then echo Darwin; else echo arm64; fi');
      stub("curl", `: > "$CURL_CALLED_MARKER"\nexit 1`);

      chmodSync(readOnlyApps, 0o555);
      readOnlyDirs.push(readOnlyApps);

      const result = spawnSync("sh", [resolve("scripts/install.sh")], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, EASYDATABASE_VERSION: "latest", EASYDATABASE_DOWNLOADS_BASE_URL: "", EASYDATABASE_MAC_INSTALL_DIR: readOnlyApps, CURL_CALLED_MARKER: curlMarker },
      });

      expect(result.status).not.toBe(0);
      expect(existsSync(curlMarker)).toBe(false);
      expect(result.stderr).toContain("EASYDATABASE_MAC_INSTALL_DIR");
      expect(result.stderr).toContain("export EASYDATABASE_MAC_INSTALL_DIR");
      expect(result.stderr).toContain("mkdir -p");
    }
  );

  it("fails fast with a mkdir-p hint when EASYDATABASE_MAC_INSTALL_DIR does not exist", () => {
    directory = mkdtempSync(join(tmpdir(), "ed-installer-mac-missing-"));
    const missingApps = join(directory, "MissingApps");
    const curlMarker = join(directory, "curl-called");
    const stub = (name: string, body: string) =>
      writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("uname", 'if [ "$1" = "-s" ]; then echo Darwin; else echo arm64; fi');
    stub("curl", `: > "$CURL_CALLED_MARKER"\nexit 1`);

    const result = spawnSync("sh", [resolve("scripts/install.sh")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, EASYDATABASE_VERSION: "latest", EASYDATABASE_DOWNLOADS_BASE_URL: "", EASYDATABASE_MAC_INSTALL_DIR: missingApps, CURL_CALLED_MARKER: curlMarker },
    });

    expect(result.status).not.toBe(0);
    expect(existsSync(curlMarker)).toBe(false);
    expect(result.stderr).toContain("mkdir -p");
  });
});
