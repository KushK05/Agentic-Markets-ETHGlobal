/** Bridge settings from the environment (`.env` section 8). Keys are passed on, never logged. */
import { fileURLToPath } from "node:url";

type Source = Record<string, string | undefined>;

export type ReserveAccount = { accountId: string; privateKey: string };

export type BridgeConfig = {
  port: number;
  corsOrigins: string[];
  /** Hedera account that pays bridged top-ups; unset disables the watcher (the API still runs). */
  reserve?: ReserveAccount;
  /** MCP server origin and operator token for `POST /operator/events`; unset means events are not recorded. */
  mcp?: { base: URL; token: string };
  pollMs: number;
  dataFile: string;
};

const opt = (env: Source, k: string) => {
  const v = env[k]?.trim();
  return v ? v : undefined;
};

/**
 * `BRIDGE_RESERVE_ACCOUNT` is a Hedera account id (`0.0.x`, key in `BRIDGE_RESERVE_KEY`) or the prefix of a demo account
 * in `.env.accounts` (e.g. `COORDINATOR`, read as `COORDINATOR_ID` / `COORDINATOR_KEY`).
 */
export function reserveAccount(env: Source): ReserveAccount | undefined {
  const v = opt(env, "BRIDGE_RESERVE_ACCOUNT");
  if (!v) return undefined;
  if (/^\d+\.\d+\.\d+$/.test(v)) {
    const privateKey = opt(env, "BRIDGE_RESERVE_KEY");
    if (!privateKey) throw new Error("BRIDGE_RESERVE_ACCOUNT is an account id: set BRIDGE_RESERVE_KEY too");
    return { accountId: v, privateKey };
  }
  const prefix = v.toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*$/.test(prefix)) throw new Error("BRIDGE_RESERVE_ACCOUNT must be 0.0.x or a demo account prefix");
  const accountId = opt(env, `${prefix}_ID`);
  const privateKey = opt(env, `${prefix}_KEY`);
  if (!accountId || !privateKey) throw new Error(`BRIDGE_RESERVE_ACCOUNT=${v}: ${prefix}_ID and ${prefix}_KEY are not in the environment`);
  return { accountId, privateKey };
}

export function loadBridgeConfig(env: Source): BridgeConfig {
  const port = Number(opt(env, "BRIDGE_PORT") ?? 4040);
  if (!Number.isInteger(port) || port <= 0) throw new Error("BRIDGE_PORT must be a port number");
  const pollMs = Number(opt(env, "BRIDGE_POLL_MS") ?? 10_000);
  if (!Number.isInteger(pollMs) || pollMs < 1_000) throw new Error("BRIDGE_POLL_MS must be at least 1000");
  const token = opt(env, "MCP_OPERATOR_TOKEN");
  const reserve = reserveAccount(env);
  return {
    port,
    corsOrigins: (opt(env, "CORS_ORIGINS") ?? "http://localhost:3000").split(",").map((s) => s.trim()).filter(Boolean),
    ...(reserve ? { reserve } : {}),
    ...(token ? { mcp: { base: new URL(opt(env, "MCP_RESOURCE_URL") ?? "http://localhost:4030/mcp"), token } } : {}),
    pollMs,
    dataFile: opt(env, "BRIDGE_DATA_FILE") ?? fileURLToPath(new URL("../data/bridge.json", import.meta.url)),
  };
}
