import { mobileRunSnapshot, mobileRunStart, mobileRunStop, onMobileRunUpdated, onMobileRunDetailUpdated } from "@/lib/mobileRunAgent";
import { attachAgentConversation, createAgentConversationStore } from "@/store/agentConversation";
import { useMobileRunTrace } from "@/store/mobileRunTrace";
import { isTauriRuntime } from "@/lib/tauri";

export const useMobileRunStore = createAgentConversationStore({ start: mobileRunStart, stop: mobileRunStop });
export function startMobileRunRuntime() {
  const detach = attachAgentConversation(useMobileRunStore, onMobileRunUpdated, mobileRunSnapshot);
  let disposed = false;
  let unlisten: (() => void) | undefined;
  if (isTauriRuntime()) void onMobileRunDetailUpdated((event) => {
    if (!disposed) useMobileRunTrace.getState().changed(event.taskId, event.callId, event.seq);
  }).then((cleanup) => { if (disposed) cleanup(); else unlisten = cleanup; }).catch(() => {
    // Step detail remains queryable even if live invalidation cannot be attached.
  });
  const unsubscribe = useMobileRunStore.subscribe((state, previous) => {
    if (state.tasks.length !== previous.tasks.length || state.tasks[0]?.id !== previous.tasks[0]?.id)
      useMobileRunTrace.getState().retain(state.tasks.map((task) => task.id));
  });
  return () => { disposed = true; detach(); unlisten?.(); unsubscribe(); };
}
