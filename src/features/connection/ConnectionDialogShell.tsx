import { useEffect, useRef, useState } from "react";
import type { ConnectionConfig, DbType } from "../../shared/types";
import { DEFAULT_PORTS } from "../../shared/types";
import { saveConnection, connectConnection, testConnection } from "./connectionApi";
import { useConnectionStore } from "./connectionStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { Alert, Button, Modal } from "../../shared/ds";
import { ENV_COLORS } from "./engineMeta";
import { useTranslation } from "../../hooks/useTranslation";
import { parseConnectionUri } from "./uriParser";
import { sslFromUri, type UriSslResult } from "./uriSsl";
import { AuthSection, ConnectionSection, EngineList, GroupSection, ServerSection, UriSslNotes } from "./ConnectionFormSections";
import type { TranslationKey } from "../../lib/i18n/mapping";

interface ConnectionDialogShellProps {
  onClose: () => void;
  initial?: ConnectionConfig;
}

type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "ok"; ms: number }
  | { status: "fail"; error: string };

const MODAL_WIDTH = 640;
const MODAL_MIN_WIDTH = 520;
const MODAL_MIN_HEIGHT = 420;
const MODAL_HEIGHT = 600;
const ENGINE_COLUMN_WIDTH = 168;
const NOT_VALID_KEYS = { name: "connNeedName", host: "connNeedHost", database: "connNeedDatabase", user: "connNeedUser", url: "connNeedUrl" } as const;

function makeNew(): ConnectionConfig {
  return {
    id: crypto.randomUUID(), name: "", db_type: "postgres",
    host: "localhost", port: DEFAULT_PORTS.postgres,
    database: "", username: "", password: "",
    connection_string: "",
    advanced: {
      auto_commit: true,
      read_only: false,
      environment_tag: "development",
      environment_color: ENV_COLORS.development,
    },
  };
}

/** First missing required field for the engine, as an i18n key (undefined when the form is valid). */
function missingFieldKey(form: ConnectionConfig): TranslationKey | undefined {
  if (form.name.trim() === "") return NOT_VALID_KEYS.name;
  if (form.db_type === "mongodb") return form.connection_string.trim() === "" ? NOT_VALID_KEYS.url : undefined;
  if (form.host.trim() === "") return NOT_VALID_KEYS.host;
  if (form.db_type === "redis") return undefined;
  if (form.database.trim() === "") return NOT_VALID_KEYS.database;
  if (form.username.trim() === "") return NOT_VALID_KEYS.user;
  return undefined;
}

export function ConnectionDialogShell({ onClose, initial }: ConnectionDialogShellProps) {
  const { t } = useTranslation();
  const { upsertSavedConnection, addActiveConnection, setActiveConnectionId } = useConnectionStore();
  const customGroups = useSettingsStore((s) => s.settings.custom_groups || []);
  const [form, setForm] = useState<ConnectionConfig>(() => initial ?? makeNew());
  const [uriInput, setUriInput] = useState("");
  const [uriSsl, setUriSsl] = useState<UriSslResult | null>(null);
  const [test, setTest] = useState<TestState>({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const statusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (test.status === "ok" || test.status === "fail" || error) {
      statusRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
  }, [test.status, error]);

  const patch = (f: Partial<ConnectionConfig>) => setForm((p) => ({ ...p, ...f }));

  const handleUriChange = (val: string) => {
    setUriInput(val);
    const parsed = parseConnectionUri(val);
    if (!parsed) {
      setUriSsl(null);
      return;
    }
    // The URL is the whole definition of the server, SSL included.
    const sslResult = sslFromUri(parsed);
    setUriSsl(sslResult);
    patch({
      ssl: sslResult.ssl,
      db_type: parsed.db_type,
      host: parsed.host,
      port: parsed.port,
      database: parsed.database ?? form.database,
      username: parsed.username ?? form.username,
      password: parsed.password ?? form.password,
      connection_string: parsed.db_type === "mongodb" ? val : form.connection_string,
      name: form.name.trim() === "" ? (parsed.database ? `${parsed.database} (${parsed.db_type})` : `${parsed.host} (${parsed.db_type})`) : form.name,
    });
  };

  const handleEngine = (db_type: DbType) => {
    setForm((f) =>
      db_type === "mongodb"
        ? { ...f, db_type, connection_string: f.connection_string || "mongodb://localhost:27017" }
        : { ...f, db_type, port: DEFAULT_PORTS[db_type], connection_string: "" }
    );
    setUriInput("");
    setUriSsl(null);
    setTest({ status: "idle" });
  };

  const handleTest = async () => {
    setTest({ status: "testing" });
    const started = performance.now();
    try {
      await testConnection(form);
      setTest({ status: "ok", ms: Math.round(performance.now() - started) });
    } catch (e) {
      setTest({ status: "fail", error: String(e) });
    }
  };

  const handleSubmit = async () => {
    setError(""); setSaving(true);
    try {
      const saved = await saveConnection(form);
      upsertSavedConnection(saved);
      const meta = await connectConnection(saved);
      addActiveConnection(meta);
      setActiveConnectionId(meta.id);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const missingKey = missingFieldKey(form);

  return (
    <Modal
      title={initial ? t("editConnTitle") : t("newConnTitle")}
      subtitle={t("connModalSubtitle")}
      icon="database"
      size="md"
      minWidth={MODAL_MIN_WIDTH}
      minHeight={MODAL_MIN_HEIGHT}
      height={MODAL_HEIGHT}
      style={{ width: MODAL_WIDTH }}
      onClose={onClose}
      footerStart={
        <Button onClick={handleTest} loading={test.status === "testing"} disabled={missingKey !== undefined} disabledReason={missingKey ? t(missingKey) : undefined}>
          {t("testConnBtn")}
        </Button>
      }
      footer={
        <>
          <Button variant="borderless" onClick={onClose}>{t("cancelButton")}</Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            loading={saving}
            disabled={missingKey !== undefined}
            disabledReason={missingKey ? t(missingKey) : undefined}
          >
            {t("saveConnectBtn")}
          </Button>
        </>
      }
    >
      <div className="ed-conn-dialog-body flex gap-5 flex-1 min-h-0 overflow-hidden">
        <div className="ed-conn-engine-col shrink-0 overflow-y-auto" style={{ width: ENGINE_COLUMN_WIDTH }}>
          <EngineList value={form.db_type} onChange={handleEngine} />
        </div>
        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          <div className="flex-1 min-h-0 overflow-y-auto px-0.5 flex flex-col gap-5">
            <ConnectionSection form={form} patch={patch} />
            <ServerSection form={form} patch={patch} uriInput={uriInput} onUriChange={handleUriChange} />
            {uriSsl && <UriSslNotes result={uriSsl} isRedis={form.db_type === "redis"} />}
            <AuthSection form={form} patch={patch} />
            <GroupSection form={form} patch={patch} groups={customGroups} />
          </div>
          {(test.status === "ok" || test.status === "fail" || error) && (
            <div ref={statusRef} className="shrink-0 pt-2 flex flex-col gap-2">
              {test.status === "ok" && <Alert tone="success" compact>{t("connTestOk").replace("{ms}", String(test.ms))}</Alert>}
              {test.status === "fail" && <Alert tone="destructive" title={t("connTestFailed")} details={test.error} />}
              {error && <Alert tone="destructive" title={t("connSaveFailed")} details={error} />}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
