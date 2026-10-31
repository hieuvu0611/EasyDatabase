import { describe, it, expect } from "vitest";
import { parseConnectionUri } from "./uriParser";
import { sslFromUri } from "./uriSsl";

const fromUri = (uri: string) => {
  const parsed = parseConnectionUri(uri);
  if (!parsed) throw new Error(`unparseable: ${uri}`);
  return sslFromUri(parsed);
};

describe("sslFromUri", () => {
  it("maps PostgreSQL sslmode and certificate paths", () => {
    const r = fromUri(
      "postgresql://u:p@db:5432/app?sslmode=verify-full&sslrootcert=%2Fca.pem&sslcert=%2Fc.pem&sslkey=%2Fk.pem"
    );
    expect(r.ssl).toEqual({
      enabled: true,
      mode: "verify-full",
      ca_cert_path: "/ca.pem",
      client_cert_path: "/c.pem",
      client_key_path: "/k.pem",
      skip_verify: false,
    });
    expect(r.ignored).toEqual([]);
  });

  it("maps MySQL ssl-mode names case-insensitively", () => {
    expect(fromUri("mysql://u:p@db/app?ssl-mode=REQUIRED").ssl?.mode).toBe("require");
    expect(fromUri("mysql://u:p@db/app?ssl-mode=verify_identity").ssl?.mode).toBe("verify-full");
    expect(fromUri("mysql://u:p@db/app?sslmode=VERIFY_CA&ssl-ca=%2Fca.pem").ssl).toMatchObject({
      enabled: true,
      mode: "verify-ca",
      ca_cert_path: "/ca.pem",
    });
  });

  it("turns sslmode=disable into an explicit disabled config", () => {
    expect(fromUri("postgres://u@db/app?sslmode=disable").ssl).toEqual({
      enabled: false,
      mode: "disable",
      skip_verify: false,
    });
  });

  it("defaults to prefer when only certificate paths are given", () => {
    expect(fromUri("postgres://u@db/app?sslrootcert=%2Fca.pem").ssl).toMatchObject({
      enabled: true,
      mode: "prefer",
      ca_cert_path: "/ca.pem",
    });
  });

  it("reports options it cannot represent instead of dropping them silently", () => {
    const r = fromUri("postgres://u@db/app?sslmode=allow&application_name=x&connect_timeout=5");
    expect(r.ssl).toBeUndefined();
    expect(r.ignored).toEqual(["sslmode=allow", "application_name", "connect_timeout"]);
  });

  it("keeps SSL unset when the URL says nothing about it", () => {
    expect(fromUri("postgres://u:p@db:5432/app")).toEqual({ ignored: [] });
  });

  it("requests TLS for rediss:// so the backend can refuse it explicitly", () => {
    expect(fromUri("rediss://:pw@cache:6380/0").ssl).toMatchObject({ enabled: true, mode: "require" });
    expect(fromUri("redis://:pw@cache:6379/0")).toEqual({ ignored: [] });
  });

  it("maps the boolean ssl=true|false switch, letting an explicit sslmode win", () => {
    expect(fromUri("postgres://u@db/app?ssl=true").ssl?.mode).toBe("require");
    expect(fromUri("mysql://u@db/app?ssl=false").ssl?.mode).toBe("disable");
    expect(fromUri("postgres://u@db/app?sslmode=verify-full&ssl=true").ssl?.mode).toBe("verify-full");
    expect(fromUri("postgres://u@db/app?ssl=maybe").ignored).toEqual(["ssl=maybe"]);
  });

  it("never reports MongoDB options as ignored, since the whole URL is kept", () => {
    expect(fromUri("mongodb+srv://u:p@c.x.net/db?retryWrites=true&w=majority&tls=true")).toEqual({ ignored: [] });
  });

  it("ignores every query option for Redis", () => {
    expect(fromUri("redis://cache:6379/0?timeout=5").ignored).toEqual(["timeout"]);
  });
});
