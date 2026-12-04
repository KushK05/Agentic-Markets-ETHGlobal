import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HoldStore, type Hold } from "./holds.js";

const F1 = `0x${"11".repeat(32)}` as const;
const F2 = `0x${"22".repeat(32)}` as const;
const LENDER_A = "0x00000000000000000000000000000000000000aa" as const;
const LENDER_B = "0x00000000000000000000000000000000000000bb" as const;
const NOW = 1_800_000_000;

function hold(over: Partial<Hold> = {}): Hold {
  return { facilityId: F1, placedBy: LENDER_A, reason: "late repayments", evidence: ["0xabc"], placedAt: NOW, ...over };
}

describe("HoldStore", () => {
  it("places a hold and reports the facility as held", () => {
    const s = new HoldStore();
    s.place(hold());
    expect(s.isHeld(F1, NOW)).toBe(true);
    expect(s.isHeld(F2, NOW)).toBe(false);
  });

  it("is idempotent per (facilityId, placedBy): a second place replaces the first", () => {
    const s = new HoldStore();
    s.place(hold());
    s.place(hold({ reason: "updated" }));
    expect(s.list(NOW)).toHaveLength(1);
    expect(s.list(NOW)[0]!.reason).toBe("updated");
  });

  it("keeps holds from two lenders on the same facility apart", () => {
    const s = new HoldStore();
    s.place(hold());
    s.place(hold({ placedBy: LENDER_B }));
    expect(s.list(NOW)).toHaveLength(2);
    expect(s.release(F1, LENDER_A)).toBe(true);
    expect(s.isHeld(F1, NOW)).toBe(true);
  });

  it("matches facility ids and lenders case-insensitively", () => {
    const s = new HoldStore();
    s.place(hold());
    expect(s.isHeld(F1.toUpperCase().replace("0X", "0x") as `0x${string}`, NOW)).toBe(true);
    expect(s.release(F1, LENDER_A.toUpperCase().replace("0X", "0x") as `0x${string}`)).toBe(true);
  });

  it("release returns false when the lender holds nothing on the facility", () => {
    const s = new HoldStore();
    s.place(hold());
    expect(s.release(F1, LENDER_B)).toBe(false);
    expect(s.release(F2, LENDER_A)).toBe(false);
    expect(s.isHeld(F1, NOW)).toBe(true);
  });

  it("ignores expired holds in isHeld and list", () => {
    const s = new HoldStore();
    s.place(hold({ expiresAt: NOW + 60 }));
    expect(s.isHeld(F1, NOW + 59)).toBe(true);
    expect(s.isHeld(F1, NOW + 60)).toBe(false);
    expect(s.list(NOW + 60)).toEqual([]);
  });

  it("persists to a JSON file and reloads it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "holds-")), "nested", "holds.json");
    const s = new HoldStore(file);
    s.place(hold());
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
    const reloaded = new HoldStore(file);
    expect(reloaded.isHeld(F1, NOW)).toBe(true);
    reloaded.release(F1, LENDER_A);
    expect(new HoldStore(file).list(NOW)).toEqual([]);
  });
});
