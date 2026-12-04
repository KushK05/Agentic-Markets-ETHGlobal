import request from "supertest";
import type { Address, Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { loadBridgeConfig, reserveAccount } from "./config.js";
import { createBridgeApp, type BridgeAppDeps, type SignedMetaTx } from "./server.js";

const account = "0x00000000000000000000000000000000000000aa" as Address;
const topUp = "0x1111111111111111111111111111111111111111" as Address;
const usdc = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as Address;
const other = "0x9999999999999999999999999999999999999999" as Address;
const SEL = { topUpInstant: "0x11111111" as Hex, usdcApprove: "0x095ea7b3" as Hex, topUpReviewed: "0x22222222" as Hex };
const H = { requestAndApprove: "0xde0df793" as Hex, approveMeta: "0x532abced" as Hex, cancelMeta: "0x4420bbdc" as Hex, guardBatch: "0xc696bdee" as Hex };

const meta = (handlerSelector: Hex, target: Address, executionSelector: Hex, over: { handlerContract?: Address; txId?: bigint } = {}): SignedMetaTx => ({
  txRecord: { txId: over.txId ?? 0n, params: { target, executionSelector } },
  params: { handlerContract: over.handlerContract ?? account, handlerSelector, signer: other },
});

function deps(over: Partial<BridgeAppDeps> = {}) {
  const submit = vi.fn(async () => ({ hash: `0x${"cc".repeat(32)}` as Hex, txId: 12n }));
  const record = vi.fn(async () => {});
  const d: BridgeAppDeps = {
    account,
    topUp,
    usdc,
    selectors: SEL,
    handlerKind: (s) => {
      const k = Object.entries(H).find(([, v]) => v === s)?.[0];
      if (!k) throw new Error("unknown");
      return k;
    },
    parse: (json) => {
      if (!json || typeof json !== "object") throw new Error("missing");
      const m = json as SignedMetaTx;
      return { ...m, txRecord: { ...m.txRecord, txId: BigInt(m.txRecord.txId) } };
    },
    existing: async (txId) => (txId === 7n ? { target: topUp, executionSelector: SEL.topUpReviewed, status: "PENDING" } : txId === 8n ? { target: topUp, executionSelector: SEL.topUpReviewed, status: "COMPLETED" } : txId === 9n ? { target: usdc, executionSelector: SEL.usdcApprove, status: "PENDING" } : undefined),
    submit,
    record,
    status: async () => ({ account, open: true }),
    bridged: () => [],
    corsOrigins: ["http://localhost:3000"],
    ...over,
  };
  return { d, submit, record, app: createBridgeApp(d) };
}

// bigints travel as JSON numbers in these fakes only; the live parser is the treasury package's fromWire.
const send = (app: ReturnType<typeof createBridgeApp>, m: SignedMetaTx) =>
  request(app)
    .post("/meta/submit")
    .send(JSON.parse(JSON.stringify({ metaTx: m }, (_k, v: unknown) => (typeof v === "bigint" ? Number(v) : v))));

describe("POST /meta/submit", () => {
  it("submits an officer's instant top-up and the owner's USDC allowance", async () => {
    const { app, submit } = deps();
    const r = await send(app, meta(H.requestAndApprove, topUp, SEL.topUpInstant)).expect(200);
    expect(r.body).toMatchObject({ kind: "requestAndApprove", txHash: `0x${"cc".repeat(32)}`, txId: "12" });
    expect(r.body.explorer).toBe(`https://sepolia.basescan.org/tx/0x${"cc".repeat(32)}`);
    await send(app, meta(H.requestAndApprove, usdc, SEL.usdcApprove)).expect(200);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("refuses a meta-transaction for a foreign account or a foreign target", async () => {
    const { app, submit } = deps();
    await send(app, meta(H.requestAndApprove, topUp, SEL.topUpInstant, { handlerContract: other })).expect(403);
    await send(app, meta(H.requestAndApprove, other, SEL.topUpInstant)).expect(403);
    await send(app, meta(H.requestAndApprove, usdc, "0xa9059cbb")).expect(403); // USDC transfer
    await send(app, meta(H.requestAndApprove, topUp, SEL.topUpReviewed)).expect(403); // reviewed must be time-locked
    await send(app, meta(H.guardBatch, account, "0x0be9292f")).expect(403); // config batches never go through the bridge
    await send(app, meta("0xdeadbeef", topUp, SEL.topUpInstant)).expect(403);
    expect(submit).not.toHaveBeenCalled();
  });

  it("approves or cancels only a pending reviewed top-up, and records it", async () => {
    const { app, submit, record } = deps();
    await send(app, meta(H.approveMeta, topUp, SEL.topUpReviewed, { txId: 7n })).expect(200);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: "TreasuryTopUpApproved", bloxTxId: "7", key: "TreasuryTopUpApproved:7" }));
    await send(app, meta(H.cancelMeta, topUp, SEL.topUpReviewed, { txId: 7n })).expect(200);
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ type: "TreasuryTopUpCancelled" }));
    await send(app, meta(H.approveMeta, topUp, SEL.topUpReviewed, { txId: 8n })).expect(409);
    await send(app, meta(H.approveMeta, topUp, SEL.topUpReviewed, { txId: 9n })).expect(403);
    await send(app, meta(H.cancelMeta, topUp, SEL.topUpReviewed, { txId: 404n })).expect(404);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("answers 400 for a malformed body and 502 when the chain refuses", async () => {
    const { app } = deps({ submit: async () => Promise.reject(new Error("NoPermission(0xabc)")) });
    await request(app).post("/meta/submit").send({}).expect(400);
    const r = await send(app, meta(H.requestAndApprove, topUp, SEL.topUpInstant)).expect(502);
    expect(r.body.error).toMatch(/NoPermission/);
  });
});

describe("GET /status and POST /meta/build", () => {
  it("returns the treasury snapshot and bridged top-ups with both links", async () => {
    const { app } = deps({
      bridged: () => [
        {
          key: "k",
          ref: `0x${"ab".repeat(32)}`,
          hederaRecipient: account,
          amount: "2000000",
          reviewed: false,
          baseTx: `0x${"11".repeat(32)}`,
          logIndex: 0,
          blockNumber: "1",
          state: "paid",
          seenAt: "t",
          attempts: 1,
          hederaTxId: "0.0.9@1.2",
          paidAt: "t2",
          recorded: true,
        },
      ],
    });
    const r = await request(app).get("/status").set("Origin", "http://localhost:3000").expect(200);
    expect(r.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(r.body).toMatchObject({ account, open: true });
    expect(r.body.bridged[0]).toMatchObject({
      baseExplorer: `https://sepolia.basescan.org/tx/0x${"11".repeat(32)}`,
      hashscan: "https://hashscan.io/testnet/transaction/0.0.9@1.2",
    });
  });

  it("validates build requests", async () => {
    const build = vi.fn(async () => ({ unsigned: {}, typedData: {} }));
    const { app } = deps({ build });
    await request(app).post("/meta/build").send({ kind: "approve", txId: "7" }).expect(200);
    await request(app).post("/meta/build").send({ kind: "allowance", amountUsdc: "40" }).expect(200);
    await request(app).post("/meta/build").send({ kind: "allowance", amountUsdc: "-1" }).expect(400);
    await request(app).post("/meta/build").send({ kind: "transfer" }).expect(400);
    expect(build).toHaveBeenCalledTimes(2);
  });
});

describe("config", () => {
  it("reads the reserve as an account id or a demo account prefix", () => {
    expect(reserveAccount({})).toBeUndefined();
    expect(reserveAccount({ BRIDGE_RESERVE_ACCOUNT: "0.0.77", BRIDGE_RESERVE_KEY: "k" })).toEqual({ accountId: "0.0.77", privateKey: "k" });
    expect(reserveAccount({ BRIDGE_RESERVE_ACCOUNT: "coordinator", COORDINATOR_ID: "0.0.5", COORDINATOR_KEY: "k5" })).toEqual({ accountId: "0.0.5", privateKey: "k5" });
    expect(() => reserveAccount({ BRIDGE_RESERVE_ACCOUNT: "0.0.77" })).toThrow(/BRIDGE_RESERVE_KEY/);
    expect(() => reserveAccount({ BRIDGE_RESERVE_ACCOUNT: "LENDER_Z" })).toThrow(/LENDER_Z_ID/);
  });

  it("defaults the port, poll interval and CORS origin", () => {
    const c = loadBridgeConfig({});
    expect(c.port).toBe(4040);
    expect(c.pollMs).toBe(10_000);
    expect(c.corsOrigins).toEqual(["http://localhost:3000"]);
    expect(c.mcp).toBeUndefined();
    expect(loadBridgeConfig({ MCP_OPERATOR_TOKEN: "t" }).mcp?.base.href).toBe("http://localhost:4030/mcp");
  });
});
