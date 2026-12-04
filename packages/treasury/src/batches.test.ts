import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardConfigActionType,
  RoleConfigActionType,
  TxAction,
  guardConfigBatchExecutionParams,
  roleConfigBatchExecutionParams,
} from "@bloxchain/sdk";
import { decodeAbiParameters, encodeAbiParameters, keccak256, parseAbiParameters, toBytes, type Address, type PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import {
  BROADCASTER_ROLE,
  EMPTY_STATE,
  GRANTS,
  GrantConflictError,
  OFFICER_ROLE,
  OWNER_ROLE,
  TOPUP_INSTANT_SELECTOR,
  TOPUP_REVIEWED_SELECTOR,
  USDC_APPROVE_SELECTOR,
  guardBatchActions,
  operationType,
  roleBatchActions,
  type AccountState,
} from "./batches.js";

const topUp = "0x1111111111111111111111111111111111111111" as Address;
const usdc = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as Address;
const officer = "0x2222222222222222222222222222222222222222" as Address;
const bit = (...a: number[]) => a.reduce((m, x) => m | (1 << x), 0);

describe("selectors and hashes", () => {
  it("match the Solidity signatures", () => {
    expect(TOPUP_INSTANT_SELECTOR).toBe(keccak256(toBytes("topUpInstant(uint256,bytes32)")).slice(0, 10));
    expect(TOPUP_REVIEWED_SELECTOR).toBe(keccak256(toBytes("topUpReviewed(uint256,bytes32)")).slice(0, 10));
    expect(USDC_APPROVE_SELECTOR).toBe("0x095ea7b3");
    expect(OFFICER_ROLE).toBe(keccak256(toBytes("CASH2ETH_OFFICER")));
    expect(operationType("CASH2ETH_TOPUP_INSTANT")).toBe(keccak256(toBytes("CASH2ETH_TOPUP_INSTANT")));
  });
});

describe("guardBatchActions", () => {
  it("registers the three functions, then whitelists their targets", () => {
    const actions = guardBatchActions({ topUp, usdc });
    expect(actions.map((a) => a.actionType)).toEqual([
      GuardConfigActionType.REGISTER_FUNCTION,
      GuardConfigActionType.REGISTER_FUNCTION,
      GuardConfigActionType.REGISTER_FUNCTION,
      GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
    ]);
    expect(actions[0]!.data).toBe(
      encodeAbiParameters(parseAbiParameters("string, string, uint8[]"), [
        "topUpInstant(uint256,bytes32)",
        "CASH2ETH_TOPUP_INSTANT",
        [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE],
      ]),
    );
    const [, , actionsList] = decodeAbiParameters(parseAbiParameters("string, string, uint8[]"), actions[1]!.data);
    expect(actionsList).toEqual([
      TxAction.EXECUTE_TIME_DELAY_REQUEST,
      TxAction.EXECUTE_TIME_DELAY_APPROVE,
      TxAction.SIGN_META_APPROVE,
      TxAction.EXECUTE_META_APPROVE,
      TxAction.SIGN_META_CANCEL,
      TxAction.EXECUTE_META_CANCEL,
    ]);
    expect(actions[3]!.data).toBe(encodeAbiParameters(parseAbiParameters("bytes4, address"), [TOPUP_INSTANT_SELECTOR, topUp]));
    expect(actions[5]!.data).toBe(encodeAbiParameters(parseAbiParameters("bytes4, address"), ["0x095ea7b3", usdc]));
  });

  it("encodes as the SDK batch params (abi.encode of (uint8,bytes)[])", () => {
    const actions = guardBatchActions({ topUp, usdc });
    const params = guardConfigBatchExecutionParams(undefined as unknown as PublicClient, topUp, actions);
    const [decoded] = decodeAbiParameters(parseAbiParameters("(uint8 actionType, bytes data)[]"), params);
    expect(decoded.map((d) => [d.actionType, d.data])).toEqual(actions.map((a) => [a.actionType, a.data]));
  });

  it("sends nothing already on the account", () => {
    const state: AccountState = {
      ...EMPTY_STATE,
      functions: [TOPUP_INSTANT_SELECTOR, TOPUP_REVIEWED_SELECTOR, USDC_APPROVE_SELECTOR],
      whitelist: {
        [TOPUP_INSTANT_SELECTOR]: [topUp.toUpperCase().replace("0X", "0x") as Address],
        [TOPUP_REVIEWED_SELECTOR]: [topUp],
        [USDC_APPROVE_SELECTOR]: [usdc.toLowerCase() as Address],
      },
    };
    expect(guardBatchActions({ topUp, usdc }, state)).toEqual([]);
    const partial = guardBatchActions({ topUp, usdc }, { ...state, whitelist: {} });
    expect(partial.map((a) => a.actionType)).toEqual(Array(3).fill(GuardConfigActionType.ADD_TARGET_TO_WHITELIST));
  });
});

describe("roleBatchActions", () => {
  it("creates the officer role, adds the officer, then grants", () => {
    const actions = roleBatchActions(officer);
    expect(actions[0]).toEqual({
      actionType: RoleConfigActionType.CREATE_ROLE,
      data: encodeAbiParameters(parseAbiParameters("string, uint256"), ["CASH2ETH_OFFICER", 2n]),
    });
    expect(actions[1]).toEqual({
      actionType: RoleConfigActionType.ADD_WALLET,
      data: encodeAbiParameters(parseAbiParameters("bytes32, address"), [OFFICER_ROLE, officer]),
    });
    const grants = actions.slice(2);
    expect(grants).toHaveLength(GRANTS.length);
    expect(grants.every((a) => a.actionType === RoleConfigActionType.ADD_FUNCTION_TO_ROLE)).toBe(true);
    expect(grants[0]!.data).toBe(
      encodeAbiParameters(parseAbiParameters("bytes32, (bytes4, uint16, bytes4[])"), [
        OFFICER_ROLE,
        [TOPUP_INSTANT_SELECTOR, bit(TxAction.SIGN_META_REQUEST_AND_APPROVE), [TOPUP_INSTANT_SELECTOR]],
      ]),
    );
    const params = roleConfigBatchExecutionParams(undefined as unknown as PublicClient, officer, actions);
    const [decoded] = decodeAbiParameters(parseAbiParameters("(uint8 actionType, bytes data)[]"), params);
    expect(decoded).toHaveLength(actions.length);
  });

  it("gives the officer only the top-up selectors and their two handlers", () => {
    const officerSelectors = GRANTS.filter((g) => g.role === OFFICER_ROLE).map((g) => g.selector);
    expect(officerSelectors.sort()).toEqual(
      [TOPUP_INSTANT_SELECTOR, TOPUP_REVIEWED_SELECTOR, GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, GC.EXECUTE_WITH_TIMELOCK_SELECTOR].sort(),
    );
    expect(officerSelectors).not.toContain(USDC_APPROVE_SELECTOR);
    expect(officerSelectors).not.toContain("0xa9059cbb");
  });

  it("never puts a meta-sign and a meta-execute action in one grant (ConflictingMetaTxPermissions)", () => {
    const sign = new Set<number>([TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.SIGN_META_APPROVE, TxAction.SIGN_META_CANCEL]);
    const exec = new Set<number>([TxAction.EXECUTE_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_APPROVE, TxAction.EXECUTE_META_CANCEL]);
    for (const g of GRANTS) expect(g.actions.some((a) => sign.has(a)) && g.actions.some((a) => exec.has(a))).toBe(false);
  });

  it("every grant self-references its selector", () => {
    for (const g of GRANTS) expect(g.handlerForSelectors).toEqual([g.selector]);
  });

  it("sends nothing already granted and refuses to overwrite a narrower grant", () => {
    const grants: Record<string, Record<string, number>> = {};
    for (const g of GRANTS) {
      const row = (grants[g.role.toLowerCase()] ??= {});
      row[g.selector.toLowerCase()] = bit(...g.actions) | bit(TxAction.EXECUTE_TIME_DELAY_CANCEL);
    }
    const state: AccountState = { ...EMPTY_STATE, roles: [OFFICER_ROLE], officerWallets: [officer], grants };
    expect(roleBatchActions(officer, state)).toEqual([]);

    const narrower = structuredClone(grants);
    narrower[BROADCASTER_ROLE.toLowerCase()]![TOPUP_REVIEWED_SELECTOR.toLowerCase()] = bit(TxAction.EXECUTE_META_APPROVE);
    expect(() => roleBatchActions(officer, { ...state, grants: narrower })).toThrow(GrantConflictError);
  });

  it("grants the owner sign-only and the broadcaster execute-only actions on the reviewed path", () => {
    const owner = GRANTS.find((g) => g.role === OWNER_ROLE && g.selector === TOPUP_REVIEWED_SELECTOR)!;
    const broadcaster = GRANTS.find((g) => g.role === BROADCASTER_ROLE && g.selector === TOPUP_REVIEWED_SELECTOR)!;
    expect(owner.actions).toEqual([TxAction.SIGN_META_APPROVE, TxAction.SIGN_META_CANCEL]);
    expect(broadcaster.actions).toEqual([TxAction.EXECUTE_META_APPROVE, TxAction.EXECUTE_META_CANCEL]);
  });
});

