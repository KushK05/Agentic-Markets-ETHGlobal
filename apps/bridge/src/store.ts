/**
 * The bridge's persistent state (`data/bridge.json`): the last Base Sepolia block scanned, every TopUp event seen
 * (keyed `baseTxHash:logIndex`) with its payout state, so a restart never pays an event twice.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Hex } from "viem";

export type TopUpEvent = {
  key: string;
  ref: Hex;
  hederaRecipient: Hex;
  amount: string;
  reviewed: boolean;
  baseTx: Hex;
  logIndex: number;
  blockNumber: string;
};

export type Relay = TopUpEvent & {
  /** paid: Hedera transfer done; unpaid: last attempt failed or is unconfirmed; rejected: never to be paid. */
  state: "paid" | "unpaid" | "rejected";
  seenAt: string;
  attempts: number;
  lastAttemptAt?: string;
  hederaTxId?: string;
  paidAt?: string;
  reason?: string;
  /** The audit event reached the MCP server's store. */
  recorded: boolean;
};

export type BridgeState = { lastBlock?: string; relays: Record<string, Relay> };

export class BridgeStore {
  private state: BridgeState;

  constructor(private readonly file?: string) {
    this.state = file && existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as BridgeState) : { relays: {} };
    this.state.relays ??= {};
  }

  get lastBlock(): bigint | undefined {
    return this.state.lastBlock === undefined ? undefined : BigInt(this.state.lastBlock);
  }

  setLastBlock(block: bigint): void {
    this.state.lastBlock = block.toString();
    this.save();
  }

  get(key: string): Relay | undefined {
    return this.state.relays[key];
  }

  put(relay: Relay): void {
    this.state.relays[relay.key] = relay;
    this.save();
  }

  list(): Relay[] {
    return Object.values(this.state.relays);
  }

  /** Paid relays, newest first. */
  recent(limit = 20): Relay[] {
    return this.list()
      .filter((r) => r.state === "paid")
      .sort((a, b) => (b.paidAt ?? "").localeCompare(a.paidAt ?? ""))
      .slice(0, limit);
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`);
    renameSync(tmp, this.file);
  }
}
