import assert from "node:assert/strict";
import { test } from "node:test";
import { idFromPathname } from "./route-id.ts";

test("the id is the last path segment, decoded", () => {
  assert.equal(idFromPathname("/app/blocks/blk_3f9a"), "blk_3f9a");
  assert.equal(idFromPathname("/app/providers/7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU/"), "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
  assert.equal(idFromPathname("/app/blocks/a%20b"), "a b");
});

test("no id or a malformed id gives null", () => {
  assert.equal(idFromPathname(null), null);
  assert.equal(idFromPathname(""), null);
  assert.equal(idFromPathname("/app/blocks/%E0%A4%A"), null);
});
