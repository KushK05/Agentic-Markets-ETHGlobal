import { describe, expect, it } from "vitest";
import { keccak256, toHex, type Hex } from "viem";
import type { ChatModel } from "../llm/types.js";
import { NoProviderError } from "../llm/provider.js";
import { loadMandate } from "./mandate.js";
import { DTO } from "./observe.test.js";
import { toOfficerContext } from "./observe.js";
import { runCycle, type CycleDeps } from "./run.js";
import { memoryState } from "./state.js";
import type { Observation, Signal } from "./types.js";

const NOW = 1_800_000_000;
const TX = keccak256(toHex("ship")) as Hex;
const IDLE_SIGNAL: Signal = { kind: "idleTooHigh", detail: "idle 9 of 14", data: { idleUsdc: "9" } };

function observation(signals: Signal[] = [IDLE_SIGNAL]): Observation {
  return { dto: DTO, context: toOfficerContext(DTO), signals, recentDecisions: [], lastEventSeq: 42, sellerSlabs: { "0xc1": "low" } };
}

function modelReplying(text: string): ChatModel {
  return { provider: "fake", model: "m", chat: async () => ({ text, toolCalls: [], finish: "stop" }) };
}

const PLAN = JSON.stringify({
  actions: [
    { kind: "ship_credit", slabs: ["low"], creditUsdc: "2", rationale: "idle 9 USDC vs floor 2.8" },
    { kind: "ship_credit", slabs: ["high"], creditUsdc: "3", rationale: "chase the 14% slab" },
  ],
});

function deps(over: Partial<CycleDeps> = {}) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const state = memoryState();
  const lines: string[] = [];
  const d: CycleDeps = {
    client: {
      async call<T>(tool: string, args: Record<string, unknown>): Promise<T> {
        calls.push({ tool, args });
        if (tool === "fund_agents") return { mode: "shipped", credit: { strategyHash: `0x${"cc".repeat(32)}`, txHash: TX, hashscan: "h" } } as T;
        if (tool === "record_officer_decision") return { cycleId: args.cycleId, seq: 9, rationaleHash: "0xr", hcsSequence: 77 } as T;
        throw new Error(`unexpected tool ${tool}`);
      },
    },
    observe: async () => observation(),
    model: async () => modelReplying(PLAN),
    mandate: loadMandate({}),
    state,
    stressBps: 500,
    now: () => NOW,
    log: (l) => lines.push(l),
    ...over,
  };
  return { d, calls, state, lines };
}

describe("runCycle", () => {
  it("executes the allowed proposal, records the rejected one with its reason, and saves the state", async () => {
    const { d, calls, state } = deps();
    const r = await runCycle(d, { cycleId: "cyc-1" });
    expect(r.verdicts.map((v) => v.ok)).toEqual([true, false]);
    expect(r.verdicts[1]).toMatchObject({ ok: false, reason: expect.stringMatching(/slab high/) });
    expect(calls.map((c) => c.tool)).toEqual(["fund_agents", "record_officer_decision"]);
    expect(calls[0]!.args).toMatchObject({ slabs: ["low"], creditUsdc: "2000000", idempotencyKey: "officer:cyc-1:0" });

    const recorded = calls[1]!.args;
    expect(recorded).toMatchObject({
      cycleId: "cyc-1",
      idempotencyKey: "officer:cyc-1:decision",
      signals: [IDLE_SIGNAL],
      proposals: [
        { kind: "ship_credit", slabs: ["low"], creditUsdc: "2000000" },
        { kind: "ship_credit", slabs: ["high"], creditUsdc: "3000000" },
      ],
      verdicts: [
        { kind: "ship_credit", ok: true },
        { kind: "ship_credit", ok: false, reason: expect.stringMatching(/slab high/) },
      ],
      executed: [{ kind: "ship_credit", txHash: TX, amount: "2000000" }],
    });
    expect(String(recorded.rationale)).toContain("idle 9 USDC vs floor 2.8");
    expect(r.recorded).toEqual({ seq: 9, rationaleHash: "0xr", hcsSequence: 77 });
    expect(state.current).toMatchObject({ lastCycleAt: NOW, lastEventSeq: 42, sellerSlabs: { "0xc1": "low" } });
  });

  it("applies the policy against the context as it changes within the cycle (idle after the first ship)", async () => {
    // idle 9, capital 14, floor 2.8: 5 + 5 would leave -1, so the second ship is rejected.
    const plan = JSON.stringify({
      actions: [
        { kind: "ship_credit", slabs: ["low"], creditUsdc: "5", rationale: "a" },
        { kind: "ship_credit", slabs: ["low"], creditUsdc: "5", rationale: "b" },
      ],
    });
    const { d } = deps({ model: async () => modelReplying(plan) });
    const r = await runCycle(d, { cycleId: "cyc-2" });
    expect(r.verdicts.map((v) => v.ok)).toEqual([true, false]);
    expect(r.verdicts[1]).toMatchObject({ reason: expect.stringMatching(/idle/) });
  });

  it("dry run proposes and checks but executes and records nothing", async () => {
    const { d, calls, state } = deps();
    const r = await runCycle(d, { cycleId: "cyc-3", dryRun: true });
    expect(r.verdicts.map((v) => v.ok)).toEqual([true, false]);
    expect(r.executed).toEqual([]);
    expect(calls).toEqual([]);
    expect(state.current.lastCycleAt).toBeUndefined();
  });

  it("without a model it records no_op 'model unavailable' and never falls back to a plan", async () => {
    const { d, calls } = deps({
      model: async () => {
        throw new NoProviderError("no LLM available");
      },
    });
    const r = await runCycle(d, { cycleId: "cyc-4" });
    expect(r.proposals).toEqual([{ kind: "no_op", rationale: "model unavailable" }]);
    expect(calls.map((c) => c.tool)).toEqual(["record_officer_decision"]);
  });

  it("skips when there are no signals and the last cycle ran less than 10 minutes ago, unless forced", async () => {
    const { d, calls, state } = deps({ observe: async () => observation([]) });
    state.current.lastCycleAt = NOW - 120;
    const skipped = await runCycle(d, { cycleId: "cyc-5" });
    expect(skipped.skipped).toMatch(/no signals/);
    expect(calls).toEqual([]);
    const forced = await runCycle(d, { cycleId: "cyc-6", force: true });
    expect(forced.skipped).toBeUndefined();
  });

  it("an execution failure is recorded on the decision and does not stop the cycle", async () => {
    const { d, calls } = deps();
    const base = d.client.call.bind(d.client);
    d.client = {
      call: async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
        if (tool === "fund_agents") throw new Error("relay 502");
        return base<T>(tool, args);
      },
    };
    const r = await runCycle(d, { cycleId: "cyc-7" });
    expect(r.executed).toEqual([{ kind: "ship_credit", error: "relay 502" }]);
    expect(calls.at(-1)!.tool).toBe("record_officer_decision");
  });
});
