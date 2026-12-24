import assert from "node:assert/strict";
import { test } from "node:test";
import { availableMicro, canClaim, chatErrorMessage, faucetMessage, isOutOfCredits } from "./credits.ts";

test("available credits are granted less held, never negative", () => {
  assert.equal(availableMicro({ creditsMicro: "500000", heldMicro: "82" }), 499918n);
  assert.equal(availableMicro({ creditsMicro: "10", heldMicro: "82" }), 0n);
  assert.equal(availableMicro(null), 0n);
  assert.equal(canClaim({ creditsMicro: "0", heldMicro: "0" }), true);
  assert.equal(canClaim({ creditsMicro: "2000000", heldMicro: "0" }), false);
});

test("out-of-credits errors are recognised by code or status", () => {
  assert.equal(isOutOfCredits({ status: 402, code: "insufficient_balance" }), true);
  assert.equal(isOutOfCredits({ status: 402, code: "http_402" }), true);
  assert.equal(isOutOfCredits({ status: 503, code: "no_provider_available" }), false);
});

test("people never see endpoint paths, payment schemes or 'try again tomorrow'", () => {
  const raw = {
    status: 402,
    code: "insufficient_balance",
    message: "this request may cost up to 0.000082 USDC; 0 is available. Add credits: claim daily credits on https://cusp.fi/app/credits (POST /v1/credits/faucet with your wallet session), or pay per request with no key (x402)",
  };
  for (const m of [chatErrorMessage(raw), chatErrorMessage({ status: 500, code: "x", message: "see POST /v1/foo" })]) {
    assert.doesNotMatch(m, /\/v1\/|x402|POST|https?:/);
  }
  const codes = ["faucet_wallet_limit", "faucet_has_credits", "faucet_network_limit", "faucet_daily_budget", "faucet_off", "other"];
  for (const code of codes) {
    const m = faucetMessage({ status: 429, code, retryAt: Date.now() + 5 * 3_600_000 });
    assert.doesNotMatch(m, /tomorrow|\/v1\/|x402/i);
  }
  assert.match(faucetMessage({ code: "faucet_wallet_limit", retryAt: 5 * 3_600_000 }, 0), /in about 5 hours/);
});

test("coin names drop the word test", async () => {
  const { coinName } = await import("./credits.ts");
  assert.equal(coinName("CUSP test USDC"), "CUSP USDC");
  assert.equal(coinName("Circle USDC"), "Circle USDC");
});

test("model descriptions start at the model", async () => {
  const { plainDescription } = await import("./format.ts");
  assert.equal(plainDescription("OpenAI's open-weight 21B mixture-of-experts model."), "Open-weight 21B mixture-of-experts model.");
  assert.equal(plainDescription("Built by OpenAI for agents."), "Built by its developer for agents.");
  assert.equal(plainDescription("Google's Gemma 4."), "Google's Gemma 4.");
  assert.equal(plainDescription(null), undefined);
});
