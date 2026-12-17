import { AgentConversation } from "@/components/agent-conversation/AgentConversation";
import { useCallback, useState } from "react";
import { MobileRunStepList } from "@/components/mobile-run-agent/MobileRunStepList";
import type { Messages } from "@/i18n";
import { agentTaskActive } from "@/lib/agentConversation";
import type { ConversationState } from "@/store/agentConversation";

export function LocalAgentPage({ active, section, labels: p, state }: {
  active: boolean;
  section: "mobilerunagent";
  labels: Messages["mobileRunAgent"];
  state: ConversationState;
}) {
  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const onInspect = useCallback((taskId: string, inspecting: boolean) => {
    setInspectedTaskId((current) => inspecting ? taskId : current === taskId ? null : current);
  }, []);
  return <AgentConversation active={active} section={section} labels={p} state={state}
    pauseFollow={!!inspectedTaskId}
    renderSteps={(task, now) => <MobileRunStepList task={task} active={active} now={now}
      inspectedTaskId={inspectedTaskId} onInspect={onInspect} />}
    diagnosticsLabel={p.diagnostics} unreadLabel={p.unread}
    progress={(task, now) => {
      const phase = task.phase && p.phases[task.phase as keyof typeof p.phases];
      if (!phase || task.status === "stopping") return null;
      if (agentTaskActive(task)) {
        const seconds = Math.max(0, Math.floor((now - (task.phaseStartedAt ?? task.startedAt)) / 1000));
        return <div className="space-y-1 text-xs text-ink2">
          <p>{p.phaseProgress(phase, seconds)}</p>
          {seconds >= 30 && <p>{p.phaseWaiting}</p>}
        </div>;
      }
      return task.status === "failed" || task.status === "timed_out"
        ? <p className="text-xs text-ink2">{p.phaseFailed(phase)}</p>
        : null;
    }}
    actionLabel={(value) => {
      const [action, result] = value.split(":");
      return p.actionResult(p.actions[action as keyof typeof p.actions] ?? p.actions.other, result === "ok");
    }} />;
}
