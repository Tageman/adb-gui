import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileRunStepDetail } from "@/lib/mobileRunAgent";

const bridge = vi.hoisted(() => ({ mobileRunStepDetail: vi.fn() }));
vi.mock("@/lib/mobileRunAgent", () => bridge);
import { mobileRunDetailKey, useMobileRunTrace } from "./mobileRunTrace";

const detail: MobileRunStepDetail = { callId: "call-1", roundId: "round-1", tool: "click", arguments: "{}",
  analysis: "Find search", plan: "", role: "FastAgent", state: "running", startedAt: 100,
  endedAt: null, durationMs: null, summary: "", truncated: false, seq: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  useMobileRunTrace.setState({ entries: {}, versions: {} });
});

describe("MobileRun step details", () => {
  it("deduplicates fetches and refreshes only after a newer revision", async () => {
    bridge.mobileRunStepDetail.mockResolvedValue(detail);
    const store = useMobileRunTrace.getState;
    await Promise.all([store().load("task", "call-1"), store().load("task", "call-1")]);
    expect(bridge.mobileRunStepDetail).toHaveBeenCalledTimes(1);
    await store().load("task", "call-1");
    expect(bridge.mobileRunStepDetail).toHaveBeenCalledTimes(1);
    store().changed("task", "call-1", 2);
    store().changed("task", "call-1", 1);
    bridge.mobileRunStepDetail.mockResolvedValue({ ...detail, state: "succeeded", seq: 2 });
    await store().load("task", "call-1");
    expect(store().entries[mobileRunDetailKey("task", "call-1")].value?.state).toBe("succeeded");
    expect(bridge.mobileRunStepDetail).toHaveBeenCalledTimes(2);
  });

  it("does not resurrect cleared task details when a fetch completes late", async () => {
    let resolve: (value: MobileRunStepDetail) => void = () => {};
    bridge.mobileRunStepDetail.mockImplementation(() => new Promise<MobileRunStepDetail>((done) => { resolve = done; }));
    const pending = useMobileRunTrace.getState().load("task", "call-1");
    useMobileRunTrace.getState().retain([]);
    resolve(detail);
    await pending;
    expect(useMobileRunTrace.getState().entries).toEqual({});
  });

  it("keeps lookup failures retryable and separates the same call ID in two tasks", async () => {
    bridge.mobileRunStepDetail.mockRejectedValueOnce({ code: "mobileRunAgent.protocol" }).mockResolvedValue(detail);
    const store = useMobileRunTrace.getState;
    await store().load("task-a", "call-1");
    expect(store().entries[mobileRunDetailKey("task-a", "call-1")].error).toBeTruthy();
    await store().load("task-a", "call-1", true);
    await store().load("task-b", "call-1");
    store().retain(["task-b"]);
    expect(Object.keys(store().entries)).toEqual([mobileRunDetailKey("task-b", "call-1")]);
  });
});
