import { create, type StoreApi } from "zustand";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { agentTaskActive, type ConversationTask } from "@/lib/agentConversation";
import { isTauriRuntime } from "@/lib/tauri";

export interface ConversationState {
  draft: string;
  tasks: ConversationTask[];
  ignored: string[];
  pending: boolean;
  error: AppErrorPayload | null;
  setDraft: (value: string) => void;
  accept: (task: ConversationTask) => void;
  send: (serial: string) => Promise<void>;
  stop: () => Promise<void>;
  clear: () => void;
}

export function createAgentConversationStore(commands: {
  start: (requestId: string, serial: string, goal: string) => Promise<ConversationTask>;
  stop: (taskId: string) => Promise<ConversationTask>;
}) {
  return create<ConversationState>((set, get) => ({
    draft: "", tasks: [], ignored: [], pending: false, error: null,
    setDraft: (draft) => set({ draft }),
    accept: (task) => set((state) => {
      if (state.ignored.includes(task.id)) return {};
      const existing = state.tasks.find((item) => item.id === task.id);
      if (existing && existing.seq >= task.seq) return {};
      if (!existing && (state.tasks[state.tasks.length - 1]?.startedAt ?? 0) > task.startedAt) return {};
      return { tasks: existing
        ? state.tasks.map((item) => item.id === task.id ? task : item)
        : [...state.tasks, task].slice(-20) };
    }),
    send: async (serial) => {
      const state = get(), goal = state.draft.trim();
      if (!isTauriRuntime() || state.pending || agentTaskActive(state.tasks[state.tasks.length - 1]) || !goal) return;
      set({ pending: true, error: null });
      try {
        get().accept(await commands.start(crypto.randomUUID(), serial, goal));
        if (get().draft === state.draft) set({ draft: "" });
      } catch (error) {
        set({ error: toAppError(error) });
      } finally {
        set({ pending: false });
      }
    },
    stop: async () => {
      const { tasks } = get(), task = tasks[tasks.length - 1];
      if (!task || !agentTaskActive(task) || task.status === "stopping") return;
      try {
        get().accept(await commands.stop(task.id));
      } catch (error) {
        set({ error: toAppError(error) });
      }
    },
    clear: () => set((state) => {
      if (state.pending || agentTaskActive(state.tasks[state.tasks.length - 1])) return {};
      return { draft: "", tasks: [], error: null,
        ignored: [...state.ignored, ...state.tasks.map((task) => task.id)].slice(-100) };
    }),
  }));
}

export function attachAgentConversation(
  store: StoreApi<ConversationState>,
  listen: (callback: (task: ConversationTask) => void) => Promise<() => void>,
  snapshot: () => Promise<ConversationTask | null>,
): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | undefined;
  const accept = (task: ConversationTask) => {
    if (!disposed) store.getState().accept(task);
  };
  void listen(accept).then(async (cleanup) => {
    if (disposed) { cleanup(); return; }
    unlisten = cleanup;
    const current = await snapshot();
    if (current) accept(current);
  }).catch((error) => {
    if (!disposed) store.setState({ error: toAppError(error) });
  });
  return () => { disposed = true; unlisten?.(); };
}

