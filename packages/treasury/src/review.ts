/**
 * The owner's review of reviewed top-ups: list what is pending, build the unsigned approval or cancellation for the
 * owner to sign (the passkey vault in the browser signs the EIP-712 typed data), and submit the signed result as the
 * broadcaster. Approving by meta-transaction skips the release-time wait by design (guard-controller doc); the time
 * lock bounds only the direct path, which nobody here holds.
 */
import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardController,
  MetaTransactionSigner,
  TxAction,
  TxStatus,
  txStatusName,
  type MetaTransaction,
  type MetaTxTypedData,
  type TxRecord,
} from "@bloxchain/sdk";
import { decodeAbiParameters, isAddressEqual, parseAbiParameters, type Address, type Hex, type PublicClient } from "viem";
import { TOPUP_REVIEWED_SELECTOR } from "./batches.js";
import { chain } from "./clients.js";
import { META_TTL_SEC } from "./metatx.js";

export { submitSigned, toWire, fromWire } from "./metatx.js";

export type PendingTopUp = {
  txId: bigint;
  amount: bigint;
  ref: Hex;
  requester: Address;
  /** Unix seconds after which the direct (non-meta) approval would be allowed. */
  releaseTime: bigint;
  status: string;
};

/** A reviewed top-up's record, or null for anything else (another selector or target). */
export function decodeTopUp(record: TxRecord, topUp: Address): PendingTopUp | null {
  const p = record.params;
  if (p.executionSelector.toLowerCase() !== TOPUP_REVIEWED_SELECTOR.toLowerCase()) return null;
  if (!isAddressEqual(p.target, topUp)) return null;
  const [amount, ref] = decodeAbiParameters(parseAbiParameters("uint256, bytes32"), p.executionParams);
  return { txId: record.txId, amount, ref, requester: p.requester, releaseTime: record.releaseTime, status: txStatusName(record.status) };
}

export type Review = {
  publicClient: PublicClient;
  account: Address;
  topUp: Address;
  /** The owner's address: reads go out as the owner (registry views are role-gated) and the owner signs. */
  owner: Address;
};

const reader = (r: Review) => new GuardController(r.publicClient, undefined, r.account, chain, r.owner);

export async function pendingTopUps(r: Review): Promise<PendingTopUp[]> {
  const gc = reader(r);
  const out: PendingTopUp[] = [];
  for (const txId of await gc.getPendingTransactions()) {
    const record = await gc.getTransaction(txId);
    if (Number(record.status) !== TxStatus.PENDING) continue;
    const t = decodeTopUp(record, r.topUp);
    if (t) out.push(t);
  }
  return out.sort((a, b) => (a.txId < b.txId ? -1 : 1));
}

export type Unsigned = { unsigned: MetaTransaction; typedData: MetaTxTypedData };

async function buildForExisting(r: Review, txId: bigint, handlerSelector: Hex, action: TxAction): Promise<Unsigned> {
  const gc = reader(r);
  const record = decodeTopUp(await gc.getTransaction(txId), r.topUp);
  if (!record) throw new Error(`tx ${txId} is not a reviewed top-up on ${r.topUp}`);
  if (record.status !== txStatusName(TxStatus.PENDING)) throw new Error(`tx ${txId} is ${record.status}, not PENDING`);
  const params = await gc.createMetaTxParams(r.account, handlerSelector, action, META_TTL_SEC, 0n, r.owner);
  const unsigned = await gc.generateUnsignedMetaTransactionForExisting(txId, params);
  const typedData = await new MetaTransactionSigner(r.publicClient, undefined, r.account, chain).buildTypedData(unsigned);
  return { unsigned, typedData };
}

/** The unsigned meta-approval of a pending reviewed top-up, and the typed data the owner signs. */
export const buildApproval = (r: Review, txId: bigint) =>
  buildForExisting(r, txId, GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR, TxAction.SIGN_META_APPROVE);

/** The unsigned meta-cancellation of a pending reviewed top-up, and the typed data the owner signs. */
export const buildCancellation = (r: Review, txId: bigint) =>
  buildForExisting(r, txId, GC.CANCEL_TIMELOCK_EXECUTION_META_SELECTOR, TxAction.SIGN_META_CANCEL);

/** Attaches an owner signature produced elsewhere (the browser), verifying it recovers to the signer first. */
export function attachSignature(r: Pick<Review, "publicClient" | "account">, unsigned: MetaTransaction, signature: Hex): Promise<MetaTransaction> {
  return new MetaTransactionSigner(r.publicClient, undefined, r.account, chain).createSignedMetaTransactionWithSignature(unsigned, signature);
}
