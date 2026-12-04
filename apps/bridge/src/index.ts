/** `pnpm -F @casheth/bridge start`: the Cash2ETH bridge (broadcaster API). */
import { listenHost, loadEnv } from "@casheth/shared";
import { loadBridgeConfig } from "./config.js";
import { liveBridge } from "./live.js";
import { createBridgeApp } from "./server.js";

const env = loadEnv();
const cfg = loadBridgeConfig(env as unknown as Record<string, string | undefined>);
const log = (line: string, fields?: Record<string, unknown>) => console.log(`[bridge] ${line}${fields ? ` ${JSON.stringify(fields)}` : ""}`);
const bridge = await liveBridge(env, cfg, log);
const host = listenHost(env);
createBridgeApp(bridge.app).listen(cfg.port, host, (error?: Error) => {
  if (error) throw error;
  log(`listening on http://${host}:${cfg.port} (${bridge.describe})`);
});
