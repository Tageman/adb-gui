import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PhoneAgentSnapshot } from "@/lib/phoneAgent";
import { defaultSettings } from "@/lib/settings";
import { useSettingsStore } from "@/store/settings";
const bridge = vi.hoisted(() => ({
  isTauriRuntime: vi.fn(() => true),
  onPhoneAgentUpdated: vi.fn(),
  phoneAgentConfig: vi.fn(),
  phoneAgentSnapshot: vi.fn(),
  phoneAgentStart: vi.fn(),
  phoneAgentStop: vi.fn(),
  phoneAgentRespond: vi.fn(),
}));
vi.mock("@/lib/tauri", () => bridge);
import { startPhoneAgentRuntime, usePhoneAgentStore } from "./phoneAgent";
function snapshot(
  change: Partial<PhoneAgentSnapshot> = {},
): PhoneAgentSnapshot {
  return {
    task_id: "task-1",
    request_id: "req-1",
    serial: "device-B",
    task: "Search",
    status: "running",
    phase: "model",
    seq: 1,
    started_at: 1000,
    ended_at: null,
    steps: [],
    result: null,
    error: null,
    intervention: null,
    ...change,
  };
}
const store = usePhoneAgentStore;
beforeEach(() => {
  useSettingsStore.setState({ preferences: defaultSettings(), available: true, error: null });
  vi.resetAllMocks();
  bridge.isTauriRuntime.mockReturnValue(true);
  bridge.phoneAgentConfig.mockResolvedValue({
    configured: true,
    remembered: false,
    credential_available: false,
  });
  store.setState({
    draft: "",
    tasks: [],
    config: {
      configured: true,
      remembered: false,
      credential_available: false,
    },
    pending: false,
    responding: false,
    error: null,
    ignored: [],
  });
});
describe("PhoneAgent task lifecycle", () => {
  it("freezes persisted limits at send time even if settings change while starting", async () => {
    const preferences = { ...defaultSettings(), phoneAgent: { maxSteps: 85, timeoutSeconds: 1800 } };
    useSettingsStore.setState({ preferences });
    let resolve!: (value: PhoneAgentSnapshot) => void;
    bridge.phoneAgentStart.mockImplementation(() => new Promise<PhoneAgentSnapshot>((done) => { resolve = done; }));
    store.getState().setDraft("Task");
    const pending = store.getState().send("device-B");
    useSettingsStore.setState({ preferences: { ...preferences, phoneAgent: { maxSteps: 2, timeoutSeconds: 60 } } });
    expect(bridge.phoneAgentStart.mock.calls[0][3]).toEqual({ maxSteps: 85, timeoutSeconds: 1800 });
    resolve(snapshot({ limits: { maxSteps: 85, timeoutSeconds: 1800 } }));
    await pending;
    expect(store.getState().tasks[0].limits).toEqual({ maxSteps: 85, timeoutSeconds: 1800 });
  });
  it("rejects stale snapshots and duplicate events without losing current data", () => {
    store
      .getState()
      .accept(snapshot({ seq: 4, status: "completed", result: "Done" }));
    store.getState().accept(snapshot({ seq: 3 }));
    store.getState().accept(snapshot({ seq: 4 }));
    expect(store.getState().tasks[0].result).toBe("Done");
    store
      .getState()
      .accept(snapshot({ task_id: "task-2", seq: 1, started_at: 2000 }));
    store
      .getState()
      .accept(snapshot({ task_id: "unknown-old", started_at: 500 }));
    expect(store.getState().tasks.map((t) => t.task_id)).toEqual([
      "task-1",
      "task-2",
    ]);
  });
  it("prevents new-task reset while active and ignores late snapshots after clear", () => {
    store.getState().accept(snapshot());
    store.getState().clear();
    expect(store.getState().tasks).toHaveLength(1);
    store.getState().accept(snapshot({ seq: 2, status: "stopped" }));
    store.getState().clear();
    store.getState().accept(snapshot({ seq: 3, status: "stopped" }));
    expect(store.getState().tasks).toHaveLength(0);
  });
  it("passes the selected serial and raw task as data, preserves draft typed during submit", async () => {
    let finish!: (value: PhoneAgentSnapshot) => void;
    bridge.phoneAgentStart.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    store.getState().setDraft('搜索 "耳机"; $(anything)');
    const pending = store.getState().send("device-B");
    store.getState().setDraft("Next task");
    await store.getState().send("device-A");
    expect(bridge.phoneAgentStart).toHaveBeenCalledOnce();
    expect(bridge.phoneAgentStart.mock.calls[0].slice(1)).toEqual([
      "device-B",
      '搜索 "耳机"; $(anything)',
      { maxSteps: 30, timeoutSeconds: 600 },
    ]);
    finish(snapshot());
    await pending;
    expect(store.getState().draft).toBe("Next task");
  });
  it("does not claim stopped until native confirms cleanup", async () => {
    store.getState().accept(snapshot());
    bridge.phoneAgentStop.mockResolvedValue(
      snapshot({ seq: 2, status: "stopping" }),
    );
    await store.getState().stop();
    expect(store.getState().tasks[0].status).toBe("stopping");
    store.getState().accept(snapshot({ seq: 3, status: "stopped" }));
    expect(store.getState().tasks[0].status).toBe("stopped");
  });
  it("responds only with the current intervention identity", async () => {
    store
      .getState()
      .accept(
        snapshot({
          status: "awaiting_takeover",
          intervention: { id: "login-1", kind: "takeover", message: "Login" },
        }),
      );
    bridge.phoneAgentRespond.mockResolvedValue(snapshot({ seq: 2 }));
    await store.getState().respond(true);
    expect(bridge.phoneAgentRespond).toHaveBeenCalledWith(
      "task-1",
      "login-1",
      true,
    );
    await store.getState().respond(true);
    expect(bridge.phoneAgentRespond).toHaveBeenCalledOnce();
  });
  it("listens before snapshot and rejects a stale initial snapshot after a live event", async () => {
    let callback!: (value: PhoneAgentSnapshot) => void;
    let finish!: (value: PhoneAgentSnapshot) => void;
    const cleanup = vi.fn();
    bridge.onPhoneAgentUpdated.mockImplementation(async (cb) => {
      callback = cb;
      return cleanup;
    });
    bridge.phoneAgentSnapshot.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const dispose = startPhoneAgentRuntime();
    await Promise.resolve();
    callback(snapshot({ seq: 8, status: "completed", result: "Done" }));
    finish(snapshot({ seq: 2 }));
    await Promise.resolve();
    expect(store.getState().tasks[0].seq).toBe(8);
    dispose();
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it("cleans up a listener even when unmounted before registration resolves", async () => {
    let finish!: (value: () => void) => void;
    const cleanup = vi.fn();
    bridge.onPhoneAgentUpdated.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const dispose = startPhoneAgentRuntime();
    dispose();
    finish(cleanup);
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(bridge.phoneAgentSnapshot).not.toHaveBeenCalled();
  });
});
