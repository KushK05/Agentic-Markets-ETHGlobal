/**
 * The governed treasury's configuration (WP7), as pure data: the guard-config batch (schemas and whitelists) and the
 * role-config batch (who may sign or submit what), plus the flows `flowReadiness` must report open.
 *
 * Everything here is computed offline with the SDK encoders; `configure.ts` reads the account back first and sends
 * only the rows that are missing, so a repeat run sends nothing.
 *
 * Wiring notes (Bloxchain 2.0, read from the protocol source):
 * - `REGISTER_FUNCTION` gives a selector `enforceHandlerRelations: true` with `handlerForSelectors: [self]`, so every
 *   grant on a self-registered selector self-references (the SDK default when `handlerForSelectors` is omitted).
 * - A governed call checks permission on the execution selector **and** on the handler it arrives through
 *   (`requestAndApproveExecution`, `executeWithTimeLock`, ...). OWNER and BROADCASTER hold the handler grants from
 *   `initialize`; the officer's runtime role needs its own two handler grants. Handler schemas list themselves.
 * - One grant may not hold a meta-sign and a meta-execute action on the same selector, so the owner (or the officer)
 *   signs and the broadcaster submits.
 * - `initialize` registers `transfer` but not `approve`, so the guard batch registers `approve(address,uint256)`.
 */
import {
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardConfigActionType,
  RoleConfigActionType,
  TxAction,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  type GuardConfigAction,
  type RoleConfigAction,
} from "@bloxchain/sdk";
import { keccak256, toBytes, toFunctionSelector, type Address, type Hex, type PublicClient } from "viem";

export const TOPUP_INSTANT_SIGNATURE = "topUpInstant(uint256,bytes32)";
export const TOPUP_REVIEWED_SIGNATURE = "topUpReviewed(uint256,bytes32)";
export const USDC_APPROVE_SIGNATURE = "approve(address,uint256)";

export const TOPUP_INSTANT_SELECTOR = toFunctionSelector(TOPUP_INSTANT_SIGNATURE);
export const TOPUP_REVIEWED_SELECTOR = toFunctionSelector(TOPUP_REVIEWED_SIGNATURE);
export const USDC_APPROVE_SELECTOR = toFunctionSelector(USDC_APPROVE_SIGNATURE);

export const OP_TOPUP_INSTANT = "CASH2ETH_TOPUP_INSTANT";
export const OP_TOPUP_REVIEWED = "CASH2ETH_TOPUP_REVIEWED";
export const OP_USDC_APPROVE = "CASH2ETH_USDC_APPROVE";

/** `operationType` of a runtime-registered function: `keccak256(operationName)` (EngineBlox.registerFunction). */
export const operationType = (name: string): Hex => keccak256(toBytes(name));

export const OFFICER_ROLE_NAME = "CASH2ETH_OFFICER";
/** Runtime role hash: `keccak256(roleName)` (BaseStateMachine._createRole). */
export const OFFICER_ROLE = keccak256(toBytes(OFFICER_ROLE_NAME));
export const OFFICER_ROLE_MAX_WALLETS = 2n;
export const OWNER_ROLE = EngineBlox.OWNER_ROLE;
export const BROADCASTER_ROLE = EngineBlox.BROADCASTER_ROLE;
export const RECOVERY_ROLE = EngineBlox.RECOVERY_ROLE;

/** Bump when the desired role set changes (getting-started §8). */
export const ROLE_SET_VERSION = 1;

const A = TxAction;

export const INSTANT_ACTIONS = [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE];
export const REVIEWED_ACTIONS = [
  A.EXECUTE_TIME_DELAY_REQUEST,
  A.EXECUTE_TIME_DELAY_APPROVE,
  A.SIGN_META_APPROVE,
  A.EXECUTE_META_APPROVE,
  A.SIGN_META_CANCEL,
  A.EXECUTE_META_CANCEL,
];
export const APPROVE_ACTIONS = [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE];

export type FunctionSpec = { signature: string; selector: Hex; operationName: string; actions: TxAction[]; target: "topUp" | "usdc" };

export const FUNCTIONS: readonly FunctionSpec[] = [
  { signature: TOPUP_INSTANT_SIGNATURE, selector: TOPUP_INSTANT_SELECTOR, operationName: OP_TOPUP_INSTANT, actions: INSTANT_ACTIONS, target: "topUp" },
  { signature: TOPUP_REVIEWED_SIGNATURE, selector: TOPUP_REVIEWED_SELECTOR, operationName: OP_TOPUP_REVIEWED, actions: REVIEWED_ACTIONS, target: "topUp" },
  { signature: USDC_APPROVE_SIGNATURE, selector: USDC_APPROVE_SELECTOR, operationName: OP_USDC_APPROVE, actions: APPROVE_ACTIONS, target: "usdc" },
];

export type Grant = { role: Hex; roleName: string; selector: Hex; actions: TxAction[]; handlerForSelectors: Hex[] };

const grant = (role: Hex, roleName: string, selector: Hex, actions: TxAction[]): Grant => ({
  role,
  roleName,
  selector,
  actions,
  handlerForSelectors: [selector],
});

/**
 * Every grant the treasury needs beyond `initialize`'s defaults. The officer never gets `transfer`, `approve` or a
 * config selector: only the two top-up selectors and the two handlers those calls arrive through.
 */
export const GRANTS: readonly Grant[] = [
  grant(OFFICER_ROLE, OFFICER_ROLE_NAME, TOPUP_INSTANT_SELECTOR, [A.SIGN_META_REQUEST_AND_APPROVE]),
  grant(OFFICER_ROLE, OFFICER_ROLE_NAME, TOPUP_REVIEWED_SELECTOR, [A.EXECUTE_TIME_DELAY_REQUEST]),
  grant(OFFICER_ROLE, OFFICER_ROLE_NAME, GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, [A.SIGN_META_REQUEST_AND_APPROVE]),
  grant(OFFICER_ROLE, OFFICER_ROLE_NAME, GC.EXECUTE_WITH_TIMELOCK_SELECTOR, [A.EXECUTE_TIME_DELAY_REQUEST]),
  grant(OWNER_ROLE, "OWNER", TOPUP_REVIEWED_SELECTOR, [A.SIGN_META_APPROVE, A.SIGN_META_CANCEL]),
  grant(OWNER_ROLE, "OWNER", USDC_APPROVE_SELECTOR, [A.SIGN_META_REQUEST_AND_APPROVE]),
  grant(BROADCASTER_ROLE, "BROADCASTER", TOPUP_INSTANT_SELECTOR, [A.EXECUTE_META_REQUEST_AND_APPROVE]),
  grant(BROADCASTER_ROLE, "BROADCASTER", TOPUP_REVIEWED_SELECTOR, [A.EXECUTE_META_APPROVE, A.EXECUTE_META_CANCEL]),
  grant(BROADCASTER_ROLE, "BROADCASTER", USDC_APPROVE_SELECTOR, [A.EXECUTE_META_REQUEST_AND_APPROVE]),
];

export type TreasuryTargets = { topUp: Address; usdc: Address };

/** What is already on the account; the batches below leave out anything present. */
export type AccountState = {
  /** Registered function selectors (`getSupportedFunctions`). */
  functions: readonly Hex[];
  /** Whitelisted targets per selector (`getFunctionWhitelistTargets`). */
  whitelist: Readonly<Record<string, readonly Address[]>>;
  /** Roles that exist (`getSupportedRoles`). */
  roles: readonly Hex[];
  /** Wallets of the officer role (`getAuthorizedWallets`). */
  officerWallets: readonly Address[];
  /** Granted selector -> action bitmap, per role (`getActiveRolePermissions`). */
  grants: Readonly<Record<string, Readonly<Record<string, number>>>>;
};

export const EMPTY_STATE: AccountState = { functions: [], whitelist: {}, roles: [], officerWallets: [], grants: {} };

const lower = (s: string) => s.toLowerCase();
const has = (list: readonly string[], x: string) => list.some((y) => lower(y) === lower(x));

/** The SDK encoders do not call the chain (their client and definition arguments are unused); kept for their signature. */
const NO_CLIENT = undefined as unknown as PublicClient;
const NO_DEFINITION = "0x0000000000000000000000000000000000000000" as Address;

/** Guard-config actions still missing: REGISTER_FUNCTION before ADD_TARGET_TO_WHITELIST for each function. */
export function guardBatchActions(targets: TreasuryTargets, state: AccountState = EMPTY_STATE): GuardConfigAction[] {
  const register: GuardConfigAction[] = [];
  const whitelist: GuardConfigAction[] = [];
  for (const f of FUNCTIONS) {
    if (!has(state.functions, f.selector)) {
      register.push({
        actionType: GuardConfigActionType.REGISTER_FUNCTION,
        data: encodeRegisterFunction(NO_CLIENT, NO_DEFINITION, f.signature, f.operationName, f.actions),
      });
    }
    const target = targets[f.target];
    if (!has(state.whitelist[lower(f.selector)] ?? [], target)) {
      whitelist.push({
        actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
        data: encodeAddTargetToWhitelist(NO_CLIENT, NO_DEFINITION, f.selector, target),
      });
    }
  }
  return [...register, ...whitelist];
}

export class GrantConflictError extends Error {}

/**
 * Role-config actions still missing: CREATE_ROLE, then ADD_WALLET, then ADD_FUNCTION_TO_ROLE. A grant that exists
 * with a different bitmap is not silently replaced (that needs REMOVE + ADD, and handler grants are not revocable).
 */
export function roleBatchActions(officer: Address, state: AccountState = EMPTY_STATE): RoleConfigAction[] {
  const actions: RoleConfigAction[] = [];
  if (!has(state.roles, OFFICER_ROLE)) {
    actions.push({
      actionType: RoleConfigActionType.CREATE_ROLE,
      data: encodeCreateRole(NO_CLIENT, NO_DEFINITION, OFFICER_ROLE_NAME, OFFICER_ROLE_MAX_WALLETS),
    });
  }
  if (!has(state.officerWallets, officer)) {
    actions.push({ actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(NO_CLIENT, NO_DEFINITION, OFFICER_ROLE, officer) });
  }
  for (const g of GRANTS) {
    const bitmap = Number(createBitmapFromActions(g.actions));
    const existing = state.grants[lower(g.role)]?.[lower(g.selector)];
    if (existing === undefined) {
      actions.push({
        actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
        data: encodeAddFunctionToRole(NO_CLIENT, NO_DEFINITION, g.role, {
          functionSelector: g.selector,
          grantedActionsBitmap: bitmap,
          handlerForSelectors: g.handlerForSelectors,
        }),
      });
    } else if ((existing & bitmap) !== bitmap) {
      throw new GrantConflictError(
        `${g.roleName} already holds ${g.selector} with action bitmap ${existing}, which lacks ${bitmap}; change it with REMOVE + ADD in one role batch`,
      );
    }
  }
  return actions;
}

export type FlowSpec = { name: string; selector: Hex; target: "topUp" | "usdc"; roles: { role: Hex; actions: TxAction[] }[] };

/** The flows `flowReadiness` must report open once configured. */
export const FLOWS: readonly FlowSpec[] = [
  {
    name: "instant top-up",
    selector: TOPUP_INSTANT_SELECTOR,
    target: "topUp",
    roles: [
      { role: OFFICER_ROLE, actions: [A.SIGN_META_REQUEST_AND_APPROVE] },
      { role: BROADCASTER_ROLE, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE] },
    ],
  },
  {
    name: "reviewed top-up",
    selector: TOPUP_REVIEWED_SELECTOR,
    target: "topUp",
    roles: [
      { role: OFFICER_ROLE, actions: [A.EXECUTE_TIME_DELAY_REQUEST] },
      { role: OWNER_ROLE, actions: [A.SIGN_META_APPROVE, A.SIGN_META_CANCEL] },
      { role: BROADCASTER_ROLE, actions: [A.EXECUTE_META_APPROVE, A.EXECUTE_META_CANCEL] },
    ],
  },
  {
    name: "USDC allowance",
    selector: USDC_APPROVE_SELECTOR,
    target: "usdc",
    roles: [
      { role: OWNER_ROLE, actions: [A.SIGN_META_REQUEST_AND_APPROVE] },
      { role: BROADCASTER_ROLE, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE] },
    ],
  },
];

/** The officer's handler grants, which `flowReadiness` (execution selectors only) does not cover. */
export const OFFICER_HANDLER_GRANTS = GRANTS.filter(
  (g) => g.role === OFFICER_ROLE && (g.selector === GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR || g.selector === GC.EXECUTE_WITH_TIMELOCK_SELECTOR),
);
