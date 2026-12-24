import assert from "node:assert/strict";
import { test } from "node:test";

import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import type { Leg2Event, Leg2Operator } from "../../src/payments/leg2";
import { OpsCore } from "../../src/payments/ops-core";
import { MemoryStorage } from "../../src/payments/storage";

const P = "Prov1111111111111111111111111111111111111111";

function setup() {
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey: { seed: new Uint8Array(32).fill(5) }, maxDepositMicro: 3_000_000n, lowWaterMicro: 500_000n } }) });
  const ticks: string[] = [];
  let next: (p: string) => Promise<Leg2Event[]> = async () => [];
  const operator = { tick: async (p: string) => (ticks.push(p), next(p)) } as unknown as Leg2Operator;
  const ops = new OpsCore(new MemoryStorage(), { leg2: { operator, ledger: engine }, leg1: null });
  return { engine, ops, ticks, setNext: (f: typeof next) => (next = f) };
}

test("a provider stays on the work list while it is owed or has a live channel, then leaves", async () => {
  const { engine, ops, ticks, setNext } = setup();
  await engine.creditProvider(P, 200_000n, "r1");
  await ops.wantProvider(P);
  await ops.wantProvider(P);
  assert.deepEqual(await ops.providers(), [P], "one entry per provider");
  // The operator fails to open (RPC down): the provider stays.
  setNext(async () => [{ kind: "error", provider: P, channel: null, detail: { message: "rpc down" } }]);
  let r = await ops.pass();
  assert.deepEqual(r.providers, [P]);
  // It opens: the channel is live, so the close-watch keeps looking.
  setNext(async (p) => {
    await engine.attachProviderChannel(p, { address: "Chan111111111111111111111111111111111111111", depositMicro: "1200000", settledMicro: "0", status: "open" });
    return [{ kind: "opened", provider: p, channel: "Chan111111111111111111111111111111111111111", detail: {} }];
  });
  r = await ops.pass();
  assert.deepEqual(r.providers, [P], "live channel: still watched");
  // The provider closes and nothing more is owed: off the list.
  setNext(async (p) => {
    await engine.markProviderChannel(p, "closed", 200_000n);
    return [{ kind: "provider_closed", provider: p, channel: null, detail: {} }];
  });
  r = await ops.pass();
  assert.deepEqual(r.providers, []);
  assert.equal(ticks.length, 3);
  assert.deepEqual((await ops.last())?.providers, []);
});

test("without chain parts a pass is a dry run that keeps the work list", async () => {
  const ops = new OpsCore(new MemoryStorage(), { leg2: null, leg1: null });
  await ops.wantProvider(P);
  const r = await ops.pass();
  assert.equal(r.dryRun, true);
  assert.deepEqual(r.providers, [P]);
});
