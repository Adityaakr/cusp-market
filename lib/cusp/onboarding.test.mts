import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiAdmission, ApiOnboarding, OnboardingNode } from "./api-types.ts";
import { isRoutable, nextSteps, onboardingMessage, pickNode, registerCommand, communityOnly, standing, unpricedModels, type Balances } from "./onboarding.ts";

const model = { id: "qwen/qwen3-8b", manifest_root: "aa", accepted: true, quantization: "int4", context_length: 1, max_output: 1, supports: { tools: true, json: true, reasoning: false }, routable: false, reason: null, phase: "ready" };
const node = (o: Partial<OnboardingNode> = {}): OnboardingNode => ({ signer: "N1", connected: true, last_seen: 5, version: "0.1.4", cosign: true, registered: false, models: [model], ...o });
const routed = node({ registered: true, models: [{ ...model, routable: true }] });
const offerFor = (root: string) => ({ [model.id]: { priceIn: "1", priceOut: "1", priceCached: "1", version: 1, manifestRoot: root } });
const chain = (o: object = {}) => ({ status: "registered", name: "n", stake_micro: "10000000", stake_mint: "M", signers: ["N1"], offers: offerFor("aa"), ...o });
const rec = (o: Partial<ApiOnboarding> = {}): ApiOnboarding => ({ provider: "P", house: false, chain: null, nodes: [node()], fund: null, ...o });
const rich: Balances = { lamports: 50_000_000n, micro: { M: 25_000_000n } };
const poor: Balances = { lamports: 0n, micro: { M: 0n } };
const report = (passed: boolean, at = 1, signer: string | null = null) => ({ at, provider: "P", signer, model: model.id, manifestRoot: "aa", passed, checks: [] }) as unknown as ApiAdmission;
const states = (o: ApiOnboarding, b: Balances | null, a: ApiAdmission[] = [], linked = true) => nextSteps(o, pickNode(o, null), linked, b, a).map((s) => s.state).join(" ");
const routable = (o: ApiOnboarding, b = rich, a: ApiAdmission[] = []) => isRoutable(nextSteps(o, pickNode(o, null), true, b, a), pickNode(o, null));

test("a watch-only node that just connected: fund, then register", () => {
  assert.equal(states(rec(), poor), "done done todo blocked waiting");
  assert.equal(states(rec(), rich), "done done done todo waiting");
  assert.equal(states(rec(), null), "done done waiting todo waiting");
  assert.equal(states(rec(), { lamports: 50_000_000n, micro: { M: 9_999_999n } }), "done done todo blocked waiting");
});

test("a node still announcing the wallet it made for itself: link yours", () => {
  assert.equal(states(rec(), poor, [], false), "done todo todo blocked waiting");
  assert.equal(states(rec({ chain: chain() }), rich, [], false), "done done done done waiting", "a registered provider is linked, whoever looks");
});

test("each thing that can be missing afterwards reopens the list", () => {
  const cases: [string, ApiOnboarding, Balances, ApiAdmission[], string][] = [
    ["no price", rec({ chain: chain({ offers: {} }) }), rich, [], "done done done todo waiting"],
    ["a price for another build", rec({ chain: chain({ offers: offerFor("bb") }) }), rich, [], "done done done todo waiting"],
    ["another node's key", rec({ chain: chain({ signers: ["N0"] }) }), rich, [], "done done done todo waiting"],
    ["stake withdrawn", rec({ chain: chain({ stake_micro: "4000000" }) }), { lamports: 50_000_000n, micro: { M: 5_000_000n } }, [], "done done todo blocked waiting"],
    ["no SOL for fees", rec({ chain: chain(), nodes: [routed] }), poor, [], "done done todo done waiting"],
    ["failed admission", rec({ chain: chain(), nodes: [routed] }), rich, [report(false)], "done done done done todo"],
    ["offline", rec({ chain: chain(), nodes: [{ ...routed, connected: false }] }), rich, [report(true)], "todo done done done done"],
    ["suspended", rec({ chain: chain({ status: "suspended" }) }), rich, [report(true)], "done done done blocked done"],
    ["no node", rec({ nodes: [] }), rich, [], "todo done done blocked blocked"],
    ["nothing the catalogue knows", rec({ nodes: [node({ models: [{ ...model, accepted: false, reason: "model not in the catalogue" }] })] }), rich, [], "blocked done done todo waiting"],
  ];
  for (const [name, o, b, a, want] of cases) {
    assert.equal(states(o, b, a), want, name);
    assert.equal(routable(o, b, a), false, name);
  }
});

test("hidden once fully routable, on probation or active, judged by the newest report for this node", () => {
  const o = rec({ chain: chain(), nodes: [routed] });
  assert.ok(routable(o));
  assert.ok(routable(o, rich, [report(false, 1), report(true, 2)]));
  assert.ok(!routable(o, rich, [report(true, 1), report(false, 2)]));
  assert.ok(routable(o, rich, [report(false, 2, "N9")]), "another node's report");
  assert.ok(routable(rec({ chain: chain({ status: "active" }), nodes: [routed] })));
});

test("awaiting admission and admission passed are told apart by the status on chain", () => {
  assert.equal(standing("registered")!.label, "awaiting admission");
  assert.equal(standing("probation")!.label, "admission passed");
  assert.equal(standing("active")!.label, "active");
  assert.equal(standing(null), null, "a house provider has none");
  assert.equal(standing("registered", true)!.label, "registered", "nothing to await for models of its own");
  assert.equal(standing("active", true)!.label, "active");
  const o = rec({ chain: chain({ status: "probation" }), nodes: [routed] });
  assert.match(nextSteps(o, pickNode(o, null), true, rich, [report(true)]).at(-1)!.detail, /^Admission passed/);
});

test("a stranger's node claiming this wallet does not reopen the list; the node's own link picks it", () => {
  const o = rec({ chain: chain(), nodes: [node({ signer: "X", last_seen: 99 }), routed] });
  assert.equal(pickNode(o, null)!.signer, "N1");
  assert.ok(routable(o));
  assert.equal(pickNode(o, "X")!.signer, "X");
  assert.equal(pickNode(o, "unknown")!.signer, "N1");
  assert.equal(unpricedModels(o, routed).length, 0);
});

test("the terminal command carries the form and nothing a shell would run", () => {
  assert.equal(registerCommand({ name: 'a"; touch x $(y)`z`', stake: "12", coin: "circle", priceIn: "0.04", priceOut: "0.1", priceCached: "0.02" }), 'cusp-node register --name "a touch x yz" --stake 12 --stake-mint circle --price-in 0.04 --price-out 0.1 --price-cached 0.02');
  assert.match(registerCommand({ name: "", stake: "1;ls", coin: "cusp", priceIn: "", priceOut: "x", priceCached: "" }), /^cusp-node register --name "my-node" --stake 10 --price-in 0.05 --price-out 0.20/);
});

test("failures are named", () => {
  assert.match(onboardingMessage({ code: "node_refused", message: "the node refused to sign: x" }), /^The node refused to sign: x\. Nothing was sent\.$/);
  assert.match(onboardingMessage({ message: "failed: custom program error: 0x1785" }), /below the minimum/);
  assert.match(onboardingMessage({ message: "failed: custom program error: 0x1" }), /^Not enough USDC/);
  assert.match(onboardingMessage({ message: "Attempt to debit an account but found no record of a prior credit." }), /^Not enough SOL/);
  assert.match(onboardingMessage({ message: "User rejected the request." }), /^You declined/);
  assert.match(onboardingMessage({ message: "Allocate: account Address { … } already in use", logs: ["custom program error: 0x0"] }), /^Already registered/);
  assert.match(onboardingMessage({ code: "fund_limit" }), /24 hours/);
});

test("a provider of only its own models is told apart by what is connected now", () => {
  const e = (community: boolean, connected: boolean) => ({ community, connected });
  assert.equal(communityOnly([e(true, true), e(false, false)]), true, "the catalogue model it served before is offline");
  assert.equal(communityOnly([e(true, true), e(false, true)]), false);
  assert.equal(communityOnly([]), false);
});

test("a model published under the provider's own name: no canaries to pass, and SOL for its entry on chain", () => {
  const own = { ...model, id: "ada/tiny-27b", manifest_root: "cc", community: true };
  const fresh = rec({ nodes: [node({ models: [own] })] });
  assert.equal(states(fresh, rich), "done done done todo done");
  assert.equal(states(fresh, { ...rich, lamports: 20_000_000n }), "done done todo blocked done", "registering needs rent for one more account");
  const live = rec({ chain: chain({ offers: { [own.id]: { ...offerFor("cc")[model.id]! } } }), nodes: [node({ registered: true, models: [{ ...own, routable: true }] })] });
  assert.equal(states(live, { ...rich, lamports: 2_000_000n }), "done done done done done");
  assert.ok(routable(live));
  // Beside a catalogue model, only that one is checked.
  const both = rec({ chain: chain(), nodes: [node({ registered: true, models: [{ ...model, routable: true }, { ...own, routable: true }] })] });
  assert.equal(states(both, rich, [report(false)]).split(" ").at(-1), "todo");
  assert.match(nextSteps(rec({ nodes: [node({ models: [] })] }), node({ models: [] }), true, rich, [])[0]!.detail, /Publish any model/);
});
