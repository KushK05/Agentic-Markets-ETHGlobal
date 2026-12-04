import {
  ENGINE_BLOX_EVENTS_ABI,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RB,
  TxAction,
  TxStatus,
  type MetaTransaction,
  type TxRecord,
} from "@bloxchain/sdk";
import { encodeAbiParameters, encodeEventTopics, parseAbiParameters, type Address, type Hex, type TransactionReceipt } from "viem";
import { describe, expect, it } from "vitest";
import { TOPUP_INSTANT_SELECTOR, TOPUP_REVIEWED_SELECTOR } from "./batches.js";
import { confirmInner, fromWire, handlerKind, toWire } from "./metatx.js";
import { topUpParams } from "./requests.js";
import { decodeTopUp } from "./review.js";
import { approveParams } from "./allowance.js";

const account = "0x00000000000000000000000000000000000000aA" as Address;
const topUp = "0x1111111111111111111111111111111111111111" as Address;
const officer = "0x2222222222222222222222222222222222222222" as Address;
const ref = `0x${"ab".repeat(32)}` as Hex;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

function record(over: Partial<TxRecord["params"]> = {}, status: number = TxStatus.PENDING): TxRecord {
  return {
    txId: 7n,
    releaseTime: 1_800_086_400n,
    status: status as TxRecord["status"],
    params: {
      requester: officer,
      target: topUp,
      value: 0n,
      gasLimit: 200_000n,
      operationType: `0x${"01".repeat(32)}`,
      executionSelector: TOPUP_REVIEWED_SELECTOR,
      executionParams: topUpParams(15_000_000n, ref),
      ...over,
    },
    message: `0x${"00".repeat(32)}`,
    resultHash: `0x${"00".repeat(32)}`,
    payment: { recipient: ZERO, nativeTokenAmount: 0n, erc20TokenAddress: ZERO, erc20TokenAmount: 0n },
  };
}

describe("execution params", () => {
  it("encode amount and ref without a selector", () => {
    expect(topUpParams(2_000_000n, ref)).toBe(encodeAbiParameters(parseAbiParameters("uint256, bytes32"), [2_000_000n, ref]));
    expect(() => topUpParams(0n, ref)).toThrow(/positive/);
    expect(() => topUpParams(1n, "0x01")).toThrow(/bytes32/);
    expect(approveParams(topUp, 40_000_000n)).toBe(encodeAbiParameters(parseAbiParameters("address, uint256"), [topUp, 40_000_000n]));
  });
});

describe("decodeTopUp", () => {
  it("decodes a pending reviewed top-up", () => {
    expect(decodeTopUp(record(), topUp)).toEqual({
      txId: 7n,
      amount: 15_000_000n,
      ref,
      requester: officer,
      releaseTime: 1_800_086_400n,
      status: "PENDING",
    });
  });

  it("ignores other selectors and targets", () => {
    expect(decodeTopUp(record({ executionSelector: TOPUP_INSTANT_SELECTOR }), topUp)).toBeNull();
    expect(decodeTopUp(record({ target: officer }), topUp)).toBeNull();
  });
});

describe("handlerKind", () => {
  it("maps each signed handler to its submit entrypoint", () => {
    expect(handlerKind(GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR)).toBe("requestAndApprove");
    expect(handlerKind(GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR)).toBe("approveMeta");
    expect(handlerKind(GC.CANCEL_TIMELOCK_EXECUTION_META_SELECTOR)).toBe("cancelMeta");
    expect(handlerKind(GC.GUARD_CONFIG_BATCH_META_SELECTOR)).toBe("guardBatch");
    expect(handlerKind(RB.ROLE_CONFIG_BATCH_META_SELECTOR)).toBe("roleBatch");
    expect(() => handlerKind("0xa9059cbb")).toThrow(/no treasury entrypoint/);
  });
});

describe("wire format", () => {
  const metaTx: MetaTransaction = {
    txRecord: record(),
    params: {
      chainId: 84532n,
      nonce: 3n,
      handlerContract: account,
      handlerSelector: GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR,
      action: TxAction.SIGN_META_APPROVE,
      deadline: 3600n,
      maxGasPrice: 0n,
      signer: officer,
    },
    message: `0x${"cd".repeat(32)}`,
    signature: `0x${"ef".repeat(65)}`,
    data: "0x",
  };

  it("round-trips through JSON", () => {
    const json = JSON.parse(JSON.stringify(toWire(metaTx)));
    expect(json.params.nonce).toBe("3");
    expect(fromWire(json)).toEqual({ ...metaTx, params: { ...metaTx.params, handlerContract: "0x00000000000000000000000000000000000000AA" } });
  });

  it("rejects junk", () => {
    const json = JSON.parse(JSON.stringify(toWire(metaTx)));
    json.params.nonce = "-1";
    expect(() => fromWire(json)).toThrow(/params.nonce/);
    expect(() => fromWire({})).toThrow(/txRecord/);
    const bad = JSON.parse(JSON.stringify(toWire(metaTx)));
    bad.signature = "nope";
    expect(() => fromWire(bad)).toThrow(/signature/);
  });
});

describe("confirmInner", () => {
  function receipt(statuses: number[], ok = true): TransactionReceipt {
    const logs = statuses.map((status, i) => ({
      address: account,
      topics: encodeEventTopics({
        abi: ENGINE_BLOX_EVENTS_ABI,
        eventName: "TransactionEvent",
        args: { txId: BigInt(i + 1), functionHash: TOPUP_INSTANT_SELECTOR, requester: officer },
      }),
      data: encodeAbiParameters(parseAbiParameters("uint8, address, bytes32, bytes32"), [status, topUp, ref, ref]),
    }));
    return { status: ok ? "success" : "reverted", transactionHash: ref, logs } as unknown as TransactionReceipt;
  }

  it("accepts a COMPLETED inner record", () => {
    expect(confirmInner(receipt([TxStatus.COMPLETED]), account)[0]!.statusName).toBe("COMPLETED");
  });

  it("rejects a mined receipt whose inner record FAILED or never completed", () => {
    expect(() => confirmInner(receipt([TxStatus.FAILED]), account)).toThrow();
    expect(() => confirmInner(receipt([]), account)).toThrow(/no inner record/);
    expect(() => confirmInner(receipt([TxStatus.COMPLETED], false), account)).toThrow(/reverted/);
  });

  it("expects PENDING for a time-locked request and CANCELLED for a cancellation", () => {
    expect(() => confirmInner(receipt([TxStatus.PENDING]), account, TxStatus.PENDING)).not.toThrow();
    expect(() => confirmInner(receipt([TxStatus.CANCELLED]), account, TxStatus.CANCELLED)).not.toThrow();
    expect(() => confirmInner(receipt([TxStatus.CANCELLED]), account)).toThrow();
    expect(() => confirmInner(receipt([]), account, TxStatus.PENDING)).toThrow(/no pending record/);
  });
});
