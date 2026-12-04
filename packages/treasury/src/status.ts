/**
 * A read-only snapshot of the treasury for `treasury:status`, the bridge's `GET /status` and the `/treasury` page:
 * owner, broadcaster, recovery, time lock, roles, whitelists, the USDC allowance to TopUp, the top-up caps, pending
 * reviewed top-ups and `flowReadiness` for every flow. Bigints are decimal strings so it serialises as JSON.
 */
import { GuardController } from "@bloxchain/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { FUNCTIONS, OFFICER_ROLE, type TreasuryTargets } from "./batches.js";
import { readAllowance } from "./allowance.js";
import { chain } from "./clients.js";
import { checkReadiness, readerFor } from "./configure.js";
import { formatUsdcUnits } from "./config.js";
import { pendingTopUps } from "./review.js";

export const TOPUP_ABI = [
  { type: "function", name: "SMALL_CAP", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "DAILY_CAP", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "LARGE_CAP", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "HEDERA_RECIPIENT", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "RESERVE", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "instantSpent", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
  {
    type: "event",
    name: "TopUp",
    inputs: [
      { name: "ref", type: "bytes32", indexed: true },
      { name: "hederaRecipient", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "reviewed", type: "bool", indexed: false },
    ],
  },
] as const;

export type TreasuryStatus = {
  chainId: number;
  account: Address;
  owner: Address;
  broadcasters: Address[];
  recovery: Address;
  timeLockPeriodSec: string;
  roles: { hash: Hex; name: string; wallets: Address[]; maxWallets: string; protected: boolean }[];
  whitelists: { function: string; selector: Hex; targets: Address[] }[];
  topUp: Address;
  usdc: Address;
  usdcBalance: string;
  allowance: string;
  caps: { small: string; daily: string; large: string; instantSpentToday: string };
  pending: { txId: string; amountUsdc: string; ref: Hex; requester: Address; releaseTime: string }[];
  flows: { name: string; open: boolean; missing: string[] }[];
  officerHandlers: { selector: Hex; held: boolean }[];
  open: boolean;
};

export async function treasuryStatus(publicClient: PublicClient, account: Address, targets: TreasuryTargets): Promise<TreasuryStatus> {
  const owner = await new GuardController(publicClient, undefined, account, chain).owner();
  const reader = readerFor(publicClient, account, owner);
  const [broadcasters, recovery, timeLock, roleHashes, functions] = await Promise.all([
    reader.getBroadcasters(),
    reader.getRecovery(),
    reader.getTimeLockPeriodSec(),
    reader.getSupportedRoles(),
    reader.getSupportedFunctions(),
  ]);
  const roles = [];
  for (const hash of roleHashes) {
    const r = await reader.getRole(hash);
    roles.push({ hash, name: r.roleName, wallets: await reader.getAuthorizedWallets(hash), maxWallets: r.maxWallets.toString(), protected: r.isProtected });
  }
  const whitelists = [];
  for (const f of FUNCTIONS) {
    const registered = functions.some((s) => s.toLowerCase() === f.selector.toLowerCase());
    whitelists.push({ function: f.signature, selector: f.selector, targets: registered ? await reader.getFunctionWhitelistTargets(f.selector) : [] });
  }
  const t = { publicClient, account, ...targets };
  const day = BigInt(Math.floor(Date.now() / 1000 / 86_400));
  const read = <N extends "SMALL_CAP" | "DAILY_CAP" | "LARGE_CAP">(functionName: N) =>
    publicClient.readContract({ address: targets.topUp, abi: TOPUP_ABI, functionName });
  const [{ allowance, balance }, small, daily, large, spent, pending, readiness] = await Promise.all([
    readAllowance(t),
    read("SMALL_CAP"),
    read("DAILY_CAP"),
    read("LARGE_CAP"),
    publicClient.readContract({ address: targets.topUp, abi: TOPUP_ABI, functionName: "instantSpent", args: [day] }),
    pendingTopUps({ publicClient, account, topUp: targets.topUp, owner }),
    checkReadiness(reader, account, targets),
  ]);
  return {
    chainId: await publicClient.getChainId(),
    account,
    owner,
    broadcasters,
    recovery,
    timeLockPeriodSec: timeLock.toString(),
    roles,
    whitelists,
    topUp: targets.topUp,
    usdc: targets.usdc,
    usdcBalance: formatUsdcUnits(balance),
    allowance: formatUsdcUnits(allowance),
    caps: { small: formatUsdcUnits(small), daily: formatUsdcUnits(daily), large: formatUsdcUnits(large), instantSpentToday: formatUsdcUnits(spent) },
    pending: pending.map((p) => ({ txId: p.txId.toString(), amountUsdc: formatUsdcUnits(p.amount), ref: p.ref, requester: p.requester, releaseTime: p.releaseTime.toString() })),
    flows: readiness.flows.map((f) => ({ name: f.name, open: f.readiness.open, missing: f.readiness.missing })),
    officerHandlers: readiness.handlers,
    open: readiness.open,
  };
}

export function formatStatus(s: TreasuryStatus): string {
  const lines = [
    `account        ${s.account} (chain ${s.chainId})`,
    `owner          ${s.owner}`,
    `broadcaster    ${s.broadcasters.join(", ")}`,
    `recovery       ${s.recovery}`,
    `time lock      ${s.timeLockPeriodSec} s`,
    "roles:",
    ...s.roles.map((r) => `  ${r.name || r.hash}${r.protected ? " (protected)" : ""}: ${r.wallets.join(", ") || "-"} (max ${r.maxWallets})`),
    "whitelists:",
    ...s.whitelists.map((w) => `  ${w.function}: ${w.targets.join(", ") || "-"}`),
    `USDC balance   ${s.usdcBalance}`,
    `allowance      ${s.allowance} USDC to TopUp ${s.topUp}`,
    `caps           instant ${s.caps.small}, daily ${s.caps.daily} (used today ${s.caps.instantSpentToday}), reviewed ${s.caps.large}`,
    `pending        ${s.pending.length === 0 ? "none" : s.pending.map((p) => `#${p.txId} ${p.amountUsdc} USDC`).join(", ")}`,
    ...s.flows.map((f) => `flowReadiness ${f.name}: ${f.open ? "open" : `NOT OPEN (${f.missing.join("; ")})`}`),
    ...s.officerHandlers.map((h) => `officer handler ${h.selector}: ${h.held ? "held" : "MISSING"}`),
    `officer role   ${OFFICER_ROLE}`,
  ];
  return lines.join("\n");
}
