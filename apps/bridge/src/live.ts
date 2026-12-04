/** Wires the bridge to Base Sepolia (treasury, broadcaster) and the MCP server. */
import type { Env } from "@casheth/shared";
import {
  TOPUP_INSTANT_SELECTOR,
  TOPUP_REVIEWED_SELECTOR,
  USDC_APPROVE_SELECTOR,
  buildApproval,
  buildCancellation,
  buildUsdcApproval,
  fromWire,
  handlerKind,
  parseUsdcUnits,
  publicClientFor,
  readTopUpRecord,
  readTreasuryConfig,
  readTreasuryRecord,
  readerFor,
  submitSigned,
  toWire,
  treasuryStatus,
  txStatusName,
  walletFor,
  type TreasuryStatus,
} from "@casheth/treasury";
import { getAddress } from "viem";
import type { BridgeConfig } from "./config.js";
import type { BridgeAppDeps, BuildRequest, SignedMetaTx } from "./server.js";
import { BridgeStore } from "./store.js";

const STATUS_CACHE_MS = 5_000;

/** bigint -> decimal string, for responses that carry SDK structures (typed data, meta-transactions). */
const jsonSafe = <T>(v: T): unknown => JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)));

export type LiveBridge = { app: BridgeAppDeps; store: BridgeStore; describe: string };

export async function liveBridge(env: Env, cfg: BridgeConfig, log: BridgeAppDeps["log"] = () => {}): Promise<LiveBridge> {
  const raw = env as unknown as Record<string, string | undefined>;
  const tcfg = readTreasuryConfig(raw);
  const record = readTreasuryRecord(tcfg);
  const topUpRecord = readTopUpRecord(tcfg);
  if (!record || !topUpRecord) throw new Error("deployments/base-sepolia/treasury.json and topup.json are required (provision, deploy TopUp)");
  const account = record.account;
  const topUp = getAddress(topUpRecord.topUp);
  const usdc = getAddress(topUpRecord.usdc);
  const publicClient = publicClientFor(tcfg.rpcUrl);
  const broadcaster = tcfg.broadcasterKey ? walletFor(tcfg.rpcUrl, tcfg.broadcasterKey) : undefined;
  const reader = readerFor(publicClient, account, record.owner);
  const store = new BridgeStore(cfg.dataFile);

  const postEvent = async (e: object) => {
    if (!cfg.mcp) throw new Error("MCP_OPERATOR_TOKEN is not set: event not recorded");
    const res = await fetch(new URL("/operator/events", cfg.mcp.base), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.mcp.token}` },
      body: JSON.stringify(e),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`MCP /operator/events HTTP ${res.status}: ${await res.text()}`);
  };

  let cached: { at: number; value: TreasuryStatus } | undefined;
  const review = { publicClient, account, topUp, owner: record.owner };

  const app: BridgeAppDeps = {
    account,
    topUp,
    usdc,
    selectors: { topUpInstant: TOPUP_INSTANT_SELECTOR, usdcApprove: USDC_APPROVE_SELECTOR, topUpReviewed: TOPUP_REVIEWED_SELECTOR },
    handlerKind,
    parse: (json) => fromWire(json),
    async existing(txId) {
      try {
        const r = await reader.getTransaction(txId);
        return { target: r.params.target, executionSelector: r.params.executionSelector, status: txStatusName(r.status) };
      } catch {
        return undefined;
      }
    },
    async submit(signed: SignedMetaTx) {
      if (!broadcaster) throw new Error("TREASURY_BROADCASTER_KEY is not set: the bridge cannot submit");
      cached = undefined;
      const r = await submitSigned({ publicClient, wallet: broadcaster, account }, signed as Parameters<typeof submitSigned>[1]);
      return { hash: r.hash, ...(r.txId !== undefined ? { txId: r.txId } : {}) };
    },
    record: postEvent,
    async build(req: BuildRequest) {
      const built =
        req.kind === "allowance"
          ? await buildUsdcApproval({ publicClient, account, usdc, topUp }, record.owner, parseUsdcUnits(req.amountUsdc))
          : await (req.kind === "approve" ? buildApproval : buildCancellation)(review, BigInt(req.txId));
      return { unsigned: toWire(built.unsigned), typedData: jsonSafe(built.typedData) };
    },
    async status() {
      if (!cached || Date.now() - cached.at > STATUS_CACHE_MS) {
        cached = { at: Date.now(), value: await treasuryStatus(publicClient, account, { topUp, usdc }) };
      }
      return { ...cached.value, reserve: cfg.reserve?.accountId ?? null, hederaRecipient: topUpRecord.hederaRecipient };
    },
    bridged: () => store.recent(20),
    corsOrigins: cfg.corsOrigins,
    log,
  };

  const describe = `treasury ${account}, TopUp ${topUp}, broadcaster ${broadcaster?.account?.address ?? "none"}`;
  return { app, store, describe };
}
