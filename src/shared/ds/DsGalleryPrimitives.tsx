import { useState } from "react";
import {
  Badge, BrandIcon, Icon, Button, Checkbox, CountBadge, Divider, EngineBadge, EnvironmentBadge, FormField, IconButton,
  IconTile, Input, Kbd, KbdGroup, KeyBadge, ProgressBar, Radio, SearchField, SectionLabel,
  SegmentedControl, Select, Skeleton, Spinner, Switch, Tabs, Textarea, Tooltip, TypeChip,
} from "./index";

/** Dev-only sample content: not user-facing, so it is not routed through i18n. */
export function DsGalleryPrimitives() {
  const [seg, setSeg] = useState("a");
  const [tab, setTab] = useState("one");
  const [query, setQuery] = useState("");
  const [on, setOn] = useState(true);
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Buttons" className="flex flex-wrap items-center gap-2">
        <Button variant="primary">Primary</Button>
        <Button>Secondary</Button>
        <Button variant="borderless">Borderless</Button>
        <Button variant="destructive" icon="trash">Destructive</Button>
        <Button variant="destructive-primary">Confirm delete</Button>
        <Button loading>Loading</Button>
        <Button disabled disabledReason="Select a table first">Disabled</Button>
        <IconButton icon="settings" label="Settings" shortcut="⌘," />
        <IconButton icon="filter" label="Filter" badge={3} />
        <IconButton icon="play" label="Run" pressed />
      </section>
      <section aria-label="Icons" className="flex flex-wrap items-center gap-3">
        {["database", "table", "columns", "download", "upload", "play", "plug", "check-circle", "folder", "key", "alert", "trash", "x-circle", "sparkles", "bot", "terminal", "history", "git-fork", "search", "settings", "copy"].map((n) => (
          <span key={n} title={n}><Icon name={n} size={18} /></span>
        ))}
        {(["engine-postgres", "engine-mysql", "engine-mongo", "engine-redis", "storage-s3", "format-sql", "format-json", "format-csv", "format-prisma", "format-text", "folder", "folder-open", "folder-db"] as const).map((n) => (
          <BrandIcon key={n} name={n} label={n} />
        ))}
      </section>
      <section aria-label="Fields" className="grid max-w-xl gap-3">
        <FormField label="Host" hint="Hostname or IP" required><Input placeholder="localhost" /></FormField>
        <FormField label="Port" error="Must be a number"><Input invalid defaultValue="abc" /></FormField>
        <FormField label="Engine" optional><Select options={["postgres", "mysql", "mongo"]} defaultValue="postgres" /></FormField>
        <FormField label="Table (searchable)"><Select options={Array.from({ length: 24 }, (_, i) => `table_${i + 1}`)} defaultValue="table_3" /></FormField>
        <FormField label="Query"><Textarea mono rows={2} defaultValue="SELECT 1;" /></FormField>
        <SearchField value={query} onValueChange={setQuery} placeholder="Search tables" shortcut="⌘K" />
        <Checkbox label="Remember password" description="Stored in the keychain" defaultChecked />
        <Radio name="g" label="Local" defaultChecked />
        <Radio name="g" label="S3" />
        <Switch checked={on} onChange={setOn} label="Auto commit" aria-label="Auto commit" />
      </section>
      <section aria-label="Choices" className="grid max-w-xl gap-3">
        <SegmentedControl label="Mode" value={seg} onChange={setSeg} options={[{ value: "a", label: "All" }, { value: "b", label: "Keys" }, { value: "c", label: "Compact" }]} />
        <Tabs label="Sections" value={tab} onChange={setTab} items={[{ value: "one", label: "General" }, { value: "two", label: "AI", count: 2 }]} />
      </section>
      <section aria-label="Badges" className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">Accent</Badge>
        <Badge tone="success" dot>Online</Badge>
        <Badge tone="warning" variant="outline">Warning</Badge>
        <Badge tone="destructive" variant="solid">Error</Badge>
        <KeyBadge kind="PK" /><KeyBadge kind="FK" /><KeyBadge kind="NOT NULL" />
        <TypeChip>varchar(255)</TypeChip>
        <CountBadge count={12} /><CountBadge count={120} max={99} tone="accent" />
        <EnvironmentBadge env="development" /><EnvironmentBadge env="staging" /><EnvironmentBadge env="production" />
        <EngineBadge engine="postgres" /><EngineBadge engine="mysql" /><EngineBadge engine="mongo" /><EngineBadge engine="redis" />
        <IconTile icon="database" />
      </section>
      <section aria-label="Feedback" className="flex flex-wrap items-center gap-3">
        <Spinner label="Loading" />
        <Skeleton width={120} height={14} />
        <div className="w-48"><ProgressBar value={60} label="Backup progress" /></div>
        <Tooltip label="Run query" shortcut="⌘↵" open><Button size="sm">Hover target</Button></Tooltip>
        <Kbd>Esc</Kbd><KbdGroup keys={["⌘", "K"]} />
        <SectionLabel count={4}>Group heading</SectionLabel>
        <Divider />
      </section>
    </div>
  );
}
