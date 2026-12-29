import { CUSP_V2_PROGRAM } from "../anchor/receipts";
import { buildStats, type StatsEnv } from "./build";
import { syncChain, type ChainRpc } from "./chain";

/** Read what is new on chain, add everything up and keep the answer. The figures still go out when the chain cannot be read. */
export async function refreshStats(env: StatsEnv, rpc: ChainRpc | null, now: number): Promise<void> {
  if (rpc) await syncChain(env.DB, rpc, env.CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM, now).catch((e: unknown) => console.log(`stats chain: ${String(e)}`));
  const body = await buildStats(env, now);
  await env.DB.prepare("INSERT INTO stats_state (key, value, at) VALUES ('body', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at").bind(JSON.stringify(body), now).run();
}
