/**
 * Mints the lender's governed treasury: a Bloxchain `BasicAccount` cloned by the official `BasicFactory` on Base
 * Sepolia (getting-started "Provisioning an account from npm alone").
 *
 * The mint must be a **direct EOA call by the owner** (`initialOwner == msg.sender`, and under the EIP-7825 gas cap no
 * contract frame may sit in front of the factory: getting-started §5, M-1), sent with the catalog gas limit.
 * Idempotent: an account already recorded in `treasury.json` that passes the shape gate for this owner is kept.
 */
import { createRequire } from "node:module";
import {
  BasicFactory,
  assertNetworkIsOfficial,
  assertOwnedAccount,
  basicFactorySendGasLimit,
  getOfficialBasicMint,
  resolveOfficialNetwork,
  type OfficialAddressesFile,
} from "@bloxchain/sdk";
import type { Address, PublicClient, WalletClient } from "viem";
import { chain } from "./clients.js";
import { BASE_SEPOLIA_CHAIN_ID, type TreasuryRecord } from "./config.js";

const require = createRequire(import.meta.url);

/** The official catalog shipped with `@bloxchain/contracts` (never the git-ignored lab `deployed-addresses.json`). */
export function officialBaseSepolia() {
  const official = require("@bloxchain/contracts/official-deployed-addresses.json") as OfficialAddressesFile;
  const network = resolveOfficialNetwork(official, BASE_SEPOLIA_CHAIN_ID);
  assertNetworkIsOfficial(network);
  return { network, mint: getOfficialBasicMint(network), sendGasLimit: basicFactorySendGasLimit(network) };
}

export type ProvisionInput = {
  publicClient: PublicClient;
  /** The owner's own wallet: it sends the mint and becomes `owner()`. */
  ownerWallet: WalletClient;
  broadcaster: Address;
  recovery: Address;
  timeLockPeriodSec: bigint;
  existing?: TreasuryRecord;
  log?: (line: string) => void;
};

export type ProvisionResult = { record: TreasuryRecord; minted: boolean };

export async function provision(input: ProvisionInput): Promise<ProvisionResult> {
  const log = input.log ?? (() => {});
  const owner = input.ownerWallet.account?.address;
  if (!owner) throw new Error("the owner wallet has no account");
  const { mint, sendGasLimit } = officialBaseSepolia();
  const factory = new BasicFactory(input.publicClient, input.ownerWallet, mint.factory, chain, sendGasLimit);

  if (input.existing) {
    const account = input.existing.account;
    await assertOwnedAccount(input.publicClient, account, owner);
    if (!(await factory.isClone(account))) throw new Error(`${account} was not minted by the official BasicFactory ${mint.factory}`);
    log(`treasury account ${account} already provisioned for ${owner}; nothing sent`);
    return { record: input.existing, minted: false };
  }

  log(`minting a BasicAccount from BasicFactory ${mint.factory} (owner ${owner}, gas limit ${sendGasLimit})`);
  const tx = await factory.cloneBlox(
    { initialOwner: owner, broadcaster: input.broadcaster, recovery: input.recovery, timeLockPeriodSec: input.timeLockPeriodSec },
    { from: owner },
  );
  const receipt = await tx.wait();
  if (receipt.status !== "success") throw new Error(`mint ${tx.hash} reverted`);
  const account = factory.cloneAddressFromReceipt(receipt);
  if (!account) throw new Error(`no BloxCloned event in the mint receipt ${tx.hash}`);
  await assertOwnedAccount(input.publicClient, account, owner);
  log(`minted ${account} in ${tx.hash}`);
  return {
    minted: true,
    record: {
      chainId: BASE_SEPOLIA_CHAIN_ID,
      account,
      factory: mint.factory,
      implementation: mint.implementation,
      owner,
      broadcaster: input.broadcaster,
      recovery: input.recovery,
      timeLockPeriodSec: input.timeLockPeriodSec.toString(),
      mintTx: tx.hash,
      mintedBlock: receipt.blockNumber.toString(),
    },
  };
}
