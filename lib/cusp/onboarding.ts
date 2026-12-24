/**
 * "Next steps" for a provider that is not earning yet: what is done, what to do now and what is in the way, from the
 * gateway's onboarding record, the wallet's balances and the admission reports. Pure, so every state is tested.
 */
import type { ApiAdmission, ApiOnboarding, OnboardingNode } from "./api-types";

/** The program's minimum stake (its config sets it). The program refuses less, whatever this says. */
export const MIN_STAKE_MICRO = 10_000_000n;
/** SOL to register: rent for the provider, stake, receipt key and offer accounts, and the fees. */
export const REGISTER_LAMPORTS = 10_000_000n;
/** Rent for what a community model without a price still needs on chain: its entry, the developer vault and the offer. */
export const COMMUNITY_LAMPORTS = 13_000_000n;
/** SOL a registered provider keeps for fees (repricing, settling). */
export const FEE_LAMPORTS = 1_000_000n;

export type StepId = "node" | "wallet" | "fund" | "register" | "admission";
/** `waiting`: nothing to do, it finishes by itself. `blocked`: something named in the detail must happen first. */
export type StepState = "done" | "todo" | "waiting" | "blocked";
export interface Step {
  id: StepId;
  state: StepState;
  /** What is true now. */
  detail: string;
}

export interface Balances {
  lamports: bigint;
  micro: Record<string, bigint>;
}

/**
 * Where a registered provider stands with admission, from its status on chain: the verifier moves it to probation when
 * its models pass, and to active when probation ends. Null when there is no on-chain status (house providers).
 * `communityOnly`: it serves nothing but models of its own, which have no reference answers and so no admission.
 */
export function standing(chainStatus: string | null | undefined, communityOnly = false): { status: string; label: string; detail: string } | null {
  switch (chainStatus) {
    case "registered":
      if (communityOnly) return { status: "registered", label: "registered", detail: "Nothing to pass: models published under the provider's own name get no canaries, and their tier stays signed." };
      return { status: "registered", label: "awaiting admission", detail: "Admission has not passed yet. The checks run on their own while the node is online." };
    case "probation":
      return { status: "probation", label: "admission passed", detail: "Admission passed. On probation until 7 days, 1,000 requests and 5 different buyers; then full traffic." };
    case "active":
      return { status: "active", label: "active", detail: "Admission passed and probation is over: full traffic." };
    case "suspended":
    case "exiting":
      return { status: chainStatus, label: chainStatus, detail: chainStatus === "suspended" ? "Suspended: no requests are routed to it." : "Leaving: its stake is unbonding." };
    default:
      return null;
  }
}

/** Whether what a provider serves now is only models of its own. */
export const communityOnly = (eps: readonly { community?: boolean; connected: boolean }[] | undefined): boolean => {
  const now = eps?.some((e) => e.connected) ? eps.filter((e) => e.connected) : eps;
  return !!now?.length && now.every((e) => e.community);
};

/** The node to set up: the one asked for, else a registered one (connected first), else a connected one. */
export function pickNode(o: ApiOnboarding, wanted: string | null): OnboardingNode | null {
  const rank = (n: OnboardingNode) => (n.signer === wanted ? 0 : n.registered ? (n.connected ? 1 : 2) : n.connected ? 3 : 4);
  return [...o.nodes].sort((a, b) => rank(a) - rank(b) || b.last_seen - a.last_seen)[0] ?? null;
}

/** Served models with no offer for the build this node runs. */
export function unpricedModels(o: ApiOnboarding, node: OnboardingNode | null): OnboardingNode["models"] {
  return (node?.models ?? []).filter((m) => m.accepted && o.chain?.offers[m.id]?.manifestRoot !== m.manifest_root);
}

/** What registration still lacks for this node, on a provider that can change it. */
export function missing(o: ApiOnboarding, node: OnboardingNode): { provider: boolean; key: boolean; stake: boolean; prices: OnboardingNode["models"] } {
  return { provider: !o.chain, key: !o.chain?.signers.includes(node.signer), stake: BigInt(o.chain?.stake_micro ?? "0") < MIN_STAKE_MICRO, prices: unpricedModels(o, node) };
}

/** @param linked The connected wallet is this provider's authority. */
export function nextSteps(o: ApiOnboarding, node: OnboardingNode | null, linked: boolean, balances: Balances | null, admission: ApiAdmission[]): Step[] {
  const chain = o.chain;
  const accepted = (node?.models ?? []).filter((m) => m.accepted);
  const stake = BigInt(chain?.stake_micro ?? "0");
  const out: Step[] = [];
  const add = (id: StepId, state: StepState, detail: string) => out.push({ id, state, detail });

  if (!node) add("node", "todo", "No node has connected for this wallet yet.");
  else if (!node.connected) add("node", "todo", "Your node is offline. Start it on your machine.");
  else if (!accepted.length) add("node", "blocked", node.models[0]?.reason ? `Connected, but it serves nothing CUSP can route: ${node.models[0].reason}. You can publish any model that runs on this machine under your own name.` : "Connected, but it serves no model yet. Publish any model that runs on this machine under your own name.");
  else if (accepted.every((m) => m.phase === "loading")) add("node", "waiting", "Connected. The engine is still loading the model.");
  else add("node", "done", `Online, serving ${accepted.map((m) => m.id).join(", ")}.`);

  // A registered provider's wallet has signed for it, whoever is looking.
  if (linked || chain) add("wallet", "done", linked ? "The connected wallet is this provider." : "A wallet registered this provider.");
  else add("wallet", "todo", "The wallet this node announces is not connected here.");

  const needSol = (chain ? FEE_LAMPORTS : REGISTER_LAMPORTS) + COMMUNITY_LAMPORTS * BigInt(unpricedModels(o, node).filter((m) => m.community).length);
  const holds = Object.values(balances?.micro ?? {}).reduce((a, b) => (a > b ? a : b), 0n);
  const sol = !!balances && balances.lamports >= needSol;
  const usdc = stake >= MIN_STAKE_MICRO || holds >= MIN_STAKE_MICRO - stake;
  if (!balances) add("fund", "waiting", "Reading the wallet's balance.");
  else if (sol && usdc) add("fund", "done", chain ? "Enough SOL for network fees." : "Enough SOL for fees and USDC for the stake.");
  else add("fund", "todo", !sol && !usdc ? "The wallet needs SOL for fees and 10 USDC to stake." : !sol ? "The wallet needs a little SOL for network fees." : "The wallet needs 10 USDC to stake.");
  const funded = !balances || (sol && usdc);

  const lacks = node ? missing(o, node) : null;
  if (chain?.status === "exiting") add("register", "blocked", "This provider is leaving: its stake is unbonding.");
  else if (chain?.status === "suspended") add("register", "blocked", "This provider is suspended, so no requests are routed to it.");
  else if (!node || !lacks) add("register", "blocked", "Connect a node first: its key signs the registration with you.");
  else if (!lacks.key && !lacks.stake && !lacks.prices.length) add("register", "done", "Registered and staked, with a price for every model you serve.");
  else if (lacks.key && !node.connected) add("register", "blocked", "Start the node first: its key signs the registration with you.");
  else if (!funded) add("register", "blocked", "Fund the wallet first.");
  else add("register", "todo", lacks.provider ? "Not registered yet, so no buyer's request reaches this node." : lacks.key ? "This provider is registered, but not with this node's key." : lacks.stake ? "The stake is below the 10 USDC minimum." : `No price for ${lacks.prices.map((m) => m.id).join(", ")}, so it gets no requests.`);

  // Canaries compare answers with a catalogue build, so a community model gets none.
  const checked = accepted.filter((m) => !m.community);
  const reports = checked.map((m) => latestReport(admission, m, node?.signer ?? null));
  const failed = reports.filter((r) => r && !r.passed);
  if (failed.length) add("admission", "todo", `${failed.map((r) => r!.model).join(", ")} did not pass. Fix what is listed; the checks run again on their own, within an hour at first.`);
  else if (accepted.length && !checked.length) add("admission", "done", "Nothing to pass: a model published under your own name gets no canaries.");
  else if (checked.length && (chain?.status === "active" || reports.every((r) => r?.passed))) add("admission", "done", chain?.status === "active" ? "Admitted, with full traffic." : chain?.status === "probation" ? "Admission passed. On probation now." : "Every model passed its canaries.");
  else if (!node?.connected) add("admission", "blocked", "The canaries run while the node is online.");
  else add("admission", "waiting", "Canaries run on their own while the node is online.");
  return out;
}

/** Fully routable: the node is online, all it serves is routed, and no admission check has failed. */
export function isRoutable(steps: Step[], node: OnboardingNode | null): boolean {
  const served = node?.connected ? node.models.filter((m) => m.accepted) : [];
  return served.length > 0 && served.every((m) => m.routable) && steps.every((s) => s.state === "done" || (s.id === "admission" && s.state === "waiting"));
}

export function latestReport(reports: ApiAdmission[], m: { id: string; manifest_root: string }, signer: string | null): ApiAdmission | null {
  return reports.filter((r) => r.model === m.id && r.manifestRoot === m.manifest_root && (!r.signer || r.signer === signer)).sort((a, b) => b.at - a.at)[0] ?? null;
}

/** A price as typed, in USDC per 1M tokens, as micro-USDC. Null when it is not a positive amount with 6 decimals. */
export { toMicro as priceMicro } from "./deposit";

/** The register command with what the form holds, for a terminal. The name is reduced to characters every shell leaves alone. */
export function registerCommand(o: { name: string; stake: string; coin: string; priceIn: string; priceOut: string; priceCached: string }): string {
  const num = (v: string, d: string) => (/^\d+(\.\d{1,6})?$/.test(v.trim()) ? v.trim() : d);
  const name = o.name.replace(/[^A-Za-z0-9 ._-]/g, "").trim() || "my-node";
  return `cusp-node register --name "${name}" --stake ${num(o.stake, "10")}${o.coin === "circle" ? " --stake-mint circle" : ""} --price-in ${num(o.priceIn, "0.05")} --price-out ${num(o.priceOut, "0.20")} --price-cached ${num(o.priceCached, "0.05")}`;
}

/** Plain words for what stopped a step: the gateway, the node, the wallet or the program. */
export function onboardingMessage(e: unknown): string {
  const x = (e ?? {}) as { code?: string; status?: number; message?: string; name?: string; logs?: string[] };
  switch (x.code) {
    case "node_offline":
      return "Your node is not connected. Start it, then try again.";
    case "node_too_old":
      return "This node's version cannot sign from here. Update it, or use the terminal steps below.";
    case "node_busy":
    case "node_timeout":
      return "The node did not answer in time. Try again in a moment.";
    case "node_refused":
      return x.message ? `${x.message.charAt(0).toUpperCase()}${x.message.slice(1)}. Nothing was sent.` : "The node refused to sign. Nothing was sent.";
    case "not_your_provider":
      return "Connect the wallet this node is linked to, then try again.";
    case "fund_not_needed":
      return "This wallet already holds enough to register.";
    case "fund_limit":
      return "Funds were already sent to this wallet or network in the last 24 hours, or today's total is used up. Use the links to get them yourself.";
    case "fund_empty":
    case "fund_off":
      return "CUSP cannot send funds right now. Use the links to get them yourself.";
    case "chain_unavailable":
      return "The network is busy right now. Try again in a moment.";
  }
  if (x.status === 401) return "Your session ended. Sign in again, then try again.";
  const text = `${x.message ?? ""} ${(x.logs ?? []).join(" ")}`;
  const program = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  if (/already in use/i.test(text)) return "Already registered: this is on chain from before. The page is catching up.";
  switch (program ? parseInt(program[1]!, 16) : 0) {
    case 1:
      return "Not enough USDC: the wallet does not hold the stake in this coin. Nothing was sent.";
    case 6020:
      return "Registration is paused right now. Try again later.";
    case 6021:
      return "The stake is below the minimum. Nothing was sent.";
    case 6025:
      return "This provider already has the most node keys allowed. Remove one first.";
    case 6026:
      return "This provider is suspended or leaving, so it cannot change its registration.";
    case 6028:
      return "The program did not accept these prices. The cached price cannot be above the input price.";
  }
  if (x.name === "WalletSignTransactionError" || /reject|denied|cancel/i.test(text)) return "You declined in the wallet, so nothing was sent.";
  if (/insufficient lamports|insufficient funds for (?:fee|rent)|debit an account but found no record/i.test(text)) return "Not enough SOL: the wallet cannot pay the network fee. Nothing was sent.";
  if (/blockhash not found|block height exceeded|expired/i.test(text)) return "The transaction expired before it was signed. Nothing was sent; try again.";
  if (/failed to fetch|network ?error|timed? ?out/i.test(text)) return "Could not reach the network. Check your connection and try again.";
  const detail = (x.message ?? "").replace(/https?:\S+/g, "").trim().slice(0, 160);
  return detail ? `That did not go through: ${detail}` : "That did not go through. Try again.";
}
