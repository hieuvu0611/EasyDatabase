import { useMemo, useState } from "react";
import type { Settings } from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import {
  Alert,
  Button,
  Card,
  CodeBlock,
  FormField,
  Input,
  SegmentedControl,
  Switch,
  Textarea,
  useToast,
} from "../../shared/ds";
import { SettingsGroup, SettingsPage } from "./SettingsSection";
import { McpAccessControl } from "./McpAccessControl";
import { McpPermissions } from "./McpPermissions";

interface McpPrivacySectionProps {
  draft: Settings;
  setDraft: React.Dispatch<React.SetStateAction<Settings>>;
  set: <K extends keyof Settings>(key: K, val: Settings[K]) => void;
  setAi: <K extends keyof Settings["ai"]>(
    key: K,
    val: Settings["ai"][K]
  ) => void;
}

type SnippetType = "http" | "stdio";

function parseList(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function McpPrivacySection({ draft, setDraft, set, setAi }: McpPrivacySectionProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [snippetType, setSnippetType] = useState<SnippetType>("http");
  // Local text so typing a newline/comma is not swallowed by list normalisation.
  const [blacklistText, setBlacklistText] = useState(() =>
    draft.ai.context_blacklist_tables.join("\n")
  );
  const readOnly = draft.mcp_read_only;

  const snippet = useMemo(() => {
    const server =
      snippetType === "http"
        ? { url: `http://127.0.0.1:${draft.mcp_port}/mcp` }
        : { command: "nc", args: ["127.0.0.1", String(draft.mcp_port)] };
    return JSON.stringify({ mcpServers: { easydatabase: server } }, null, 2);
  }, [snippetType, draft.mcp_port]);

  const copySnippet = () => {
    void navigator.clipboard.writeText(snippet);
    toast(t("configCopied"), "success");
  };

  return (
    <SettingsPage title={t("stNavPrivacyMcp")} description={t("stPrivacyDesc")}>
      <SettingsGroup title={t("aiContextProtectionSection")}>
        <FormField
          label={t("contextBlacklistTablesLabel")}
          hint={t("contextBlacklistDesc")}
        >
          <Textarea
            mono
            rows={3}
            value={blacklistText}
            placeholder={t("contextBlacklistPlaceholder")}
            onChange={(e) => {
              setBlacklistText(e.target.value);
              setAi("context_blacklist_tables", parseList(e.target.value));
            }}
          />
        </FormField>
        <Switch
          label={t("stSendRowSamplesLabel")}
          description={t("stSendRowSamplesDesc")}
          checked={draft.ai.send_row_samples ?? true}
          onChange={(v) => setAi("send_row_samples", v)}
        />
      </SettingsGroup>

      <Card title={t("mcpServerSection")} subtitle={t("stMcpServerDesc")} icon="plug">
        <div className="flex flex-col gap-4">
          <FormField label={t("portLabel")} hint={t("stPortHint")}>
            <Input
              type="number"
              mono
              className="w-36"
              value={draft.mcp_port}
              onChange={(e) => set("mcp_port", Number(e.target.value))}
            />
          </FormField>
          <Switch
            label={t("readOnlyModeLabel")}
            description={t("stReadOnlyHint")}
            checked={readOnly}
            onChange={(v) => set("mcp_read_only", v)}
          />
          {readOnly && <Alert tone="info" compact>{t("mcpReadOnlyNotice")}</Alert>}
        </div>
      </Card>

      <SettingsGroup title={t("mcpCapabilitiesSection")}>
        <McpPermissions draft={draft} setDraft={setDraft} />
      </SettingsGroup>

      <SettingsGroup title={t("mcpConfigSnippetLabel")}>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            size="sm"
            label={t("mcpConfigSnippetLabel")}
            value={snippetType}
            onChange={(v) => setSnippetType(v as SnippetType)}
            options={[
              { value: "http", label: t("mcpSnippetHttp") },
              { value: "stdio", label: t("mcpSnippetStdio") },
            ]}
          />
          <Button variant="secondary" size="sm" icon="copy" onClick={copySnippet}>
            {t("copyConfig")}
          </Button>
        </div>
        <CodeBlock code={snippet} language="json" title={false} />
      </SettingsGroup>

      <SettingsGroup title={t("stAccessControl")}>
        <McpAccessControl draft={draft} setDraft={setDraft} set={set} />
      </SettingsGroup>
    </SettingsPage>
  );
}
