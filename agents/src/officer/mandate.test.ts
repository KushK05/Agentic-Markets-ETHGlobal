import { describe, expect, it } from "vitest";
import { accountPrefix, checkTopUpCaps, loadCheckedMandate, loadMandate, parseUsdc } from "./mandate.js";

describe("parseUsdc", () => {
  it("parses decimal USDC into 6-decimal units", () => {
    expect(parseUsdc("2", "x")).toBe(2_000_000n);
    expect(parseUsdc("0.50", "x")).toBe(500_000n);
    expect(parseUsdc("1.000001", "x")).toBe(1_000_001n);
  });

  it("refuses negatives, more than 6 decimals and junk", () => {
    for (const bad of ["-1", "1.0000001", "abc", "", "1e6"]) expect(() => parseUsdc(bad, "X")).toThrow(/X/);
  });
});

describe("loadMandate", () => {
  it("uses the section 8 defaults", () => {
    expect(loadMandate({})).toEqual({
      allowedSlabs: ["low", "medium"],
      maxActionUsdc: 5_000_000n,
      maxSellerShareBps: 4000,
      minIdleBps: 2000,
      maxActionsPerHour: 6,
      dataBudgetDailyUsdc: 500_000n,
      instantTopUpUsdc: 2_000_000n,
      reviewedTopUpUsdc: 20_000_000n,
    });
  });

  it("reads the OFFICER_* and TOPUP_* variables", () => {
    const m = loadMandate({ OFFICER_ALLOWED_SLABS: "low", OFFICER_MAX_ACTION_USDC: "3.5", TOPUP_SMALL_CAP_USDC: "1", TOPUP_LARGE_CAP_USDC: "10" });
    expect(m).toMatchObject({ allowedSlabs: ["low"], maxActionUsdc: 3_500_000n, instantTopUpUsdc: 1_000_000n, reviewedTopUpUsdc: 10_000_000n });
  });

  it("rejects an unknown slab and an out-of-range integer", () => {
    expect(() => loadMandate({ OFFICER_ALLOWED_SLABS: "low,junk" })).toThrow(/junk/);
    expect(() => loadMandate({ OFFICER_MAX_SELLER_SHARE_BPS: "20000" })).toThrow(/OFFICER_MAX_SELLER_SHARE_BPS/);
  });
});

describe("top-up caps", () => {
  it("accepts matching caps and refuses a mismatch", () => {
    const m = loadMandate({});
    expect(() => checkTopUpCaps(m, { small: 2_000_000n, large: 20_000_000n })).not.toThrow();
    expect(() => checkTopUpCaps(m, { small: 3_000_000n, large: 20_000_000n })).toThrow(/SMALL_CAP/);
  });

  it("reads the deployed caps only when TOPUP_ADDRESS is set", async () => {
    let reads = 0;
    const read = async () => (reads++, { small: 2_000_000n, large: 20_000_000n });
    await loadCheckedMandate({}, read);
    expect(reads).toBe(0);
    await loadCheckedMandate({ TOPUP_ADDRESS: "0x0000000000000000000000000000000000000001" }, read);
    expect(reads).toBe(1);
    await expect(loadCheckedMandate({ TOPUP_ADDRESS: "0x01", TOPUP_LARGE_CAP_USDC: "15" }, read)).rejects.toThrow(/LARGE_CAP/);
  });
});

describe("accountPrefix", () => {
  it("maps lenderA and LENDER_A to LENDER_A", () => {
    expect(accountPrefix("lenderA")).toBe("LENDER_A");
    expect(accountPrefix("LENDER_A")).toBe("LENDER_A");
    expect(accountPrefix("lenderB")).toBe("LENDER_B");
  });
});
