import assert from "node:assert/strict";
import { test } from "node:test";
import { reasonText, routeState } from "./route-state.ts";

const ep = { routable: false, connected: true, status: "active", reason: null };

test("only an endpoint that gets traffic reads green", () => {
  assert.deepEqual(routeState({ ...ep, routable: true }), { label: "routable", tone: "green", reason: null });
  for (const status of ["active", "probation", "registered", "suspended"])
    for (const connected of [true, false]) assert.notEqual(routeState({ ...ep, status, connected }).tone, "green", `${status} connected=${connected}`);
  assert.equal(routeState(ep).label, "not routed");
  assert.equal(routeState({ ...ep, connected: false }).label, "offline");
  assert.equal(routeState({ ...ep, status: "suspended" }).tone, "red");
});

test("the reason is a sentence that does not repeat the label", () => {
  assert.equal(
    reasonText("not routed: the verifier found its answers to test prompts fell outside the reference band. Too many came back outside it (see `reference band`). Serve the pinned build."),
    "The verifier found its answers to test prompts fell outside the reference band. Too many came back outside it. Serve the pinned build.",
  );
  assert.equal(reasonText("routing resumes at 00:00 UTC"), "Routing resumes at 00:00 UTC.");
  assert.equal(reasonText(null), null);
});
