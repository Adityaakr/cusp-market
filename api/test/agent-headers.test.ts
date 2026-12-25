import assert from "node:assert/strict";
import { test } from "node:test";

import { answerHeaders } from "../src/agent-headers";

const origin = "https://api.cusp.fi/";

test("answer headers: the receipt link, and funds left with the unused part of the hold returned", () => {
  assert.deepEqual(answerHeaders({ origin, requestId: "01ABC", holdMicro: "300", costMicro: "20", fundsLeftMicro: "700" }), {
    "cusp-receipt-url": "https://api.cusp.fi/v1/generation?id=01ABC",
    "cusp-funds-left-micro": "980",
    "cusp-budget-left-micro": "980",
  });
});

test("answer headers: a stream counts its whole hold as spent until the cost is known", () => {
  const h = answerHeaders({ origin, requestId: "01ABC", holdMicro: "300", costMicro: null, fundsLeftMicro: "700" });
  assert.equal(h["cusp-funds-left-micro"], "700");
});

test("answer headers: budget left is the least of the funds and each key cap", () => {
  const h = answerHeaders({ origin, requestId: "r", holdMicro: "300", costMicro: "20", fundsLeftMicro: "700", keyHeaders: { "cusp-key-daily-left-micro": "880", "cusp-key-total-left-micro": "150", "cusp-key-total-cap-micro": "5000" } });
  assert.equal(h["cusp-budget-left-micro"], "150");
  const fundsOnly = answerHeaders({ origin, requestId: "r", holdMicro: "300", costMicro: "20", keyHeaders: { "cusp-key-daily-left-micro": "880" } });
  assert.equal(fundsOnly["cusp-budget-left-micro"], "880");
  assert.equal(fundsOnly["cusp-funds-left-micro"], undefined);
});

test("answer headers: no request id and no limits, no headers", () => {
  assert.deepEqual(answerHeaders({ origin, requestId: null, holdMicro: "0", costMicro: null }), {});
});
