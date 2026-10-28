import { describe, it, expect } from "vitest";
import { connectionHostLabel } from "./connectionLabel";

const base = { host: "", port: 0, connection_string: "" };

describe("connectionHostLabel", () => {
  it("shows host:port for host-based connections", () => {
    expect(connectionHostLabel({ ...base, host: "db.local", port: 5432 })).toBe("db.local:5432");
  });
  it("never exposes credentials from a connection string, even with @ in the password", () => {
    const label = connectionHostLabel({ ...base, connection_string: "mongodb://admin:p@ss@cluster0.example.net:27017/app?retryWrites=true" });
    expect(label).toBe("cluster0.example.net:27017");
    expect(label).not.toContain("ss");
  });
  it("handles connection strings without credentials and falls back to localhost", () => {
    expect(connectionHostLabel({ ...base, connection_string: "mongodb+srv://cluster0.example.net/?x=1" })).toBe("cluster0.example.net");
    expect(connectionHostLabel(base)).toBe("localhost");
  });
  it("uses host fields when the connection string is stored securely", () => {
    expect(connectionHostLabel({ host: "db.local", port: 27017, connection_string: "KEYCHAIN_STORED" })).toBe("db.local:27017");
  });
});
