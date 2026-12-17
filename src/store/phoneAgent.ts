import { create } from "zustand";
import { requireSettings } from "@/store/settings";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import {
  phoneAgentActive,
  type PhoneAgentConfig,
  type PhoneAgentSnapshot,
} from "@/lib/phoneAgent";
import {
  isTauriRuntime,
  onPhoneAgentUpdated,
  phoneAgentConfig,
  phoneAgentSnapshot,
  phoneAgentStart,
  phoneAgentStop,
  phoneAgentRespond,
} from "@/lib/tauri";
interface PhoneAgentState {
  draft: string;
  tasks: PhoneAgentSnapshot[];
  config: PhoneAgentConfig | null;
  pending: boolean;
  responding: boolean;
  error: AppErrorPayload | null;
  ignored: string[];
  setDraft: (draft: string) => void;
  accept: (task: PhoneAgentSnapshot) => void;
  reloadConfig: () => Promise<void>;
  send: (serial: string) => Promise<void>;
  stop: () => Promise<void>;
  respond: (decision: boolean) => Promise<void>;
  clear: () => void;
}
export const usePhoneAgentStore = create<PhoneAgentState>((set, get) => ({
  draft: "",
  tasks: [],
  config: null,
  pending: false,
  responding: false,
  error: null,
  ignored: [],
  setDraft: (draft) => set({ draft }),
  accept: (task) =>
    set((state) => {
      if (state.ignored.includes(task.task_id)) return {};
      const existing = state.tasks.find(
        (item) => item.task_id === task.task_id,
      );
      if (existing && existing.seq >= task.seq) return {};
      const latest = state.tasks[state.tasks.length - 1];
      if (!existing && latest && task.started_at < latest.started_at) return {};
      const tasks = existing
        ? state.tasks.map((item) =>
            item.task_id === task.task_id ? task : item,
          )
        : [...state.tasks, task].slice(-20);
      return { tasks };
    }),
  reloadConfig: async () => {
    if (!isTauriRuntime()) return;
    try {
      set({ config: await phoneAgentConfig(), error: null });
    } catch (error) {
      set({ error: toAppError(error) });
    }
  },
  send: async (serial) => {
    const state = get(),
      task = state.draft.trim();
    if (
      state.pending ||
      phoneAgentActive(state.tasks[state.tasks.length - 1]) ||
      !task ||
      !state.config?.configured
    )
      return;
    set({ pending: true, error: null });
    try {
      const limits = { ...requireSettings().phoneAgent };
      const snapshot = await phoneAgentStart(crypto.randomUUID(), serial, task, limits);
      get().accept(snapshot);
      // Preserve a new draft typed while the request was pending.
      if (get().draft === state.draft) set({ draft: "" });
    } catch (error) {
      set({ error: toAppError(error) });
    } finally {
      set({ pending: false });
    }
  },
  stop: async () => {
    const task = get().tasks[get().tasks.length - 1];
    if (!phoneAgentActive(task) || task?.status === "stopping") return;
    try {
      get().accept(await phoneAgentStop(task!.task_id));
    } catch (error) {
      set({ error: toAppError(error) });
    }
  },
  respond: async (decision) => {
    const task = get().tasks[get().tasks.length - 1];
    if (!task?.intervention || get().responding) return;
    set({ responding: true, error: null });
    try {
      get().accept(
        await phoneAgentRespond(task.task_id, task.intervention.id, decision),
      );
    } catch (error) {
      set({ error: toAppError(error) });
    } finally {
      set({ responding: false });
    }
  },
  clear: () => {
    if (get().pending || phoneAgentActive(get().tasks[get().tasks.length - 1]))
      return;
    set((state) => ({
      tasks: [],
      draft: "",
      error: null,
      ignored: [...state.ignored, ...state.tasks.map((t) => t.task_id)].slice(
        -100,
      ),
    }));
  },
}));
// Subscribe before reading the native snapshot; seq reconciliation rejects stale reads.
export function startPhoneAgentRuntime(): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void onPhoneAgentUpdated((task) => {
    if (!disposed) usePhoneAgentStore.getState().accept(task);
  })
    .then(async (cleanup) => {
      if (disposed) {
        cleanup();
        return;
      }
      unlisten = cleanup;
      const snapshot = await phoneAgentSnapshot();
      if (!disposed && snapshot) usePhoneAgentStore.getState().accept(snapshot);
    })
    .catch((error) => {
      if (!disposed) usePhoneAgentStore.setState({ error: toAppError(error) });
    });
  void usePhoneAgentStore.getState().reloadConfig();
  return () => {
    disposed = true;
    unlisten?.();
  };
}
