import { create } from "zustand";
import { mobileRunStepDetail, type MobileRunStepDetail } from "@/lib/mobileRunAgent";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";

interface Entry {
  value: MobileRunStepDetail | null;
  revision: number;
  loading: boolean;
  error: AppErrorPayload | null;
}

export const mobileRunDetailKey = (taskId: string, callId: string) => JSON.stringify([taskId, callId]);

interface TraceState {
  entries: Record<string, Entry>;
  versions: Record<string, number>;
  changed: (taskId: string, callId: string, seq: number) => void;
  retain: (taskIds: string[]) => void;
  load: (taskId: string, callId: string, retry?: boolean) => Promise<void>;
}

// Details live separately from task snapshots. Only the selected call is fetched.
export const useMobileRunTrace = create<TraceState>((set, get) => ({
  entries: {}, versions: {},
  changed: (taskId, callId, seq) => {
    const key = mobileRunDetailKey(taskId, callId);
    if (seq > (get().versions[key] ?? 0)) set((state) => ({ versions: { ...state.versions, [key]: seq } }));
  },
  retain: (taskIds) => set((state) => {
    const keep = (key: string) => taskIds.some((id) => key.startsWith(`[${JSON.stringify(id)},`));
    return { entries: Object.fromEntries(Object.entries(state.entries).filter(([key]) => keep(key))),
      versions: Object.fromEntries(Object.entries(state.versions).filter(([key]) => keep(key))) };
  }),
  load: async (taskId, callId, retry = false) => {
    const key = mobileRunDetailKey(taskId, callId), state = get(), entry = state.entries[key];
    const revision = state.versions[key] ?? 0;
    if (entry?.loading || (!retry && entry && (entry.error || entry.revision >= revision))) return;
    set({ entries: { ...state.entries, [key]: { value: entry?.value ?? null, revision: entry?.revision ?? -1, loading: true, error: null } } });
    try {
      const value = await mobileRunStepDetail(taskId, callId);
      if (!get().entries[key]) return;
      set((current) => ({ entries: { ...current.entries, [key]: {
        value, revision: value?.seq ?? revision, loading: false, error: null,
      } } }));
    } catch (error) {
      if (get().entries[key]) set((current) => ({ entries: { ...current.entries,
        [key]: { value: entry?.value ?? null, revision, loading: false, error: toAppError(error) } } }));
    }
  },
}));
