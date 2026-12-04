/**
 * Configures the minted treasury: one guard-config batch (schemas + whitelists) and one role-config batch (officer
 * role + grants), each a meta-transaction signed by the owner and submitted by the broadcaster. It reads the account
 * back first and sends only what is missing, then `flowReadiness` must report every flow open.
 */
import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardController,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RB,
  RUNTIME_RBAC_OPERATION_TYPES,
  TxAction,
  flowReadiness,
  formatFlowReadiness,
  guardConfigBatchExecutionParams,
  resolveHandlerForSelectors,
  roleConfigBatchExecutionParams,
  type FlowReadiness,
} from "@bloxchain/sdk";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import {
  FLOWS,
  FUNCTIONS,
  GRANTS,
  OFFICER_HANDLER_GRANTS,
  OFFICER_ROLE,
  guardBatchActions,
  roleBatchActions,
  type AccountState,
  type TreasuryTargets,
} from "./batches.js";
import { chain } from "./clients.js";
import { signNewMetaTx, submitSigned, type Broadcaster } from "./metatx.js";

/** Gas for the inner batch execution (the outer transaction is estimated by the wallet). */
export const GUARD_BATCH_GAS = 1_500_000n;
export const ROLE_BATCH_GAS = 2_000_000n;

const lower = (s: string) => s.toLowerCase();

/**
 * A reader for the account. Registry views are permissioned (`_validateAnyRole`): a reader with no role sends
 * `from = 0x0` and is refused, so reads go out as a role holder (`readAs`, e.g. the owner), which needs no key.
 */
export function readerFor(publicClient: PublicClient, account: Address, readAs: Address): GuardController {
  return new GuardController(publicClient, undefined, account, chain, readAs);
}

export async function readAccountState(reader: GuardController): Promise<AccountState> {
  const functions = await reader.getSupportedFunctions();
  const whitelist: Record<string, Address[]> = {};
  for (const f of FUNCTIONS) {
    if (functions.some((s) => lower(s) === lower(f.selector))) whitelist[lower(f.selector)] = await reader.getFunctionWhitelistTargets(f.selector);
  }
  const roles = await reader.getSupportedRoles();
  const exists = (r: Hex) => roles.some((x) => lower(x) === lower(r));
  const officerWallets = exists(OFFICER_ROLE) ? await reader.getAuthorizedWallets(OFFICER_ROLE) : [];
  const grants: Record<string, Record<string, number>> = {};
  for (const role of new Set(GRANTS.map((g) => g.role))) {
    if (!exists(role)) continue;
    const perms = (await reader.getActiveRolePermissions(role)) as { functionSelector: Hex; grantedActionsBitmap: number | bigint }[];
    grants[lower(role)] = Object.fromEntries(perms.map((p) => [lower(p.functionSelector), Number(p.grantedActionsBitmap)]));
  }
  return { functions, whitelist, roles, officerWallets, grants };
}

export type Readiness = {
  open: boolean;
  flows: { name: string; readiness: FlowReadiness }[];
  /** The officer's handler grants (`flowReadiness` checks execution selectors only). */
  handlers: { selector: Hex; held: boolean }[];
};

export async function checkReadiness(reader: GuardController, account: Address, targets: TreasuryTargets): Promise<Readiness> {
  const flows = [];
  for (const f of FLOWS) {
    const readiness = await flowReadiness(reader, { selector: f.selector, targets: [targets[f.target]], roles: f.roles, accountAddress: account });
    flows.push({ name: f.name, readiness });
  }
  let officerGrants: Record<string, number> = {};
  try {
    const perms = (await reader.getActiveRolePermissions(OFFICER_ROLE)) as { functionSelector: Hex; grantedActionsBitmap: number | bigint }[];
    officerGrants = Object.fromEntries(perms.map((p) => [lower(p.functionSelector), Number(p.grantedActionsBitmap)]));
  } catch {
    // the role does not exist yet: every handler grant is missing
  }
  const handlers = OFFICER_HANDLER_GRANTS.map((g) => {
    const need = g.actions.reduce<number>((m, a) => m | (1 << a), 0);
    return { selector: g.selector, held: ((officerGrants[lower(g.selector)] ?? 0) & need) === need };
  });
  return { open: flows.every((f) => f.readiness.open) && handlers.every((h) => h.held), flows, handlers };
}

export function formatReadiness(r: Readiness): string {
  const lines = r.flows.map((f) => `${f.name}: ${f.readiness.open ? "open" : `NOT OPEN\n${formatFlowReadiness(f.readiness)}`}`);
  for (const h of r.handlers) lines.push(`officer handler grant ${h.selector}: ${h.held ? "held" : "MISSING"}`);
  return lines.join("\n");
}

export type ConfigureInput = {
  publicClient: PublicClient;
  account: Address;
  owner: WalletClient;
  broadcaster: WalletClient;
  officer: Address;
  targets: TreasuryTargets;
  log?: (line: string) => void;
};

export type ConfigureResult = { guardBatchTx?: Hex; roleBatchTx?: Hex; readiness: Readiness };

export async function configure(input: ConfigureInput): Promise<ConfigureResult> {
  const log = input.log ?? (() => {});
  const ownerAddress = input.owner.account?.address;
  if (!ownerAddress) throw new Error("the owner wallet has no account");
  const reader = readerFor(input.publicClient, input.account, ownerAddress);
  const b: Broadcaster = { publicClient: input.publicClient, wallet: input.broadcaster, account: input.account };
  const result: ConfigureResult = { readiness: undefined as unknown as Readiness };

  const guard = guardBatchActions(input.targets, await readAccountState(reader));
  if (guard.length > 0) {
    log(`guard-config batch: ${guard.length} action(s)`);
    const signed = await signNewMetaTx({
      publicClient: input.publicClient,
      signer: input.owner,
      account: input.account,
      handlerSelector: GC.GUARD_CONFIG_BATCH_META_SELECTOR,
      action: TxAction.SIGN_META_REQUEST_AND_APPROVE,
      target: input.account,
      gasLimit: GUARD_BATCH_GAS,
      operationType: GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH,
      executionSelector: GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
      executionParams: guardConfigBatchExecutionParams(input.publicClient, input.account, guard),
    });
    result.guardBatchTx = (await submitSigned(b, signed)).hash;
    log(`guard-config batch completed in ${result.guardBatchTx}`);
  } else {
    log("guard-config: schemas and whitelists already in place");
  }

  const state = await readAccountState(reader);
  // Pre-flight every grant's handlerForSelectors against the live schema (HandlerForSelectorMismatch costs gas).
  for (const g of GRANTS) await resolveHandlerForSelectors(reader, g.selector, g.handlerForSelectors);
  const roles = roleBatchActions(input.officer, state);
  if (roles.length > 0) {
    log(`role-config batch: ${roles.length} action(s)`);
    const signed = await signNewMetaTx({
      publicClient: input.publicClient,
      signer: input.owner,
      account: input.account,
      handlerSelector: RB.ROLE_CONFIG_BATCH_META_SELECTOR,
      action: TxAction.SIGN_META_REQUEST_AND_APPROVE,
      target: input.account,
      gasLimit: ROLE_BATCH_GAS,
      operationType: RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
      executionSelector: RB.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
      executionParams: roleConfigBatchExecutionParams(input.publicClient, input.account, roles),
    });
    result.roleBatchTx = (await submitSigned(b, signed)).hash;
    log(`role-config batch completed in ${result.roleBatchTx}`);
  } else {
    log("role-config: officer role and grants already in place");
  }

  result.readiness = await checkReadiness(reader, input.account, input.targets);
  if (!result.readiness.open) throw new Error(`treasury flows are not open after configuration:\n${formatReadiness(result.readiness)}`);
  return result;
}
