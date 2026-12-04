import { describe, expect, it } from "vitest";
import { formatCycle, parseOfficerArgs } from "./cli.js";

describe("parseOfficerArgs", () => {
  it("defaults to one cycle", () => {
    expect(parseOfficerArgs([])).toEqual({ mode: "once", dryRun: false, help: false });
  });

  it("reads --watch, --dry-run and a forwarded -- separator", () => {
    expect(parseOfficerArgs(["--", "--watch", "60", "--dry-run"])).toEqual({ mode: "watch", intervalSec: 60, dryRun: true, help: false });
  });

  it("refuses --once with --watch and a bad interval", () => {
    expect(() => parseOfficerArgs(["--once", "--watch", "60"])).toThrow(/exclusive/);
    expect(() => parseOfficerArgs(["--watch", "2"])).toThrow(/seconds/);
  });
});

describe("formatCycle", () => {
  it("prints signals, verdicts with reasons, executed links and the record", () => {
    const text = formatCycle({
      cycleId: "c1",
      signals: [{ kind: "idleTooHigh", detail: "idle 9 of 14", data: {} }],
      proposals: [],
      dropped: [{ reason: "invalid transfer", item: {} }],
      verdicts: [
        { ok: true, action: { kind: "ship_credit", slabs: ["low"], creditUsdc: 2_000_000n, rationale: "idle 9" } },
        { ok: false, action: { kind: "ship_credit", slabs: ["high"], creditUsdc: 3_000_000n, rationale: "chase" }, reason: "slab high is outside the mandate" },
      ],
      executed: [{ kind: "ship_credit", hashscan: "https://hashscan.io/testnet/transaction/0x1" }],
      rationale: "",
      recorded: { seq: 5, rationaleHash: "0xr", hcsSequence: 9 },
    });
    expect(text).toContain("ALLOWED  ship_credit 2 USDC low");
    expect(text).toContain("REJECTED ship_credit 3 USDC high: slab high is outside the mandate");
    expect(text).toContain("DROPPED  invalid transfer");
    expect(text).toContain("https://hashscan.io/testnet/transaction/0x1");
    expect(text).toContain("HCS seq 9");
  });
});
