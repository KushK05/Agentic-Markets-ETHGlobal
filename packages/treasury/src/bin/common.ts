/** Shared setup of the treasury CLIs: env, clients, and the deployment records they need. */
import { loadEnv } from "@casheth/shared";
import type { PublicClient, WalletClient } from "viem";
import { publicClientFor, walletFor } from "../clients.js";
import { need, readTreasuryConfig, readTreasuryRecord, treasuryPath, type TreasuryConfig, type TreasuryRecord } from "../config.js";

export type Setup = {
  cfg: TreasuryConfig;
  publicClient: PublicClient;
  owner: () => WalletClient;
  broadcaster: () => WalletClient;
  officer: () => WalletClient;
};

export function setup(): Setup {
  const env = loadEnv() as Record<string, string | undefined>;
  const cfg = readTreasuryConfig(env);
  const publicClient = publicClientFor(cfg.rpcUrl);
  return {
    cfg,
    publicClient,
    owner: () => walletFor(cfg.rpcUrl, need(cfg.ownerKey, "TREASURY_OWNER_KEY")),
    broadcaster: () => walletFor(cfg.rpcUrl, need(cfg.broadcasterKey, "TREASURY_BROADCASTER_KEY")),
    officer: () => walletFor(cfg.rpcUrl, need(cfg.officerKey, "TREASURY_OFFICER_KEY")),
  };
}

export function requireTreasury(cfg: TreasuryConfig): TreasuryRecord {
  const record = readTreasuryRecord(cfg);
  if (!record) throw new Error(`${treasuryPath(cfg)} not found: run pnpm -F @casheth/treasury treasury:provision first`);
  return record;
}

export async function main(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

export function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
  return v;
}
