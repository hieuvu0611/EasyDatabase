import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { moveTab, togglePin, nextActiveId } from "../../shared/ui/tabs/tabOps";
import { nextQueryTitle } from "./queryTabTitle";
import type { QueryTab } from "./QueryTabsBar";

interface Params {
  tabsRef: MutableRefObject<QueryTab[]>;
  activeTabIdRef: MutableRefObject<string>;
  setTabs: Dispatch<SetStateAction<QueryTab[]>>;
  setActiveTabId: Dispatch<SetStateAction<string>>;
  flushActiveTabFromEditor: () => void;
}

/** Tab strip actions (add/close/move/pin/duplicate/select/rename). Refs stay the source of truth. */
export function useTabHandlers({ tabsRef, activeTabIdRef, setTabs, setActiveTabId, flushActiveTabFromEditor }: Params) {
  const handleAddTab = useCallback(() => {
    flushActiveTabFromEditor();
    const newId = `tab-${Date.now()}`;
    const nextTabs = [...tabsRef.current, { id: newId, title: nextQueryTitle(tabsRef.current), query: "", isModified: false }];
    tabsRef.current = nextTabs;
    activeTabIdRef.current = newId;
    setTabs(nextTabs);
    setActiveTabId(newId);
  }, [flushActiveTabFromEditor, tabsRef, activeTabIdRef, setTabs, setActiveTabId]);

  const handleCloseTabs = useCallback((ids: string[]) => {
    flushActiveTabFromEditor();
    const prev = tabsRef.current;
    const remaining = prev.filter((t) => !ids.includes(t.id));
    // A console always keeps one tab; closing everything leaves a fresh empty one.
    if (remaining.length === 0) {
      const fresh = { id: `tab-${Date.now()}`, title: "Query 1", query: "", isModified: false };
      tabsRef.current = [fresh];
      activeTabIdRef.current = fresh.id;
      setTabs([fresh]);
      setActiveTabId(fresh.id);
      return;
    }
    const nextId = nextActiveId(prev, activeTabIdRef.current, ids) ?? remaining[0].id;
    tabsRef.current = remaining;
    activeTabIdRef.current = nextId;
    setTabs(remaining);
    setActiveTabId(nextId);
  }, [flushActiveTabFromEditor, tabsRef, activeTabIdRef, setTabs, setActiveTabId]);

  const handleMoveTab = useCallback((fromId: string, toId: string) => {
    const nextTabs = moveTab(tabsRef.current, fromId, toId);
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, [tabsRef, setTabs]);

  const handleTogglePin = useCallback((id: string) => {
    const nextTabs = togglePin(tabsRef.current, id);
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, [tabsRef, setTabs]);

  const handleDuplicateTab = useCallback((id: string) => {
    flushActiveTabFromEditor();
    const source = tabsRef.current.find((t) => t.id === id);
    if (!source) return;
    const copy = { ...source, id: `tab-${Date.now()}`, title: `${source.title} (copy)`, pinned: false };
    const idx = tabsRef.current.findIndex((t) => t.id === id);
    const nextTabs = [...tabsRef.current.slice(0, idx + 1), copy, ...tabsRef.current.slice(idx + 1)];
    tabsRef.current = nextTabs;
    activeTabIdRef.current = copy.id;
    setTabs(nextTabs);
    setActiveTabId(copy.id);
  }, [flushActiveTabFromEditor, tabsRef, activeTabIdRef, setTabs, setActiveTabId]);

  const handleSelectTab = useCallback((id: string) => {
    if (id === activeTabIdRef.current) return;
    flushActiveTabFromEditor();
    activeTabIdRef.current = id;
    setActiveTabId(id);
  }, [flushActiveTabFromEditor, activeTabIdRef, setActiveTabId]);

  const handleRenameTab = useCallback((id: string, title: string) => {
    const nextTabs = tabsRef.current.map((t) => (t.id === id ? { ...t, title } : t));
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, [tabsRef, setTabs]);

  return {
    handleAddTab, handleCloseTabs, handleMoveTab, handleTogglePin,
    handleDuplicateTab, handleSelectTab, handleRenameTab,
  };
}
