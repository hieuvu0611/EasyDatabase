import { useState } from "react";
import type { ConnectionConfig, DbType } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";
import { Alert, BrandIcon, Checkbox, FormField, Input, ListRow, SectionLabel, SegmentedControl, Select, Tabs, type BrandIconName } from "../../shared/ds";
import type { Engine } from "../../shared/ds/types";
import { ENV_COLORS, ENGINE_META, URI_PLACEHOLDER, toDsEngine } from "./engineMeta";
import type { TranslationKey } from "../../lib/i18n/mapping";
import type { UriSslResult } from "./uriSsl";

export const ENGINE_IDS: DbType[] = ["postgres", "mysql", "mongodb", "redis"];
const ENV_IDS = ["development", "staging", "production"] as const;
type EnvId = (typeof ENV_IDS)[number];

const ENV_DOT: Record<EnvId, string> = {
  development: "success",
  staging: "warning",
  production: "destructive",
};

const ENV_LABEL: Record<EnvId, TranslationKey> = {
  development: "dsEnvDevelopment",
  staging: "dsEnvStaging",
  production: "dsEnvProduction",
};

const ENGINE_DESC: Record<DbType, TranslationKey> = {
  postgres: "connEngineRelational",
  mysql: "connEngineRelational",
  mongodb: "connEngineDocument",
  redis: "connEngineKeyValue",
};

const TEXT_PROPS = { autoComplete: "off", spellCheck: false, autoCorrect: "off", autoCapitalize: "off" } as const;

/** Normalises legacy tags ("dev"/"prod") to the three ds environments. */
export function envOf(form: ConnectionConfig): EnvId {
  const tag = String(form.advanced?.environment_tag ?? "development");
  if (tag === "prod") return "production";
  if (tag === "dev") return "development";
  return (ENV_IDS as readonly string[]).includes(tag) ? (tag as EnvId) : "development";
}

interface FormProps {
  form: ConnectionConfig;
  patch: (f: Partial<ConnectionConfig>) => void;
}

const ENGINE_ICON: Record<Engine, BrandIconName> = {
  postgres: "engine-postgres",
  mysql: "engine-mysql",
  mongo: "engine-mongo",
  redis: "engine-redis",
};

export function EngineList({ value, onChange }: { value: DbType; onChange: (id: DbType) => void }) {
  const { t } = useTranslation();
  return (
    <div role="listbox" aria-label={t("connEngineListLabel")} className="flex flex-col gap-1">
      {ENGINE_IDS.map((id) => (
        <ListRow
          key={id}
          density="comfortable"
          selected={value === id}
          leading={<BrandIcon name={ENGINE_ICON[toDsEngine(id)]} />}
          label={ENGINE_META[id].label}
          description={t(ENGINE_DESC[id])}
          onClick={() => onChange(id)}
        />
      ))}
    </div>
  );
}

export function ConnectionSection({ form, patch }: FormProps) {
  const { t } = useTranslation();
  const env = envOf(form);
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>{t("connSectionConnection")}</SectionLabel>
      <FormField label={t("connNameLabel")} required>
        <Input data-autofocus value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder={t("connNamePlaceholder")} {...TEXT_PROPS} />
      </FormField>
      <FormField label={t("connEnvironmentLabel")}>
        <div className="flex items-center gap-3">
          <SegmentedControl
            label={t("connEnvironmentLabel")}
            size="sm"
            value={env}
            options={ENV_IDS.map((id) => ({ value: id, dot: ENV_DOT[id], label: t(ENV_LABEL[id]) }))}
            onChange={(id) =>
              patch({
                advanced: {
                  ...form.advanced,
                  auto_commit: form.advanced?.auto_commit ?? true,
                  read_only: form.advanced?.read_only ?? false,
                  environment_tag: id as EnvId,
                  environment_color: ENV_COLORS[id as EnvId],
                },
              })
            }
          />
        </div>
      </FormField>
      <Checkbox
        label={t("connReadOnlyLabel")}
        description={t("connReadOnlyDesc")}
        checked={form.advanced?.read_only ?? false}
        onChange={(e) =>
          patch({
            advanced: {
              auto_commit: true,
              environment_tag: env,
              environment_color: ENV_COLORS[env],
              ...form.advanced,
              read_only: e.target.checked,
            },
          })
        }
      />
    </section>
  );
}

/** What a pasted URL changed about SSL, and which of its options the form could not keep. */
export function UriSslNotes({ result, isRedis }: { result: UriSslResult; isRedis: boolean }) {
  const { t } = useTranslation();
  const ssl = result.ssl;
  return (
    <>
      {ssl && isRedis && <Alert tone="warning" compact>{t("connUriRedisTlsUnsupported")}</Alert>}
      {ssl && !isRedis && <Alert tone="info" compact>{t("connUriSslApplied").replace("{mode}", ssl.mode)}</Alert>}
      {result.ignored.length > 0 && (
        <Alert tone="warning" compact>{t("connUriIgnoredOptions").replace("{options}", result.ignored.join(", "))}</Alert>
      )}
    </>
  );
}

interface ServerProps extends FormProps {
  uriInput: string;
  onUriChange: (v: string) => void;
}

export function ServerSection({ form, patch, uriInput, onUriChange }: ServerProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState("params");
  const isMongo = form.db_type === "mongodb";
  const isRedis = form.db_type === "redis";

  if (isMongo) {
    return (
      <section className="flex flex-col gap-3">
        <SectionLabel>{t("connSectionServer")}</SectionLabel>
        <FormField label={t("connStringLabel")} hint={t("connStringDesc")} required>
          <Input mono value={form.connection_string === "KEYCHAIN_STORED" ? "" : form.connection_string} onChange={(e) => patch({ connection_string: e.target.value })} placeholder={form.connection_string === "KEYCHAIN_STORED" ? t("connStringSavedPlaceholder") : URI_PLACEHOLDER.mongodb} {...TEXT_PROPS} />
        </FormField>
        <FormField label={t("databaseLabel")} optional>
          <Input value={form.database} onChange={(e) => patch({ database: e.target.value })} placeholder={t("databasePlaceholder")} {...TEXT_PROPS} />
        </FormField>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>{t("connSectionServer")}</SectionLabel>
      <Tabs
        label={t("connSectionServer")}
        value={tab}
        onChange={setTab}
        items={[{ value: "params", label: t("connTabParameters") }, { value: "url", label: t("connTabUrl") }]}
      />
      {tab === "url" ? (
        <FormField label={t("quickUriLabel")} hint={t("connUrlHint")}>
          <Input mono value={uriInput} onChange={(e) => onUriChange(e.target.value)} placeholder={URI_PLACEHOLDER[form.db_type]} {...TEXT_PROPS} />
        </FormField>
      ) : (
        <>
          <div className="grid gap-3" style={{ gridTemplateColumns: "1fr 110px" }}>
            <FormField label={t("hostLabel")} required>
              <Input value={form.host} onChange={(e) => patch({ host: e.target.value })} {...TEXT_PROPS} />
            </FormField>
            <FormField label={t("portLabel")}>
              <Input type="number" className="[&_input]:text-left" value={form.port} onChange={(e) => patch({ port: Number(e.target.value) })} {...TEXT_PROPS} />
            </FormField>
          </div>
          <FormField label={isRedis ? t("redisDbLabel") : t("databaseLabel")} required={!isRedis}>
            <Input value={form.database} onChange={(e) => patch({ database: e.target.value })} placeholder={isRedis ? t("redisDbPlaceholder") : ""} {...TEXT_PROPS} />
          </FormField>
        </>
      )}
    </section>
  );
}

export function AuthSection({ form, patch }: FormProps) {
  const { t } = useTranslation();
  if (form.db_type === "mongodb") return null;
  const isRedis = form.db_type === "redis";
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>{t("connSectionAuth")}</SectionLabel>
      <div className="grid grid-cols-2 gap-3">
        <FormField label={isRedis ? t("redisUserLabel") : t("userLabel")} required={!isRedis}>
          <Input value={form.username} onChange={(e) => patch({ username: e.target.value })} {...TEXT_PROPS} />
        </FormField>
        <FormField label={isRedis ? t("redisPassLabel") : t("passLabel")}>
          <Input type="password" value={form.password} onChange={(e) => patch({ password: e.target.value })} {...TEXT_PROPS} />
        </FormField>
      </div>
    </section>
  );
}

export function GroupSection({ form, patch, groups }: FormProps & { groups: string[] }) {
  const { t } = useTranslation();
  const current = form.group ?? "";
  const names = current && !groups.includes(current) ? [current, ...groups] : groups;
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>{t("connSectionGroup")}</SectionLabel>
      <FormField label={t("groupLabel")} optional>
        <Select
          value={current}
          onChange={(e) => patch({ group: e.target.value || undefined })}
          options={[{ value: "", label: t("connNoGroup") }, ...names.map((g) => ({ value: g, label: g }))]}
        />
      </FormField>
    </section>
  );
}
