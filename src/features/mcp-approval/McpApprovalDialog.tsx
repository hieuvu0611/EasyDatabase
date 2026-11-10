import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ConfirmDialog } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { listMcpApprovals, resolveMcpApproval, type McpApprovalRequest } from "./mcpApprovalApi";

export function McpApprovalDialog() {
  const { t } = useTranslation();
  const { toast } = useToast();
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
      <p>{t("mcpApprovalTool")}: <strong>{request.tool}</strong></p>
      <p>{t("mcpApprovalConnection")}: <strong>{request.connection_name || t("mcpApprovalGlobal")}</strong>{request.engine ? ` (${request.engine})` : null}</p>
      <p>{t("mcpApprovalArguments")}</p>
      <pre className="select-text whitespace-pre-wrap break-all">{JSON.stringify(request.arguments, null, 2)}</pre>
    </ConfirmDialog>
  );
}
