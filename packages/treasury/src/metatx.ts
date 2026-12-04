/**
 * Meta-transactions on the treasury account: build and sign as one wallet (owner or officer), submit as the
 * broadcaster, and confirm the inner record. A mined receipt is not a result: an inner record must be COMPLETED and
 * none FAILED (getting-started §8, `readInnerOutcomes`).
 *
 * `MetaTransaction` carries bigints; `toWire` / `fromWire` move it through JSON (bridge `POST /meta/submit`, browser).
 */
import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardController,
  MetaTransactionSigner,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RB,
  RuntimeRBAC,
  TxStatus,
  assertInnerSuccess,
  readInnerOutcomes,
  txIdFromReceipt,
  type InnerTxOutcome,
  type MetaTransaction,
  type TxAction,
} from "@bloxchain/sdk";
import { getAddress, isAddressEqual, type Address, type Hex, type PublicClient, type TransactionReceipt, type WalletClient } from "viem";
import { chain } from "./clients.js";

/** Deadline of a signed meta-transaction, in seconds from the block it mines in (the contract adds `block.timestamp`). */
export const META_TTL_SEC = 3600n;

export type NewMetaTx = {
  publicClient: PublicClient;
  /** The signing wallet (owner or officer); also the requester. */
  signer: WalletClient;
  account: Address;
  handlerSelector: Hex;
  action: TxAction;
  target: Address;
  gasLimit: bigint;
  operationType: Hex;
  executionSelector: Hex;
  /** Arguments only, without the selector. */
  executionParams: Hex;
  ttlSec?: bigint;
};

function signerAddress(wallet: WalletClient): Address {
  const a = wallet.account?.address;
  if (!a) throw new Error("the signing wallet has no account");
  return a;
}

/** Builds an unsigned request-and-approve meta-transaction (txId 0 on protocol 1.1.0) and signs it (EIP-712). */
export async function signNewMetaTx(m: NewMetaTx): Promise<MetaTransaction> {
  const signer = signerAddress(m.signer);
  const gc = new GuardController(m.publicClient, m.signer, m.account, chain);
  const params = await gc.createMetaTxParams(m.account, m.handlerSelector, m.action, m.ttlSec ?? META_TTL_SEC, 0n, signer);
  const unsigned = await gc.generateUnsignedMetaTransactionForNew(
    signer,
    m.target,
    0n,
    m.gasLimit,
    m.operationType,
    m.executionSelector,
    m.executionParams,
    params,
  );
  return new MetaTransactionSigner(m.publicClient, m.signer, m.account, chain).signMetaTransactionWithWallet(unsigned);
}

export type Broadcaster = { publicClient: PublicClient; wallet: WalletClient; account: Address };

export type Submitted = { hash: Hex; receipt: TransactionReceipt; outcomes: InnerTxOutcome[]; txId?: bigint };

const HANDLERS = {
  requestAndApprove: GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
  approveMeta: GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR,
  cancelMeta: GC.CANCEL_TIMELOCK_EXECUTION_META_SELECTOR,
  guardBatch: GC.GUARD_CONFIG_BATCH_META_SELECTOR,
  roleBatch: RB.ROLE_CONFIG_BATCH_META_SELECTOR,
} as const;

export type HandlerKind = keyof typeof HANDLERS;

export function handlerKind(handlerSelector: Hex): HandlerKind {
  const entry = Object.entries(HANDLERS).find(([, s]) => s.toLowerCase() === handlerSelector.toLowerCase());
  if (!entry) throw new Error(`no treasury entrypoint for handler selector ${handlerSelector}`);
  return entry[0] as HandlerKind;
}

/**
 * Checks the inner records: none FAILED (or CANCELLED unless cancelling), and at least one with the expected status
 * (for PENDING, a record the transaction created).
 */
export function confirmInner(receipt: TransactionReceipt, account: Address, expect: number = TxStatus.COMPLETED): InnerTxOutcome[] {
  if (receipt.status !== "success") throw new Error(`transaction ${receipt.transactionHash} reverted`);
  assertInnerSuccess(receipt, { address: account, failOnCancelled: expect !== TxStatus.CANCELLED });
  const outcomes = readInnerOutcomes(receipt, { address: account });
  if (expect === TxStatus.PENDING) {
    // A time-locked request is not terminal: readInnerOutcomes skips it, so require its TransactionEvent instead.
    if (txIdFromReceipt(receipt, { address: account }) === undefined) {
      throw new Error(`transaction ${receipt.transactionHash} created no pending record on ${account}`);
    }
    return outcomes;
  }
  if (!outcomes.some((o) => o.status === expect)) {
    const seen = outcomes.map((o) => `${o.txId}:${o.statusName}`).join(", ") || "none";
    throw new Error(`transaction ${receipt.transactionHash} has no inner record in status ${expect} (inner records: ${seen})`);
  }
  return outcomes;
}

/** Submits a signed meta-transaction through the entrypoint its `handlerSelector` was signed for. */
export async function submitSigned(b: Broadcaster, signed: MetaTransaction): Promise<Submitted> {
  if (!isAddressEqual(signed.params.handlerContract, b.account)) {
    throw new Error(`meta-transaction is bound to ${signed.params.handlerContract}, not the treasury ${b.account}`);
  }
  const from = signerAddress(b.wallet);
  const gc = new GuardController(b.publicClient, b.wallet, b.account, chain);
  const kind = handlerKind(signed.params.handlerSelector);
  const result =
    kind === "requestAndApprove"
      ? await gc.requestAndApproveExecution(signed, { from })
      : kind === "approveMeta"
        ? await gc.approveTimeLockExecutionWithMetaTx(signed, { from })
        : kind === "cancelMeta"
          ? await gc.cancelTimeLockExecutionWithMetaTx(signed, { from })
          : kind === "guardBatch"
            ? await gc.guardConfigBatchRequestAndApprove(signed, { from })
            : await new RuntimeRBAC(b.publicClient, b.wallet, b.account, chain).roleConfigBatchRequestAndApprove(signed, { from });
  const receipt = await result.wait();
  const outcomes = confirmInner(receipt, b.account, kind === "cancelMeta" ? TxStatus.CANCELLED : TxStatus.COMPLETED);
  const done = outcomes.find((o) => o.status === (kind === "cancelMeta" ? TxStatus.CANCELLED : TxStatus.COMPLETED));
  return { hash: result.hash, receipt, outcomes, txId: done?.txId };
}

// ---- JSON wire format -------------------------------------------------------------------------------------------

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

/** Bigints become decimal strings; everything else in a MetaTransaction is already JSON. */
export function toWire(metaTx: MetaTransaction): Json {
  return JSON.parse(JSON.stringify(metaTx, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))) as Json;
}

const big = (v: unknown, name: string): bigint => {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
  throw new Error(`meta-transaction field ${name} is not an unsigned integer`);
};
const hex = (v: unknown, name: string): Hex => {
  if (typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v)) return v as Hex;
  throw new Error(`meta-transaction field ${name} is not hex`);
};
const addr = (v: unknown, name: string): Address => getAddress(hex(v, name));
const num = (v: unknown, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`meta-transaction field ${name} is not a small integer`);
  return n;
};
const obj = (v: unknown, name: string): Record<string, unknown> => {
  if (!v || typeof v !== "object") throw new Error(`meta-transaction field ${name} is missing`);
  return v as Record<string, unknown>;
};

/** Parses and type-checks a MetaTransaction from JSON (the inverse of `toWire`). */
export function fromWire(input: unknown): MetaTransaction {
  const m = obj(input, "metaTx");
  const r = obj(m.txRecord, "txRecord");
  const tp = obj(r.params, "txRecord.params");
  const pay = obj(r.payment, "txRecord.payment");
  const p = obj(m.params, "params");
  return {
    txRecord: {
      txId: big(r.txId, "txRecord.txId"),
      releaseTime: big(r.releaseTime, "txRecord.releaseTime"),
      status: num(r.status, "txRecord.status") as MetaTransaction["txRecord"]["status"],
      params: {
        requester: addr(tp.requester, "requester"),
        target: addr(tp.target, "target"),
        value: big(tp.value, "value"),
        gasLimit: big(tp.gasLimit, "gasLimit"),
        operationType: hex(tp.operationType, "operationType"),
        executionSelector: hex(tp.executionSelector, "executionSelector"),
        executionParams: hex(tp.executionParams, "executionParams"),
      },
      message: hex(r.message, "txRecord.message"),
      resultHash: hex(r.resultHash, "txRecord.resultHash"),
      payment: {
        recipient: addr(pay.recipient, "payment.recipient"),
        nativeTokenAmount: big(pay.nativeTokenAmount, "payment.nativeTokenAmount"),
        erc20TokenAddress: addr(pay.erc20TokenAddress, "payment.erc20TokenAddress"),
        erc20TokenAmount: big(pay.erc20TokenAmount, "payment.erc20TokenAmount"),
      },
    },
    params: {
      chainId: big(p.chainId, "params.chainId"),
      nonce: big(p.nonce, "params.nonce"),
      handlerContract: addr(p.handlerContract, "params.handlerContract"),
      handlerSelector: hex(p.handlerSelector, "params.handlerSelector"),
      action: num(p.action, "params.action") as TxAction,
      deadline: big(p.deadline, "params.deadline"),
      maxGasPrice: big(p.maxGasPrice, "params.maxGasPrice"),
      signer: addr(p.signer, "params.signer"),
    },
    message: hex(m.message, "message"),
    signature: hex(m.signature, "signature"),
    data: hex(m.data, "data"),
  };
}
