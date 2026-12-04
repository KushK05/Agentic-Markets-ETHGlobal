/**
 * Treasury configuration from the environment (`.env` section 8) and the deployment records under
 * `deployments/base-sepolia/`. Keys are read here and handed to viem accounts; they are never logged.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, isAddress, type Address, type Hex } from "viem";

export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const DEFAULT_BASE_SEPOLIA_RPC = "https://sepolia.base.org";

type Source = Record<string, string | undefined>;

export type TreasuryConfig = {
  rpcUrl: string;
  usdc?: Address;
  broadcasterKey?: Hex;
  officerKey?: Hex;
  /** Scripts only (provision, configure, approve-usdc); in the UI the owner is the passkey vault. */
  ownerKey?: Hex;
  ownerAddress?: Address;
  recoveryAddress?: Address;
  /** BasicAccount time lock: 1 day (the BasicAccount floor) unless set. */
  timeLockPeriodSec: bigint;
  deploymentsDir: string;
};

const value = (env: Source, name: string): string | undefined => {
  const v = env[name]?.trim();
  return v ? v : undefined;
};

function address(env: Source, name: string): Address | undefined {
  const v = value(env, name);
  if (v === undefined) return undefined;
  if (!isAddress(v, { strict: false })) throw new Error(`${name} is not an EVM address`);
  return getAddress(v);
}

function key(env: Source, name: string): Hex | undefined {
  const v = value(env, name);
  if (v === undefined) return undefined;
  const hex = (v.startsWith("0x") ? v : `0x${v}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new Error(`${name} is not a 32-byte hex private key`);
  return hex;
}

/** Repo root, resolved from this file (packages/treasury/{src,dist}/config.*). */
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export function readTreasuryConfig(env: Source, deploymentsDir = join(REPO_ROOT, "deployments", "base-sepolia")): TreasuryConfig {
  const timeLock = value(env, "TREASURY_TIMELOCK_SEC");
  if (timeLock !== undefined && !/^\d+$/.test(timeLock)) throw new Error("TREASURY_TIMELOCK_SEC must be whole seconds");
  return {
    rpcUrl: value(env, "BASE_SEPOLIA_RPC") ?? DEFAULT_BASE_SEPOLIA_RPC,
    usdc: address(env, "BASE_USDC"),
    broadcasterKey: key(env, "TREASURY_BROADCASTER_KEY"),
    officerKey: key(env, "TREASURY_OFFICER_KEY"),
    ownerKey: key(env, "TREASURY_OWNER_KEY"),
    ownerAddress: address(env, "TREASURY_OWNER_ADDRESS"),
    recoveryAddress: address(env, "TREASURY_RECOVERY_ADDRESS"),
    timeLockPeriodSec: BigInt(timeLock ?? "86400"),
    deploymentsDir,
  };
}

export function need<T>(v: T | undefined, name: string): T {
  if (v === undefined) throw new Error(`${name} is not set (see .env.example, section 8)`);
  return v;
}

/** `deployments/base-sepolia/treasury.json`, written by `treasury:provision` and `treasury:configure`. */
export type TreasuryRecord = {
  chainId: number;
  account: Address;
  factory: Address;
  implementation: Address;
  owner: Address;
  broadcaster: Address;
  recovery: Address;
  timeLockPeriodSec: string;
  mintTx: Hex;
  mintedBlock: string;
  officer?: Address;
  roleSetVersion?: number;
  guardBatchTx?: Hex;
  roleBatchTx?: Hex;
  allowanceTx?: Hex;
};

/** `deployments/base-sepolia/topup.json`, written by `contracts/script/DeployTopUp.s.sol`. */
export type TopUpRecord = {
  chainId: number;
  account: Address;
  topUp: Address;
  usdc: Address;
  reserve: Address;
  hederaRecipient: Address;
  caps: { small: number | string; daily: number | string; large: number | string };
  deployedBlock?: number;
};

function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export const treasuryPath = (cfg: Pick<TreasuryConfig, "deploymentsDir">) => join(cfg.deploymentsDir, "treasury.json");
export const topUpPath = (cfg: Pick<TreasuryConfig, "deploymentsDir">) => join(cfg.deploymentsDir, "topup.json");

export const readTreasuryRecord = (cfg: Pick<TreasuryConfig, "deploymentsDir">) => readJson<TreasuryRecord>(treasuryPath(cfg));
export const readTopUpRecord = (cfg: Pick<TreasuryConfig, "deploymentsDir">) => readJson<TopUpRecord>(topUpPath(cfg));

export function writeTreasuryRecord(cfg: Pick<TreasuryConfig, "deploymentsDir">, record: TreasuryRecord): void {
  const path = treasuryPath(cfg);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
}

/** USDC with 6 decimals: "40" -> 40_000_000n. */
export function parseUsdcUnits(v: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(v.trim());
  if (!m) throw new Error(`not a USDC amount: ${v}`);
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
}

export function formatUsdcUnits(units: bigint): string {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}
