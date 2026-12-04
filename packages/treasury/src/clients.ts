/** viem clients for Base Sepolia: one public client, and a wallet client per key (broadcaster, officer, owner). */
import { createPublicClient, createWalletClient, http, type Chain, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

export const chain: Chain = baseSepolia;

export function publicClientFor(rpcUrl: string): PublicClient {
  return createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
}

export function walletFor(rpcUrl: string, privateKey: Hex): WalletClient {
  return createWalletClient({ account: privateKeyToAccount(privateKey), chain, transport: http(rpcUrl) });
}

export const addressOf = (wallet: WalletClient) => {
  if (!wallet.account) throw new Error("wallet client has no account");
  return wallet.account.address;
};
