import type { Options } from "@wdio/types";
import * as path from "path";

// Locate the compiled easydatabase debug binary on macOS
const appPath = path.join(
  process.cwd(),
  "src-tauri",
  "target",
  "debug",
  "easydatabase"
);

export const config: Options.Testrunner = {
  runner: "local",
  autoCompileOpts: {
    autoCompile: true,
    tsNodeOpts: {
      transpileOnly: true,
      project: "tsconfig.json"
    }
  },
  specs: ["./test/e2e/specs/**/*.spec.ts"],
  exclude: [],
  maxInstances: 1,
  capabilities: [
    {
      maxInstances: 1,
      browserName: "tauri",
      // WebdriverIO Tauri options configuration
      "tauri:options": {
        application: appPath
      }
    } as any
  ],
  logLevel: "info",
  bail: 0,
  waitforTimeout: 10000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 3,
  services: [
    [
      "tauri",
      {
        driverProvider: "embedded",
        appBinaryPath: appPath
      }
    ]
  ],
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: {
    ui: "bdd",
    timeout: 60000
  }
};
