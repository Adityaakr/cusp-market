import assert from "node:assert/strict";
import { test } from "node:test";

import { DAY_MS, faucetDecision, type FaucetConfig } from "../src/faucet";

const cfg: FaucetConfig = { amountMicro: 500_000n, belowMicro: 100_000n, perIpPerDay: 3, dailyMicro: 1_000_000n };
const now = 10 * DAY_MS;
const base = { availableMicro: 0n, lastClaimAt: null, networkClaims: 0, givenTodayMicro: 0n, now };

test("faucet: an empty wallet claims once a day", () => {
  assert.deepEqual(faucetDecision(base, cfg), { ok: true, amountMicro: 500_000n });
  const again = faucetDecision({ ...base, lastClaimAt: now - 1_000 }, cfg);
  assert.equal(again.ok, false);
  assert.equal(!again.ok && again.code, "faucet_wallet_limit");
  assert.equal(!again.ok && again.retryAt, now - 1_000 + DAY_MS);
  assert.equal(faucetDecision({ ...base, lastClaimAt: now - DAY_MS - 1 }, cfg).ok, true);
});

test("faucet: abuse limits: credits held, claims per network, the daily budget", () => {
  const rich = faucetDecision({ ...base, availableMicro: 100_000n }, cfg);
  assert.equal(!rich.ok && rich.code, "faucet_has_credits");
  assert.equal(faucetDecision({ ...base, availableMicro: 99_999n }, cfg).ok, true);
  const net = faucetDecision({ ...base, networkClaims: 3 }, cfg);
  assert.equal(!net.ok && net.code, "faucet_network_limit");
  const spent = faucetDecision({ ...base, givenTodayMicro: 600_000n }, cfg);
  assert.equal(!spent.ok && spent.code, "faucet_daily_budget");
  const off = faucetDecision(base, { ...cfg, amountMicro: 0n });
  assert.equal(!off.ok && off.code, "faucet_off");
});
