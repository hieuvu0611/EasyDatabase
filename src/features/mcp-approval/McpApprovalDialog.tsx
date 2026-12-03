import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { CodeBlock, ConfirmDialog, EnvironmentBadge, useToast } from "../../shared/ds";
import { useConnectionStore } from "../connection/connectionStore";
import { useTranslation } from "../../hooks/useTranslation";
import { listMcpApprovals, resolveMcpApproval, type McpApprovalRequest } from "./mcpApprovalApi";

export function McpApprovalDialog() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const [requests, setRequests] = useState<McpApprovalRequest[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let reportedError = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const pending = await listMcpApprovals();
        if (active) {
          reportedError = false;
          setRequests(pending);
          setSelectedId((current) => current
            ? (pending.some((item) => item.id === current) ? current : null)
            : pending[0]?.id ?? null);
        }
      } catch (error) {
        if (active && !reportedError) {
          reportedError = true;
          toast(`${t("mcpApprovalLoadError")}: ${String(error)}`, "error");
        }
      } finally {
        if (active) timer = setTimeout(poll, 2000);
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [t, toast]);

  const request = requests.find((item) => item.id === selectedId);
  if (!request) return null;

  const matchedConn = request.connection_name
    ? savedConnections.find((c) => c.name === request.connection_name)
    : undefined;
  const envTag = matchedConn?.advanced?.environment_tag;

  const resolve = async (approved: boolean) => {
    setBusy(true);
    try {
      await resolveMcpApproval(request.id, approved);
      setRequests((items) => items.filter((item) => item.id !== request.id));
      setSelectedId(null);
    } catch (error) {
      toast(`${t("mcpApprovalResolveError")}: ${String(error)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      key={request.id}
      title={t("mcpApprovalTitle")}
      subtitle={t("mcpApprovalDescription")}
      confirmLabel={t("mcpApprove")}
      cancelLabel={t("mcpReject")}
      loading={busy}
      onConfirm={() => { if (!busy) void resolve(true); }}
      onCancel={() => { if (!busy) void resolve(false); }}
    >
      <p className="m-0">{t("mcpApprovalTool")}: <strong>{request.tool}</strong></p>
      <p className="m-0 flex flex-wrap items-center gap-1.5">
        <span>{t("mcpApprovalConnection")}:</span>
        <strong>{request.connection_name || t("mcpApprovalGlobal")}</strong>
        {request.engine ? <span>({request.engine})</span> : null}
        {envTag ? <EnvironmentBadge env={envTag} /> : null}
      </p>
      <CodeBlock
        code={JSON.stringify(request.arguments, null, 2)}
        language="json"
        title={t("mcpApprovalArguments")}
        wrap
        maxHeight={200}
      />
    </ConfirmDialog>
  );
}
