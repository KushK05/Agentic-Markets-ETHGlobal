import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";
import { formatUsdcUnits, parseUsdcUnits, readTreasuryConfig, readTreasuryRecord, writeTreasuryRecord, type TreasuryRecord } from "./config.js";

const account = "0x00000000000000000000000000000000000000aA" as Address;
const topUp = "0x1111111111111111111111111111111111111111" as Address;
const officer = "0x2222222222222222222222222222222222222222" as Address;
const ref = `0x${"ab".repeat(32)}` as Hex;

describe("readTreasuryConfig", () => {
  it("reads section 8 and normalises keys and addresses", () => {
    const cfg = readTreasuryConfig({
      BASE_USDC: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
      TREASURY_BROADCASTER_KEY: "11".repeat(32),
      TREASURY_OFFICER_KEY: `0x${"22".repeat(32)}`,
      TREASURY_RECOVERY_ADDRESS: officer,
    });
    expect(cfg.rpcUrl).toBe("https://sepolia.base.org");
    expect(cfg.usdc).toBe("0x036CbD53842c5426634e7929541eC2318f3dCF7e");
    expect(cfg.broadcasterKey).toBe(`0x${"11".repeat(32)}`);
    expect(cfg.ownerKey).toBeUndefined();
    expect(cfg.timeLockPeriodSec).toBe(86_400n);
  });

  it("rejects malformed values", () => {
    expect(() => readTreasuryConfig({ BASE_USDC: "0x123" })).toThrow(/BASE_USDC/);
    expect(() => readTreasuryConfig({ TREASURY_OFFICER_KEY: "0xdead" })).toThrow(/TREASURY_OFFICER_KEY/);
    expect(() => readTreasuryConfig({ TREASURY_TIMELOCK_SEC: "1d" })).toThrow(/TREASURY_TIMELOCK_SEC/);
  });

  it("round-trips treasury.json", () => {
    const cfg = readTreasuryConfig({}, mkdtempSync(join(tmpdir(), "treasury-")));
    expect(readTreasuryRecord(cfg)).toBeUndefined();
    const rec: TreasuryRecord = {
      chainId: 84532,
      account,
      factory: topUp,
      implementation: topUp,
      owner: officer,
      broadcaster: officer,
      recovery: officer,
      timeLockPeriodSec: "86400",
      mintTx: ref,
      mintedBlock: "1",
    };
    writeTreasuryRecord(cfg, rec);
    expect(readTreasuryRecord(cfg)).toEqual(rec);
  });
});

describe("USDC units", () => {
  it("parses and formats 6-decimal amounts", () => {
    expect(parseUsdcUnits("40")).toBe(40_000_000n);
    expect(parseUsdcUnits("0.5")).toBe(500_000n);
    expect(formatUsdcUnits(2_500_000n)).toBe("2.5");
    expect(formatUsdcUnits(20_000_000n)).toBe("20");
    expect(() => parseUsdcUnits("1.0000001")).toThrow();
    expect(() => parseUsdcUnits("-1")).toThrow();
  });
});

