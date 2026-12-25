import assert from "node:assert/strict";
import { test } from "node:test";
import { feedbackFor, outcomeBytes, outcomeUri, type CuspOutcome, type RegistryEvent } from "@cusp/sdk/agent-registry";

import { mirrorReferrals, type MirrorDeps, type ReferralRecord } from "../src/agent-registry/referrals";

const outcome: CuspOutcome = { kind: "referral", lane: "spot", cuspProvider: "ADA", invited: "BOB", correctRequests: 100, at: 1 };
const rec = (o: Partial<ReferralRecord> = {}): ReferralRecord => ({ invitee: "BOB", referrer: "ADA", asset: "ASSET", outcome: new TextDecoder().decode(outcomeBytes(outcome)), signature: null, ...o });
function deps(o: { owner?: string | null; events?: RegistryEvent[] } = {}) {
  const wrote: string[] = [];
  const told: unknown[] = [];
  const d: MirrorDeps = {
    attestor: "CUSP",
    ownerOf: async () => (o.owner === undefined ? "ADA" : o.owner),
    events: async () => o.events ?? [],
    uri: (x) => outcomeUri(x),
    write: async (asset) => (wrote.push(asset), "SIG"),
    report: async (b) => void told.push(b),
  };
  return { d, wrote, told };
}

test("a referral record is a count of one with no score", () => {
  const p = feedbackFor(outcome, "https://api.cusp.fi/v1");
  assert.deepEqual([p.tag1, p.value, p.valueDecimals, p.score], ["cusp.referral", 1n, 0, undefined]);
  assert.throws(() => feedbackFor({ ...outcome, invited: "ADA" }, "https://api.cusp.fi/v1"), /cannot refer itself/);
});

test("each counted referral is written once and reported", async () => {
  const a = deps();
  assert.equal((await mirrorReferrals([rec()], a.d))[0]!.state, "written");
  assert.deepEqual(a.told, [{ invitee: "BOB", asset: "ASSET", signature: "SIG" }]);
  const b = deps();
  assert.deepEqual(await mirrorReferrals([rec({ signature: "SIG" })], b.d), []);
  const c = deps({ events: [{ kind: "feedback", client: "CUSP", feedbackUri: outcomeUri(outcome) } as RegistryEvent] });
  assert.match((await mirrorReferrals([rec()], c.d))[0]!.why!, /already on chain/);
  assert.equal(b.wrote.length + c.wrote.length, 0);
});

test("nothing is written on an entry the referrer does not own, or for a record that says something else", async () => {
  for (const [r, o] of [[rec({ asset: null }), {}], [rec(), { owner: "EVE" }], [rec(), { owner: null }], [rec({ invitee: "EVE" }), {}], [rec({ outcome: `${rec().outcome} ` }), {}]] as const) {
    const x = deps(o);
    assert.equal((await mirrorReferrals([r], x.d))[0]!.state, "skipped");
    assert.equal(x.wrote.length, 0);
  }
});
