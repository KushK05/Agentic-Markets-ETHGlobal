import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { bridgeSubmitter, liveTreasuryPort, treasuryPortFrom, type TreasuryOps } from "./treasury.js";

const ref = `0x${"ab".repeat(32)}` as Hex;
const signed = { params: { nonce: 1n }, signature: "0x01" } as unknown as Awaited<ReturnType<TreasuryOps["signInstant"]>>;

function ops(): TreasuryOps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    signInstant: vi.fn(async (amount: bigint, r: Hex) => {
      calls.push(`sign ${amount} ${r}`);
      return signed;
    }),
    submit: vi.fn(async (s) => {
      calls.push(`submit ${s === signed}`);
      return { txHash: "0xaaa" };
    }),
    requestReviewed: vi.fn(async (amount: bigint) => {
      calls.push(`reviewed ${amount}`);
      return { hash: "0xbbb", txId: 9n };
    }),
  };
}

describe("treasuryPortFrom", () => {
  it("instant: the officer signs and the bridge submits", async () => {
    const o = ops();
    const r = await treasuryPortFrom(o).requestTopUp("instant", 2_000_000n, ref);
    expect(o.calls).toEqual([`sign 2000000 ${ref}`, "submit true"]);
    expect(r).toEqual({ txHash: "0xaaa", explorer: "https://sepolia.basescan.org/tx/0xaaa" });
  });

  it("reviewed: the officer requests the time-locked call and reports the pending tx id", async () => {
    const o = ops();
    const r = await treasuryPortFrom(o).requestTopUp("reviewed", 15_000_000n, ref);
    expect(o.calls).toEqual(["reviewed 15000000"]);
    expect(r).toEqual({ txHash: "0xbbb", explorer: "https://sepolia.basescan.org/tx/0xbbb", txId: "9" });
  });
});

describe("bridgeSubmitter", () => {
  it("posts the signed meta-transaction as JSON (bigints as strings)", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ txHash: "0xccc" }));
    const r = await bridgeSubmitter("http://127.0.0.1:4040", fetchImpl)(signed);
    expect(r).toEqual({ txHash: "0xccc" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:4040/meta/submit");
    expect(JSON.parse(String(init!.body))).toEqual({ metaTx: { params: { nonce: "1" }, signature: "0x01" } });
  });

  it("throws when the bridge refuses", async () => {
    const fetchImpl = async () => Response.json({ error: "REF_USED" }, { status: 409 });
    await expect(bridgeSubmitter("http://127.0.0.1:4040", fetchImpl)(signed)).rejects.toThrow(/HTTP 409.*REF_USED/);
  });
});

describe("liveTreasuryPort", () => {
  it("is absent without the officer key", () => {
    expect(liveTreasuryPort({})).toBeUndefined();
  });
});
