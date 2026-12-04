import { describe, expect, it } from "vitest";
import { loadMandate } from "./mandate.js";
import { DTO } from "./observe.test.js";
import { situationReport, SYSTEM_PROMPT } from "./prompt.js";

describe("situationReport", () => {
  it("shows every amount as decimal USDC and includes mandate, signals, past verdicts and the price sample", () => {
    const report = JSON.parse(
      situationReport({
        dto: DTO,
        mandate: loadMandate({}),
        signals: [{ kind: "idleTooHigh", detail: "idle 9 of 14", data: { idleUsdc: "9" } }],
        recentDecisions: [{ cycleId: "c1", at: "t", verdicts: [{ kind: "ship_credit", ok: false, reason: "slab high is outside the mandate" }], executed: [] }],
        price: { asOf: "t", prices: [{ symbol: "HBAR", price: 0.27, change24hPct: 1 }] },
      }),
    );
    expect(report.context).toMatchObject({ walletUsdc: "10", idleUsdc: "9", capitalUsdc: "14", exposureBySellerUsdc: { "0x00000000000000000000000000000000000000C1": "4" } });
    expect(report.mandate).toMatchObject({ maxShipUsdc: "5", minIdlePct: 20, instantTopUpMaxUsdc: "2", reviewedTopUpMaxUsdc: "20" });
    expect(report.recentDecisions[0].verdicts[0].reason).toMatch(/outside the mandate/);
    expect(report.latestPriceFeed.prices[0].symbol).toBe("HBAR");
    expect(report.signals[0].kind).toBe("idleTooHigh");
  });

  it("the system prompt lists the whole action menu", () => {
    for (const k of ["ship_credit", "dock_strategy", "place_hold", "release_hold", "mark_overdue", "request_topup", "buy_data", "no_op"]) {
      expect(SYSTEM_PROMPT).toContain(k);
    }
  });
});
