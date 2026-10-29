import { invoke } from "@tauri-apps/api/core";

export interface McpApprovalRequest {
  id: string;
  tool: string;
  connection_name: string;
  engine: string;
  arguments: unknown;
}

export const listMcpApprovals = () => invoke<McpApprovalRequest[]>("list_mcp_approvals");
export const resolveMcpApproval = (id: string, approved: boolean) =>
  invoke<void>("resolve_mcp_approval", { id, approved });
