import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";

interface TabItem {
  id: string;
  connectionId: string;
}

class TabBoundaryManager {
  tabs: TabItem[] = [];
  activeId: string | null = null;

  addTab(tab: TabItem) {
    const existing = this.tabs.find((t) => t.id === tab.id);
    if (existing) {
      this.activeId = existing.id;
      return;
    }
    this.tabs.push(tab);
    this.activeId = tab.id;
  }

  setActive(id: string) {
    if (this.tabs.some((t) => t.id === id)) {
      this.activeId = id;
    }
  }

  closeTab(id: string) {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    this.tabs.splice(idx, 1);
    if (this.activeId === id) {
      if (this.tabs.length > 0) {
        this.activeId = this.tabs[Math.max(0, idx - 1)].id;
      } else {
        this.activeId = null;
      }
    }
  }
}

describe("Tier 2 - F6 Boundaries: Tab Context Sync & Object Scope", () => {
  it("B6-01: Closing non-existent tab ID does not alter existing tabs or active state", () => {
    const mgr = new TabBoundaryManager();
    mgr.addTab({ id: "t1", connectionId: "c1" });
    mgr.closeTab("non-existent-id");

    expect(mgr.tabs.length).toBe(1);
    expect(mgr.activeId).toBe("t1");
  });

  it("B6-02: Setting active tab to non-existent tab ID leaves current active tab intact", () => {
    const mgr = new TabBoundaryManager();
    mgr.addTab({ id: "t1", connectionId: "c1" });
    mgr.setActive("ghost-id");

    expect(mgr.activeId).toBe("t1");
  });

  it("B6-03: Adding tab with duplicate ID focuses existing tab instead of creating duplicate", () => {
    const mgr = new TabBoundaryManager();
    mgr.addTab({ id: "t1", connectionId: "c1" });
    mgr.addTab({ id: "t2", connectionId: "c2" });
    expect(mgr.tabs.length).toBe(2);
    expect(mgr.activeId).toBe("t2");

    // Add t1 again
    mgr.addTab({ id: "t1", connectionId: "c1" });
    expect(mgr.tabs.length).toBe(2);
    expect(mgr.activeId).toBe("t1");
  });

  it("B6-04: Rapid consecutive creation and closing of 100 tabs maintains deterministic state", () => {
    const mgr = new TabBoundaryManager();
    for (let i = 0; i < 100; i++) {
      mgr.addTab({ id: `tab-${i}`, connectionId: `conn-${i % 5}` });
    }
    expect(mgr.tabs.length).toBe(100);
    expect(mgr.activeId).toBe("tab-99");

    // Close 50 tabs from middle
    for (let i = 25; i < 75; i++) {
      mgr.closeTab(`tab-${i}`);
    }
    expect(mgr.tabs.length).toBe(50);
    expect(mgr.activeId).toBe("tab-99");
  });

  it("B6-05: Closing all tabs empties the collection and sets activeId to null without error", () => {
    const mgr = new TabBoundaryManager();
    mgr.addTab({ id: "a", connectionId: "c" });
    mgr.addTab({ id: "b", connectionId: "c" });
    mgr.closeTab("a");
    mgr.closeTab("b");

    expect(mgr.tabs.length).toBe(0);
    expect(mgr.activeId).toBeNull();
  });
});
