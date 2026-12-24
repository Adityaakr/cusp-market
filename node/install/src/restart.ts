/**
 * `cusp-node restart`. A node that runs as a login service is stopped and started through launchd or systemd, whose
 * stop drains: requests in flight finish first. Any other running node (a terminal, a container) restarts itself in
 * place (node/src/reload.ts). Either way this returns once the node is back, and says where it stands.
 */
import { nodeHome } from "../../src/home";
import { appliedLine } from "../../src/reload";
import { pidAlive, readState, type RuntimeState } from "../../src/state";
import { run, type Run } from "./hardware";
import { serviceIsFor, serviceKind, servicePid, serviceStatus, startService, stopService, stopTimeout, type ServiceKind } from "./service";

export interface RestartDeps {
  run?: Run;
  kind?: ServiceKind;
  out?: (s: string) => void;
  /** Restart a node no service manager owns. */
  inPlace: () => Promise<number>;
  serviceIsFor?: (home: string, kind: ServiceKind) => boolean;
  alive?: (pid: number) => boolean;
  waitMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Stop the service, wait until its process has really gone (it drains first), start it again. */
export async function restartService(d: Pick<RestartDeps, "run" | "kind" | "alive"> = {}): Promise<{ ok: boolean; detail: string }> {
  const r = d.run ?? run;
  const kind = d.kind ?? (await serviceKind(r));
  const alive = d.alive ?? pidAlive;
  const pid = await servicePid(r, kind);
  await stopService(r, kind);
  // launchctl bootout returns before a draining process has exited, and a start before that fails.
  const until = Date.now() + stopTimeout({ bin: "", home: "", logDir: "", env: {} }) * 1000 + 5_000;
  while (pid && alive(pid) && Date.now() < until) await sleep(200);
  let started = await startService(r, kind);
  for (let i = 0; i < 5 && !started.ok; i++) {
    await sleep(1000);
    started = await startService(r, kind);
  }
  return { ok: started.ok, detail: started.detail };
}

export async function restartMain(home: string, d: RestartDeps): Promise<number> {
  const out = d.out ?? ((s: string) => console.log(s));
  const r = d.run ?? run;
  const kind = d.kind ?? (await serviceKind(r));
  const st = await serviceStatus(r, kind);
  const paths = nodeHome(home);
  const before = readState(paths.state);
  const alive = d.alive ?? pidAlive;
  const live = before && before.link.phase !== "stopped" && alive(before.pid) ? before : null;
  const ours = st.installed && (d.serviceIsFor ?? serviceIsFor)(home, kind);
  // A node started by hand from the same directory while the service is stopped restarts itself.
  if (!ours || (!st.running && live)) return d.inPlace();

  out(st.running ? `restarting the ${kind} service${live ? ` (pid ${live.pid}): requests in flight finish first` : ""} …` : `the ${kind} service is not running; starting it …`);
  const startedAfter = Date.now();
  const s = await restartService({ run: r, kind, alive });
  if (!s.ok) {
    out(`the service did not start again: ${s.detail}. Check cusp-node service status and ${home}/logs/node.log`);
    return 1;
  }
  const until = Date.now() + (d.waitMs ?? 45_000);
  let now: RuntimeState | null = null;
  while (Date.now() < until) {
    now = readState(paths.state);
    if (now && now.startedAt >= startedAfter && (now.link.phase === "connected" || now.link.phase === "backoff")) {
      out(appliedLine({ kind: "applied", pid: now.pid, state: now }, `restarted, cusp-node ${now.version}`)!);
      return 0;
    }
    await sleep(200);
  }
  out(`the service started, but the node has not reported in yet: see cusp-node status and ${home}/logs/node.log`);
  return 1;
}
