import { describe, expect, it } from "vitest";
import {
  checkOfficerAction,
  type OfficerAction,
  type OfficerContext,
  type OfficerMandate,
} from "./officerPolicy.js";

const U = 1_000_000n; // 1 USDC
const SELLER_A = "0x00000000000000000000000000000000000000a1" as const;
const SELLER_B = "0x00000000000000000000000000000000000000b2" as const;
const SELLER_C = "0x00000000000000000000000000000000000000c3" as const;
const SELLER_D = "0x00000000000000000000000000000000000000d4" as const;
const FAC = `0x${"aa".repeat(32)}` as const;
const FAC2 = `0x${"bb".repeat(32)}` as const;
const STRAT = `0x${"cc".repeat(32)}` as const;
const RCV = `0x${"dd".repeat(32)}` as const;

function mandate(over: Partial<OfficerMandate> = {}): OfficerMandate {
  return {
    allowedSlabs: ["low", "medium"],
    maxActionUsdc: 5n * U,
    maxSellerShareBps: 4000,
    minIdleBps: 2000,
    maxActionsPerHour: 6,
    dataBudgetDailyUsdc: 500_000n,
    instantTopUpUsdc: 2n * U,
    reviewedTopUpUsdc: 20n * U,
    ...over,
  };
}

function ctx(over: Partial<OfficerContext> = {}): OfficerContext {
  return {
    now: 1_800_000_000,
    capital: 20n * U,
    idle: 15n * U,
    exposureBySeller: { [SELLER_A]: 2n * U },
    openStrategies: [{ strategyHash: STRAT, kind: "credit", slabs: ["low"] }],
    overdueEligible: [RCV],
    positionsByFacility: { [FAC]: 3n * U },
    heldFacilities: [],
    actionsLastHour: 0,
    dataSpentToday: 0n,
    ...over,
  };
}

const ship = (over: Partial<Extract<OfficerAction, { kind: "ship_credit" }>> = {}): OfficerAction => ({
  kind: "ship_credit",
  slabs: ["low"],
  creditUsdc: 2n * U,
  rationale: "r",
  ...over,
});

function reason(a: OfficerAction, m = mandate(), c = ctx(), price?: bigint): string {
  const v = checkOfficerAction(a, m, c, price === undefined ? undefined : { dataPriceUsdc: price });
  if (v.ok) throw new Error("expected a rejection");
  return v.reason;
}

describe("checkOfficerAction: rate limit", () => {
  it("rejects any action once actionsLastHour reaches maxActionsPerHour", () => {
    expect(reason(ship(), mandate(), ctx({ actionsLastHour: 6 }))).toMatch(/actions per hour/);
  });

  it("still allows no_op at the rate limit", () => {
    const v = checkOfficerAction({ kind: "no_op", rationale: "quiet" }, mandate(), ctx({ actionsLastHour: 99 }));
    expect(v.ok).toBe(true);
  });
});

describe("checkOfficerAction: ship_credit", () => {
  it("allows a ship inside the mandate", () => {
    expect(checkOfficerAction(ship({ sellers: [SELLER_A] }), mandate(), ctx())).toEqual({
      ok: true,
      action: ship({ sellers: [SELLER_A] }),
    });
  });

  it("rejects a slab outside allowedSlabs", () => {
    expect(reason(ship({ slabs: ["low", "high"] }))).toMatch(/slab high/);
  });

  it("rejects an empty slab list", () => {
    expect(reason(ship({ slabs: [] }))).toMatch(/slab/);
  });

  it("rejects creditUsdc above maxActionUsdc", () => {
    expect(reason(ship({ creditUsdc: 6n * U }))).toMatch(/maxActionUsdc/);
  });

  it("rejects a zero amount", () => {
    expect(reason(ship({ creditUsdc: 0n }))).toMatch(/positive/);
  });

  it("rejects a ship that leaves idle below minIdleBps of capital", () => {
    // capital 20, min idle 20% = 4; idle 8 - 5 = 3 < 4
    expect(reason(ship({ creditUsdc: 5n * U }), mandate(), ctx({ idle: 8n * U }))).toMatch(/idle/);
  });

  it("allows a ship that leaves idle exactly at the floor", () => {
    expect(checkOfficerAction(ship({ creditUsdc: 4n * U }), mandate(), ctx({ idle: 8n * U })).ok).toBe(true);
  });

  it("rejects a named seller whose exposure would exceed maxSellerShareBps", () => {
    // cap 40% of 20 = 8; A has 2, +5 = 7 ok; with 4 existing, +5 = 9 > 8
    expect(
      reason(ship({ creditUsdc: 5n * U, sellers: [SELLER_A] }), mandate(), ctx({ exposureBySeller: { [SELLER_A]: 4n * U } })),
    ).toMatch(/seller/);
  });

  it("looks up seller exposure case-insensitively", () => {
    const upper = SELLER_A.toUpperCase().replace("0X", "0x");
    expect(
      reason(ship({ creditUsdc: 5n * U, sellers: [SELLER_A] }), mandate(), ctx({ exposureBySeller: { [upper]: 4n * U } })),
    ).toMatch(/seller/);
  });

  it("rejects more than 3 sellers", () => {
    expect(reason(ship({ sellers: [SELLER_A, SELLER_B, SELLER_C, SELLER_D] }))).toMatch(/3 sellers/);
  });
});

describe("checkOfficerAction: dock_strategy", () => {
  it("allows docking one of the lender's open strategies", () => {
    expect(checkOfficerAction({ kind: "dock_strategy", strategyHash: STRAT, rationale: "r" }, mandate(), ctx()).ok).toBe(true);
  });

  it("rejects a strategy that is not open for this lender", () => {
    expect(reason({ kind: "dock_strategy", strategyHash: FAC, rationale: "r" })).toMatch(/not one of/);
  });
});

describe("checkOfficerAction: place_hold", () => {
  const place = (over: Partial<Extract<OfficerAction, { kind: "place_hold" }>> = {}): OfficerAction => ({
    kind: "place_hold",
    facilityId: FAC,
    reason: "late",
    evidence: ["0x1"],
    rationale: "r",
    ...over,
  });

  it("allows a hold on a facility the lender has a position in", () => {
    expect(checkOfficerAction(place(), mandate(), ctx()).ok).toBe(true);
  });

  it("rejects a facility without a position", () => {
    expect(reason(place({ facilityId: FAC2 }))).toMatch(/no position/);
  });

  it("rejects a zero position", () => {
    expect(reason(place(), mandate(), ctx({ positionsByFacility: { [FAC]: 0n } }))).toMatch(/no position/);
  });

  it("rejects a facility that is already held", () => {
    expect(reason(place(), mandate(), ctx({ heldFacilities: [FAC] }))).toMatch(/already held/);
  });

  it("rejects empty evidence", () => {
    expect(reason(place({ evidence: [] }))).toMatch(/evidence/);
  });
});

describe("checkOfficerAction: release_hold", () => {
  it("allows releasing a held facility", () => {
    const v = checkOfficerAction({ kind: "release_hold", facilityId: FAC, rationale: "r" }, mandate(), ctx({ heldFacilities: [FAC] }));
    expect(v.ok).toBe(true);
  });

  it("rejects a facility this lender does not hold", () => {
    expect(reason({ kind: "release_hold", facilityId: FAC, rationale: "r" })).toMatch(/not held/);
  });
});

describe("checkOfficerAction: mark_overdue", () => {
  it("allows an eligible receivable", () => {
    expect(checkOfficerAction({ kind: "mark_overdue", receivableId: RCV, rationale: "r" }, mandate(), ctx()).ok).toBe(true);
  });

  it("rejects an id that is not eligible", () => {
    expect(reason({ kind: "mark_overdue", receivableId: FAC, rationale: "r" })).toMatch(/not eligible/);
  });
});

describe("checkOfficerAction: request_topup", () => {
  const topup = (amountUsdc: bigint): OfficerAction => ({ kind: "request_topup", amountUsdc, rationale: "r" });

  it("routes an amount at or below instantTopUpUsdc as instant", () => {
    expect(checkOfficerAction(topup(2n * U), mandate(), ctx())).toEqual({ ok: true, action: topup(2n * U), route: "instant" });
  });

  it("routes an amount above instantTopUpUsdc as reviewed", () => {
    expect(checkOfficerAction(topup(15n * U), mandate(), ctx())).toEqual({ ok: true, action: topup(15n * U), route: "reviewed" });
  });

  it("rejects an amount above reviewedTopUpUsdc", () => {
    expect(reason(topup(21n * U))).toMatch(/reviewedTopUpUsdc/);
  });

  it("rejects a zero amount", () => {
    expect(reason(topup(0n))).toMatch(/positive/);
  });
});

describe("checkOfficerAction: buy_data", () => {
  const buy: OfficerAction = { kind: "buy_data", service: "price-feed", rationale: "r" };

  it("allows a purchase inside the daily data budget", () => {
    expect(checkOfficerAction(buy, mandate(), ctx({ dataSpentToday: 400_000n }), { dataPriceUsdc: 100_000n }).ok).toBe(true);
  });

  it("rejects a purchase that would exceed the daily data budget", () => {
    expect(reason(buy, mandate(), ctx({ dataSpentToday: 450_000n }), 100_000n)).toMatch(/data budget/);
  });

  it("rejects when the caller does not know the price", () => {
    expect(reason(buy)).toMatch(/price/);
  });
});

describe("checkOfficerAction: no_op", () => {
  it("always allows no_op", () => {
    expect(checkOfficerAction({ kind: "no_op", rationale: "nothing to do" }, mandate(), ctx()).ok).toBe(true);
  });
});
