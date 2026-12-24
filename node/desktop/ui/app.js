// CUSP Node window. Every action is a Rust command that runs a `cusp-node` subcommand (src-tauri/src/lib.rs).
const invoke = window.__TAURI__.core.invoke;
const $ = (id) => document.getElementById(id);

function msg(text, isError = false) {
  const el = $("msg");
  el.textContent = text;
  el.className = isError ? "err" : "";
}

/** Read a nested field, or undefined. */
function pick(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

const usd = (micro) => (micro == null ? "—" : `$${(Number(micro) / 1e6).toFixed(4)}`);

function option(value, text, disabled = false) {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = text;
  o.disabled = disabled;
  return o;
}

/** `s.node` is `cusp-node status --json`: `{ config, state }` (node/src/cli.ts, node/src/state.ts). */
function render(s) {
  const n = s.node || {};
  const phase = pick(n, "state.link.phase");
  // Running from the app, the login service, or a terminal (cusp-node status marks a dead process "stopped").
  const running = s.appRunning || (s.service && s.service.running) || (!!phase && phase !== "stopped");
  const status = pick(n, "state.link.status");
  const dot = $("dot");
  if (n.error) {
    dot.className = "dot bad";
    $("conn").textContent = "cusp-node not found";
    $("conn-sub").textContent = n.error;
  } else if (!n.config) {
    dot.className = "dot off";
    $("conn").textContent = "Not set up";
    $("conn-sub").textContent = "Run `cusp-node quickstart` in a terminal first.";
  } else if (phase === "connected") {
    dot.className = status === "suspended" ? "dot bad" : status === "unregistered" ? "dot warn" : "dot on";
    $("conn").textContent = "Connected";
    $("conn-sub").textContent = `${status ? `provider status: ${status} · ` : ""}${n.config.api}`;
  } else {
    dot.className = running ? "dot warn" : "dot off";
    $("conn").textContent = running ? (phase ? `Connecting (${phase})…` : "Starting…") : "Stopped";
    const close = pick(n, "state.link.lastClose");
    $("conn-sub").textContent = close ? `last close: ${close.code} ${close.reason}` : s.service && s.service.installed ? `login service (${s.service.kind}) installed` : "runs while this app is open";
  }
  $("start").disabled = !!running;
  $("stop").disabled = !running;
  $("earned").textContent = usd(pick(n, "state.today.earnedMicro"));
  $("requests").textContent = pick(n, "state.today.requests") ?? "—";
  $("inflight").textContent = running ? (pick(n, "state.inflight") ?? "—") : "0";
  const models = pick(n, "config.models") || [];
  $("current-model").textContent = models.length ? models.join(", ") : "no model configured";
}

async function refresh() {
  try {
    render(await invoke("status"));
  } catch (e) {
    msg(String(e), true);
  }
}

async function loadModels() {
  try {
    const v = await invoke("engines");
    const sel = $("model");
    sel.replaceChildren();
    const byPull = new Map((v.catalog || []).filter((c) => c.pull).map((c) => [c.pull.toLowerCase(), c.id]));
    for (const e of v.engines || []) {
      for (const m of e.models) {
        const model = byPull.get(m.toLowerCase()) ?? null;
        sel.appendChild(option(JSON.stringify({ engineUrl: e.url, engineKind: e.engine, engineModel: m, model }), `${model ?? m}  (${e.engine}${model ? `, ${m}` : ""})`));
      }
    }
    if (!sel.options.length) sel.appendChild(option("", "No engine running: run `cusp-node quickstart`", true));
    $("hw").textContent = `${v.hardware.summary}${v.recommended ? ` · recommended: ${v.recommended.id}` : ""}`;
  } catch (e) {
    msg(`engines: ${e}`, true);
  }
}

async function act(button, fn, okText) {
  button.disabled = true;
  try {
    const out = await fn();
    msg(okText ?? String(out ?? "done"));
  } catch (e) {
    msg(String(e), true);
  } finally {
    button.disabled = false;
    refresh();
  }
}

$("start").onclick = () => act($("start"), () => invoke("start"), "Starting…");
$("stop").onclick = () => act($("stop"), () => invoke("stop"), "Stopped");
$("apply-model").onclick = () => {
  const v = $("model").value;
  if (!v.startsWith("{")) return;
  const { engineUrl, engineKind, engineModel, model } = JSON.parse(v);
  act($("apply-model"), () => invoke("set_model", { engineUrl, engineKind, engineModel, model }), `Now serving ${model ?? engineModel}`);
};
$("backup").onclick = () => act($("backup"), () => invoke("backup"));
$("autostart").onchange = async (e) => {
  try {
    e.target.checked = await invoke("autostart_set", { enabled: e.target.checked });
  } catch (err) {
    msg(String(err), true);
  }
};

invoke("autostart_get").then((on) => ($("autostart").checked = on)).catch(() => {});
refresh();
loadModels();
setInterval(refresh, 5000);
