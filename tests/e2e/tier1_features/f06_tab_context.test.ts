import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import type { DbType } from "../../../src/shared/types";

interface WorkspaceTab {
  id: string;
  connectionId: string;
  dbType: DbType;
  database: string;
  schema?: string;
  objectName: string;
  subView: "data" | "structure" | "ddl" | "indexes";
  title: string;
}

class TabContextManager {
  tabs: WorkspaceTab[] = [];
  activeTabId: string | null = null;
  activeConnectionId: string | null = null;

  openTab(tab: WorkspaceTab): void {
    const existing = this.tabs.find((t) => t.id === tab.id);
    if (!existing) {
      this.tabs.push(tab);
    }
    this.setActiveTab(tab.id);
  }

  setActiveTab(tabId: string): void {
    this.activeTabId = tabId;
    const current = this.tabs.find((t) => t.id === tabId);
    if (current) {
      this.activeConnectionId = current.connectionId;
    }
  }

  closeTab(tabId: string): void {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    this.tabs.splice(idx, 1);
    if (this.activeTabId === tabId) {
      if (this.tabs.length > 0) {
        const nextIdx = Math.min(idx, this.tabs.length - 1);
        this.setActiveTab(this.tabs[nextIdx].id);
      } else {
        this.activeTabId = null;
        this.activeConnectionId = null;
      }
    }
  }

  setSubView(tabId: string, subView: WorkspaceTab["subView"]): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (tab) {
      tab.subView = subView;
    }
  }
}

describe("Tier 1 - F6: Tab Context Sync & Object Scope", () => {
  it("F6-01: Verifies opening a new tab synchronizes activeConnectionId", () => {
    const mgr = new TabContextManager();
    mgr.openTab({
      id: "tab-users",
      connectionId: "conn-pg-1",
      dbType: "postgres",
      database: "store",
      schema: "public",
      objectName: "users",
      subView: "data",
      title: "users (store)",
    });

    expect(mgr.activeTabId).toBe("tab-users");
    expect(mgr.activeConnectionId).toBe("conn-pg-1");
  });

  it("F6-02: Verifies switching between tabs updates activeConnectionId to match the active tab", () => {
    const mgr = new TabContextManager();
    mgr.openTab({
      id: "tab-1",
      connectionId: "conn-pg-1",
      dbType: "postgres",
      database: "store",
      objectName: "users",
      subView: "data",
      title: "users",
    });
    mgr.openTab({
      id: "tab-2",
      connectionId: "conn-mongo-1",
      dbType: "mongodb",
      database: "analytics",
      objectName: "events",
      subView: "data",
      title: "events",
    });

    expect(mgr.activeConnectionId).toBe("conn-mongo-1");

    mgr.setActiveTab("tab-1");
    expect(mgr.activeConnectionId).toBe("conn-pg-1");
  });

  it("F6-03: Verifies subView state is scoped per tab without cross-contamination", () => {
    const mgr = new TabContextManager();
    mgr.openTab({
      id: "tab-1",
      connectionId: "conn-pg-1",
      dbType: "postgres",
      database: "store",
      objectName: "users",
      subView: "data",
      title: "users",
    });
    mgr.openTab({
      id: "tab-2",
      connectionId: "conn-pg-1",
      dbType: "postgres",
      database: "store",
      objectName: "orders",
      subView: "data",
      title: "orders",
    });

    // Change subView of tab-1 to 'structure'
    mgr.setSubView("tab-1", "structure");

    const tab1 = mgr.tabs.find((t) => t.id === "tab-1");
    const tab2 = mgr.tabs.find((t) => t.id === "tab-2");

    expect(tab1?.subView).toBe("structure");
    expect(tab2?.subView).toBe("data"); // Unaffected!
  });

  it("F6-04: Verifies closing the active tab activates the adjacent tab", () => {
    const mgr = new TabContextManager();
    mgr.openTab({
      id: "tab-a",
      connectionId: "conn-1",
      dbType: "postgres",
      database: "db1",
      objectName: "t1",
      subView: "data",
      title: "t1",
    });
    mgr.openTab({
      id: "tab-b",
      connectionId: "conn-2",
      dbType: "mysql",
      database: "db2",
      objectName: "t2",
      subView: "data",
      title: "t2",
    });

    expect(mgr.activeTabId).toBe("tab-b");
    mgr.closeTab("tab-b");

    expect(mgr.activeTabId).toBe("tab-a");
    expect(mgr.activeConnectionId).toBe("conn-1");
  });

  it("F6-05: Verifies closing the last tab clears activeTabId and activeConnectionId", () => {
    const mgr = new TabContextManager();
    mgr.openTab({
      id: "tab-only",
      connectionId: "conn-1",
      dbType: "redis",
      database: "0",
      objectName: "keys",
      subView: "data",
      title: "keys",
    });

    mgr.closeTab("tab-only");
    expect(mgr.activeTabId).toBeNull();
    expect(mgr.activeConnectionId).toBeNull();
  });
});
