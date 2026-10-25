import { useState } from "react";
import {
  Alert, Card, CodeBlock, ConfirmDialog, Drawer, EmptyState, JobRow, KeyValueList, ListRow, Menu, Modal,
  PanelHeader, Pagination, Popover, Sidebar, SidebarItem, SplitView, StatusBar, Surface, TabBar, Toast,
  Toolbar, WindowFrame, Button, IconButton, Divider,
} from "./index";

const TABS = [
  { id: "t1", kind: "table" as const, title: "users", status: "ok" as const, env: "production" as const },
  { id: "t2", kind: "sql-console" as const, title: "Console", dirty: true },
];

/** Dev-only sample content: not user-facing, so it is not routed through i18n. */
export function DsGalleryLayouts() {
  const [tab, setTab] = useState("t1");
  const [page, setPage] = useState(1);
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Alerts" className="grid max-w-2xl gap-2">
        <Alert tone="info" title="Heads up">Informational message.</Alert>
        <Alert tone="success" title="Saved" />
        <Alert tone="warning" title="Potential data loss">This replaces existing rows.</Alert>
        <Alert tone="destructive" title="Execution error" details="ERROR: relation does not exist">Query failed.</Alert>
        <Toast tone="success" title="Connected" description="Postgres, local" action={{ label: "Undo" }} />
      </section>
      <section aria-label="Surfaces" className="grid max-w-2xl gap-3">
        <Card title="Card" subtitle="Subtitle" icon="database">Body</Card>
        <Surface level={2} padding={12}>Surface level 2</Surface>
        <EmptyState icon="table" title="No rows" description="Run a query to see results." size="inline" actions={<Button>Run</Button>} />
        <JobRow title="Backup users" subtitle="Local" status="running" progress={40} />
        <KeyValueList data={{ engine: "postgres", rows: 120, nullable: false }} />
        <CodeBlock language="sql" code={"SELECT *\nFROM users\nWHERE id = 1;"} lineNumbers />
        <Pagination page={page} pageSize={50} total={420} onPageChange={setPage} timing="12 ms" />
      </section>
      <section aria-label="Navigation" className="grid max-w-2xl gap-3">
        <ListRow label="public" leading="folder" expanded badges={<span>3</span>} contextMenu={[{ label: "Refresh", icon: "refresh" }]} />
        <ListRow label="users" leading="table" depth={1} selected />
        <ListRow label="orders" leading="table" depth={1} warning="Connection lost" />
        <Menu items={[{ heading: "Actions" }, { label: "Rename", icon: "pencil" }, { separator: true }, { label: "Delete", icon: "trash", danger: true }]} label="Row actions" />
        <Popover title="Columns"><div>Popover content</div></Popover>
        <TabBar tabs={TABS} activeId={tab} onSelect={setTab} />
        <PanelHeader title="Results" icon="table" actions={[{ icon: "download", label: "Export" }, { icon: "refresh", label: "Reload" }, { icon: "filter", label: "Filter" }, { icon: "columns", label: "Columns" }]} maxActions={2} />
        <Toolbar label="Main toolbar"><Toolbar.Group><IconButton icon="play" label="Run" /></Toolbar.Group><Toolbar.Grow /><Divider vertical /><IconButton icon="settings" label="Settings" /></Toolbar>
        <StatusBar connection="local" env="development" engine="postgres" path="public.users" rows={120} />
      </section>
      <section aria-label="Layout" className="max-w-3xl">
        <WindowFrame title="EasyDatabase" height={200}>
          <SplitView start={<Sidebar label="Explorer"><SidebarItem icon="database" label="local" current /><SidebarItem icon="terminal" label="Console" /></Sidebar>} startWidth={160}>
            <div className="p-3">Workspace</div>
          </SplitView>
        </WindowFrame>
      </section>
      <section aria-label="Dialogs" className="grid max-w-2xl gap-3">
        <Modal inline open title="Modal" subtitle="Inline preview" icon="database" footer={<Button variant="primary">Save</Button>}>Modal body</Modal>
        <ConfirmDialog inline open title="Delete table" confirmLabel="Delete" confirmText="users" impact={[{ label: "Rows", value: 120, tone: "destructive" }]} onConfirm={() => {}} onCancel={() => {}}>This cannot be undone.</ConfirmDialog>
        <Drawer inline open title="Drawer" onClose={() => {}}>Drawer body</Drawer>
      </section>
    </div>
  );
}
