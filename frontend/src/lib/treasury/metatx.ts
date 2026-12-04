/**
 * Checks a bridge-built Bloxchain meta-transaction before the owner's passkey key signs it.
 *
 * The bridge builds the unsigned meta-transaction (it has the chain reads), but the owner key also governs the account,
 * so the browser never signs a digest it has not recomputed: the EIP-712 hash (port of `@bloxchain/sdk`
 * `buildMetaTxTypedData`, domain pinned to this treasury and Base Sepolia) must equal `message`, and the meta-tx must be
 * exactly the approve / cancel of the reviewed top-up the owner clicked. A compromised bridge can at worst get a
 * signature for that one action.
 */
import { getAddress, hashTypedData, isAddressEqual, type Address, type Hex } from "viem";
import type { WireMetaTx } from "./api";

export const BASE_SEPOLIA_CHAIN_ID = 84532;

const TYPES = {
  MetaTransaction: [
    { name: "txRecord", type: "MetaTxRecord" },
    { name: "params", type: "MetaTxParams" },
    { name: "data", type: "bytes" },
  ],
  MetaTxRecord: [
    { name: "txId", type: "uint256" },
    { name: "params", type: "TxParams" },
    { name: "payment", type: "PaymentDetails" },
  ],
  TxParams: [
    { name: "requester", type: "address" },
    { name: "target", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gasLimit", type: "uint256" },
    { name: "operationType", type: "bytes32" },
    { name: "executionSelector", type: "bytes4" },
    { name: "executionParams", type: "bytes" },
  ],
  MetaTxParams: [
    { name: "chainId", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "handlerContract", type: "address" },
    { name: "handlerSelector", type: "bytes4" },
    { name: "action", type: "uint8" },
    { name: "deadline", type: "uint256" },
    { name: "maxGasPrice", type: "uint256" },
    { name: "signer", type: "address" },
  ],
  PaymentDetails: [
    { name: "recipient", type: "address" },
    { name: "nativeTokenAmount", type: "uint256" },
    { name: "erc20TokenAddress", type: "address" },
    { name: "erc20TokenAmount", type: "uint256" },
  ],
} as const;

/** GuardController selectors and TxAction values for the owner's two actions on a pending reviewed top-up. */
const ACTIONS = {
  approve: { handlerSelector: "0x532abced", action: 4 }, // approveTimeLockExecutionWithMetaTx, SIGN_META_APPROVE
  cancel: { handlerSelector: "0x4420bbdc", action: 5 }, // cancelTimeLockExecutionWithMetaTx, SIGN_META_CANCEL
} as const;

export type Expectation = { kind: "approve" | "cancel"; txId: string; account: string; topUp: string; chainId: number };

type Obj = Record<string, unknown>;
const obj = (v: unknown, name: string): Obj => {
  if (!v || typeof v !== "object") throw new Error(`meta-transaction has no ${name}`);
  return v as Obj;
};
const uint = (v: unknown, name: string): bigint => {
  if ((typeof v === "string" && /^\d+$/.test(v)) || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0)) return BigInt(v);
  throw new Error(`meta-transaction field ${name} is not an unsigned integer`);
};
const hex = (v: unknown, name: string): Hex => {
  if (typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v)) return v as Hex;
  throw new Error(`meta-transaction field ${name} is not hex`);
};
const addr = (v: unknown, name: string): Address => getAddress(hex(v, name));

/** The EIP-712 digest of a meta-transaction for `verifyingContract` (same message shape as `buildTypedDataMessage`). */
export function digestOf(m: WireMetaTx, verifyingContract: string, chainId: number, version: string): Hex {
  const r = obj(m.txRecord, "txRecord");
  const tp = obj(r.params, "txRecord.params");
  const pay = obj(r.payment, "txRecord.payment");
  const p = obj(m.params, "params");
  return hashTypedData({
    domain: { name: "Bloxchain", version, chainId, verifyingContract: getAddress(verifyingContract) },
    types: TYPES,
    primaryType: "MetaTransaction",
    message: {
      txRecord: {
        txId: uint(r.txId, "txId"),
        params: {
          requester: addr(tp.requester, "requester"),
          target: addr(tp.target, "target"),
          value: uint(tp.value, "value"),
          gasLimit: uint(tp.gasLimit, "gasLimit"),
          operationType: hex(tp.operationType, "operationType"),
          executionSelector: hex(tp.executionSelector, "executionSelector"),
          executionParams: hex(tp.executionParams, "executionParams"),
        },
        payment: {
          recipient: addr(pay.recipient, "recipient"),
          nativeTokenAmount: uint(pay.nativeTokenAmount, "nativeTokenAmount"),
          erc20TokenAddress: addr(pay.erc20TokenAddress, "erc20TokenAddress"),
          erc20TokenAmount: uint(pay.erc20TokenAmount, "erc20TokenAmount"),
        },
      },
      params: {
        chainId: uint(p.chainId, "chainId"),
        nonce: uint(p.nonce, "nonce"),
        handlerContract: addr(p.handlerContract, "handlerContract"),
        handlerSelector: hex(p.handlerSelector, "handlerSelector"),
        action: Number(uint(p.action, "action")),
        deadline: uint(p.deadline, "deadline"),
        maxGasPrice: uint(p.maxGasPrice, "maxGasPrice"),
        signer: addr(p.signer, "signer"),
      },
      data: m.data === undefined ? "0x" : hex(m.data, "data"),
    },
  });
}

/** Throws unless `unsigned` is exactly the owner action described by `e`, and `message` is its digest. */
export function verifyOwnerMeta(unsigned: WireMetaTx, typedData: unknown, e: Expectation): void {
  const version = (typedData as { domain?: { version?: unknown } } | undefined)?.domain?.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("the bridge sent no EIP-712 domain version");
  const p = obj(unsigned.params, "params");
  const r = obj(unsigned.txRecord, "txRecord");
  const tp = obj(r.params, "txRecord.params");
  const want = ACTIONS[e.kind];
  if (String(uint(p.chainId, "chainId")) !== String(e.chainId)) throw new Error(`the meta-transaction is for chain ${String(p.chainId)}, not ${e.chainId}`);
  if (!isAddressEqual(addr(p.handlerContract, "handlerContract"), getAddress(e.account))) throw new Error("the meta-transaction is not for this treasury");
  if (String(p.handlerSelector).toLowerCase() !== want.handlerSelector || Number(uint(p.action, "action")) !== want.action) {
    throw new Error(`the meta-transaction is not a ${e.kind} of a reviewed top-up`);
  }
  if (String(uint(r.txId, "txId")) !== e.txId) throw new Error(`the meta-transaction is for request #${String(r.txId)}, not #${e.txId}`);
  if (!isAddressEqual(addr(tp.target, "target"), getAddress(e.topUp))) throw new Error("the meta-transaction does not target the top-up contract");
  if (digestOf(unsigned, e.account, e.chainId, version).toLowerCase() !== String(unsigned.message).toLowerCase()) {
    throw new Error("the digest to sign does not match the meta-transaction");
  }
}
