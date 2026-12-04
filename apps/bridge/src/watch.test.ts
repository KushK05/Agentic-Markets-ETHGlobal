import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { BridgeStore } from "./store.js";
import { memoFor, pollOnce, RETRY_AFTER_MS, type BridgedEvent, type TopUpLog, type WatchDeps } from "./watch.js";

const recipient = "0x00000000000000000000000000000000000a11ce" as Hex;
const ref = `0x${"ab".repeat(32)}` as Hex;
const baseTx = `0x${"11".repeat(32)}` as Hex;

const topUpLog = (over: Partial<TopUpLog> = {}): TopUpLog => ({
  ref,
  hederaRecipient: recipient,
  amount: "2000000",
  reviewed: false,
  baseTx,
  logIndex: 3,
  blockNumber: "105",
  ...over,
});

function harness(over: Partial<WatchDeps> = {}, file?: string) {
  let clock = 1_800_000_000_000;
  const chainLogs: TopUpLog[] = [topUpLog()];
  const paid = new Map<string, string>(); // memo -> tx id (what the mirror node would show)
  const recorded: BridgedEvent[] = [];
  const pay = vi.fn(async (_to: string, _units: bigint, memo: string) => {
    const id = `0.0.900@${paid.size + 1}.0`;
    paid.set(memo, id);
    return id;
  });
  const d: WatchDeps = {
    store: new BridgeStore(file),
    hederaRecipient: recipient,
    hederaRecipientId: "0.0.5005",
    maxUnits: 20_000_000n,
    startBlock: 100n,
    head: async () => 110n,
    logs: async (from, to) => chainLogs.filter((l) => BigInt(l.blockNumber) >= from && BigInt(l.blockNumber) <= to),
    findByMemo: vi.fn(async (memo: string) => paid.get(memo)),
    pay,
    record: vi.fn(async (e: BridgedEvent) => {
      recorded.push(e);
    }),
    now: () => clock,
    ...over,
  };
  return { d, pay, paid, recorded, chainLogs, tick: (ms: number) => (clock += ms) };
}

describe("pollOnce", () => {
  it("pays a TopUp once on Hedera with the c2e memo and records it", async () => {
    const h = harness();
    const r = await pollOnce(h.d);
    expect(r).toMatchObject({ seen: 1, paid: 1, recorded: 1, scannedTo: 110n });
    expect(h.pay).toHaveBeenCalledWith("0.0.5005", 2_000_000n, memoFor(ref));
    expect(memoFor(ref)).toBe(`c2e:${ref}`);
    expect(h.recorded[0]).toMatchObject({
      type: "TreasuryTopUpBridged",
      key: `${baseTx}:3`,
      amount: "2000000",
      txId: "0.0.900@1.0",
      baseExplorer: `https://sepolia.basescan.org/tx/${baseTx}`,
      hashscan: "https://hashscan.io/testnet/transaction/0.0.900@1.0",
    });
  });

  it("is idempotent: the same event seen again (rescan, restart) is not paid twice", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-"));
    const file = join(dir, "bridge.json");
    const h = harness({}, file);
    await pollOnce(h.d);
    await pollOnce(h.d);
    // A restart that rescans the same blocks from a fresh process.
    const restarted = harness({ pay: h.pay, findByMemo: h.d.findByMemo, store: new BridgeStore(file), startBlock: 100n }, file);
    restarted.d.store.setLastBlock(99n);
    await pollOnce(restarted.d);
    expect(h.pay).toHaveBeenCalledTimes(1);
    // Two logs in the same transaction are two events.
    h.chainLogs.push(topUpLog({ logIndex: 4, ref: `0x${"cd".repeat(32)}` }));
    h.d.store.setLastBlock(99n);
    await pollOnce(h.d);
    expect(h.pay).toHaveBeenCalledTimes(2);
  });

  it("checks the mirror before a retry and does not pay again when the first attempt landed", async () => {
    const h = harness();
    // The transfer lands but the call errors (relay timeout): the mirror will show it.
    h.d.pay = vi.fn(async (_to: string, _u: bigint, memo: string) => {
      h.paid.set(memo, "0.0.900@7.0");
      throw new Error("timeout waiting for receipt");
    });
    const first = await pollOnce(h.d);
    expect(first.failed).toBe(1);
    const second = await pollOnce(h.d);
    expect(second.paid).toBe(1);
    expect(h.d.pay).toHaveBeenCalledTimes(1);
    expect(h.d.store.get(`${baseTx}:3`)).toMatchObject({ state: "paid", hederaTxId: "0.0.900@7.0", recorded: true });
  });

  it("waits out the validity window before re-sending a transfer the mirror does not show", async () => {
    const h = harness();
    let fail = true;
    h.d.pay = vi.fn(async (_to: string, _u: bigint, memo: string) => {
      if (fail) throw new Error("INSUFFICIENT_TX_FEE");
      h.paid.set(memo, "0.0.900@8.0");
      return "0.0.900@8.0";
    });
    await pollOnce(h.d);
    fail = false;
    await pollOnce(h.d);
    expect(h.d.pay).toHaveBeenCalledTimes(1);
    h.tick(RETRY_AFTER_MS);
    await pollOnce(h.d);
    expect(h.d.pay).toHaveBeenCalledTimes(2);
    expect(h.d.store.get(`${baseTx}:3`)?.state).toBe("paid");
    expect(h.d.findByMemo).toHaveBeenCalledTimes(3);
  });

  it("rejects an event for another recipient or above the reviewed cap, without paying", async () => {
    const h = harness();
    h.chainLogs.splice(0, 1, topUpLog({ hederaRecipient: "0x00000000000000000000000000000000000b0b00" }), topUpLog({ logIndex: 5, amount: "20000001" }));
    await pollOnce(h.d);
    expect(h.pay).not.toHaveBeenCalled();
    expect(h.d.store.list().map((r) => r.state)).toEqual(["rejected", "rejected"]);
  });

  it("retries the audit record without paying again", async () => {
    let up = false;
    const h = harness({
      record: vi.fn(async () => {
        if (!up) throw new Error("mcp down");
      }),
    });
    await pollOnce(h.d);
    expect(h.d.store.get(`${baseTx}:3`)).toMatchObject({ state: "paid", recorded: false });
    up = true;
    const r = await pollOnce(h.d);
    expect(r.recorded).toBe(1);
    expect(h.pay).toHaveBeenCalledTimes(1);
  });

  it("scans in bounded ranges from the deployment block", async () => {
    const ranges: [bigint, bigint][] = [];
    const h = harness({
      head: async () => 2_600n,
      logs: async (from, to) => {
        ranges.push([from, to]);
        return [];
      },
    });
    await pollOnce(h.d);
    expect(ranges).toEqual([
      [100n, 1_099n],
      [1_100n, 2_099n],
      [2_100n, 2_600n],
    ]);
    expect(h.d.store.lastBlock).toBe(2_600n);
  });
});
