import { describe, expect, it } from "vitest";
import { loadMandate } from "./mandate.js";
import { observe, toOfficerContext, type ReadApi } from "./observe.js";
import { emptyState } from "./state.js";
import type { OfficerContextDto } from "./types.js";

const SELLER = "0x00000000000000000000000000000000000000C1";
const RCV = `0x${"ab".repeat(32)}` as const;

export const DTO: OfficerContextDto = {
  lender: "0x00000000000000000000000000000000000000A9",
  now: 1_800_000_000,
  walletUsdc: "10000000",
  committedUsdc: "1000000",
  idle: "9000000",
  lent: "4000000",
  capital: "14000000",
  openStrategies: [{ strategyHash: `0x${"cc".repeat(32)}`, kind: "credit", slabs: ["low"], sellers: [], usdc: "1000000" }],
  positionsByFacility: { [RCV]: "4000000" },
  exposureBySeller: { [SELLER]: "4000000" },
  overdueEligible: [RCV],
  holds: [],
  heldFacilities: [],
  actionsLastHour: 1,
  dataSpentToday: "0",
  apr: { base: 3, credit: 10, blended: 5 },
};

describe("toOfficerContext", () => {
  it("turns unit strings into bigints", () => {
    expect(toOfficerContext(DTO)).toMatchObject({
      capital: 14_000_000n,
      idle: 9_000_000n,
      exposureBySeller: { [SELLER]: 4_000_000n },
      positionsByFacility: { [RCV]: 4_000_000n },
      openStrategies: [{ kind: "credit", slabs: ["low"] }],
      actionsLastHour: 1,
      dataSpentToday: 0n,
    });
  });
});

describe("observe", () => {
  it("merges context, new events, seller slabs and the stored price sample into signals", async () => {
    const calls: string[] = [];
    const client = { call: async <T>(tool: string) => (calls.push(tool), DTO as T) };
    const read: ReadApi = {
      events: async () => [{ type: "Repaid", seq: 7, ts: new Date().toISOString(), id: RCV, amount: "1000000" }],
      agents: async () => [{ address: SELLER, label: "s", role: "seller", score: 640, slab: "medium" }],
      decisions: async () => [{ cycleId: "c0", at: "t", verdicts: [], executed: [] }],
    };
    const state = {
      ...emptyState(),
      lastEventSeq: 3,
      sellerSlabs: { [SELLER.toLowerCase()]: "low" },
      priceSamples: [{ asOf: "t", prices: [{ symbol: "HBAR", price: 0.2, change24hPct: -9 }] }],
    };
    const o = await observe({ client, read, mandate: loadMandate({}), state, stressBps: 500 });
    expect(calls).toEqual(["get_officer_context"]);
    expect(o.signals.map((s) => s.kind)).toEqual(["repaidOnTime", "overdueEligible", "scoreDrop", "idleTooHigh", "marketStress"]);
    expect(o.lastEventSeq).toBe(7);
    expect(o.sellerSlabs).toEqual({ [SELLER.toLowerCase()]: "medium" });
    expect(o.recentDecisions).toHaveLength(1);
    expect(o.price?.prices[0]?.symbol).toBe("HBAR");
  });
});
