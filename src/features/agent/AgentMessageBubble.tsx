import { useState } from "react";
import { Bot, User, Sparkles } from "lucide-react";
import { Badge, Button } from "../../shared/ds";
import type { AgentChatMessage } from "./agentTypes";
import { useTranslation } from "../../hooks/useTranslation";
import { AgentMarkdownRenderer } from "./AgentMarkdownRenderer";
import { AgentToolCallCard } from "./AgentToolCallCard";

interface AgentMessageBubbleProps {
  message: AgentChatMessage;
  connId?: string | null;
  namespace?: string | null;
  knownTables?: string[];
  onOpenInConsole: (code: string) => void;
  onOpenTable?: (tableName: string) => void;
  onApproveToolCall?: (messageId: string, toolCallId: string) => void;
  onRejectToolCall?: (messageId: string, toolCallId: string) => void;
}

export function AgentMessageBubble({
  message,
  connId,
  namespace,
  knownTables,
  onOpenInConsole,
  onOpenTable,
  onApproveToolCall,
  onRejectToolCall,
}: AgentMessageBubbleProps) {
  const { t } = useTranslation();
  const [reasoningOpen, setReasoningOpen] = useState(false);

  const isUser = message.role === "user";

  if (isUser) {
    return (
      <div
        data-testid="agent-msg-user"
        className="flex flex-col items-end gap-1"
      >
        <div className="flex items-center gap-1.5 ed-t-caption px-1">
          <User size={14} className="text-[var(--accent-text)]" />
          <span className="font-medium">{t("agentUserLabel")}</span>
        </div>
        <div className="max-w-[92%] px-3.5 py-2.5 rounded-[var(--radius-control)] bg-[var(--selection)] border border-[var(--separator)] ed-t-body text-[var(--text-primary)] whitespace-pre-wrap break-words">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="agent-msg-assistant"
      className="flex flex-col items-start gap-1.5"
    >
      <div className="flex items-center gap-1.5 ed-t-caption px-1 w-full">
        <Bot size={14} className="shrink-0" style={{ color: "var(--icon-purple)" }} />
        <span className="font-semibold text-[var(--text-primary)]">{t("agentToolbarBtn")}</span>
        {message.providerLabel && (
          <span className="ml-auto truncate max-w-[180px]">
            <Badge mono>{message.providerLabel}</Badge>
          </span>
        )}
      </div>

      <div className="w-full p-3 rounded-[var(--radius-surface-compact)] bg-[var(--surface)] border border-[var(--separator)] space-y-2.5 ed-t-body text-[var(--text-primary)]">
        {message.reasoning && (
          <div className="rounded-[var(--radius-control)] border border-[var(--separator)] bg-[var(--surface-secondary)] overflow-hidden">
            <Button
              size="sm"
              variant="borderless"
              icon={<Sparkles size={14} style={{ color: "var(--icon-purple)" }} />}
              iconEnd={reasoningOpen ? "chevron-down" : "chevron-right"}
              aria-expanded={reasoningOpen}
              onClick={() => setReasoningOpen((v) => !v)}
            >
              {t("agentReasoningToggle")}
            </Button>
            {reasoningOpen && (
              <div className="px-3 py-2 border-t border-[var(--separator)] ed-t-caption font-mono whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
                {message.reasoning}
              </div>
            )}
          </div>
        )}

        {message.content && (
          <AgentMarkdownRenderer
            content={message.content}
            connId={connId}
            namespace={namespace}
            knownTables={knownTables}
            onOpenInConsole={onOpenInConsole}
            onOpenTable={onOpenTable}
          />
        )}

        {message.toolCalls && message.toolCalls.length > 0 && (
          <div className="space-y-2 pt-1">
            {message.toolCalls.map((tc) => (
              <AgentToolCallCard
                key={tc.id}
                call={tc}
                onApprove={(toolCallId) =>
                  onApproveToolCall?.(message.id, toolCallId)
                }
                onReject={(toolCallId) =>
                  onRejectToolCall?.(message.id, toolCallId)
                }
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
