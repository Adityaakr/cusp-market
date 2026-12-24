/**
 * A Hugging Face repo fixture holding a model's weights and a cusp.json naming the developer's payout key, served by a
 * fake hub: the claim check runs unchanged against it.
 */
import { createHash } from "node:crypto";

import { gitBlobId, HubClient } from "@cusp/gateway/src/registry/hub";

const sha = (b: string) => createHash("sha256").update(b).digest("hex");

export function claimFixture(o: { repo: string; payout: string; royaltyBps?: number; commit?: string }) {
  const commit = o.commit ?? "ab".repeat(20);
  const weights = [{ path: "model.safetensors", sha256: sha(`${o.repo} weights`), size: 1 }];
  const claimJson = JSON.stringify({ schema: "cusp.claim/1", payout: o.payout, royalty_bps: o.royaltyBps ?? 0 });
  const hub = new HubClient(((url: string) => {
    const u = new URL(url).pathname;
    if (u === `/api/models/${o.repo}/revision/main`) return Promise.resolve(Response.json({ id: o.repo, sha: commit }));
    if (u === `/api/models/${o.repo}/tree/${commit}`) return Promise.resolve(Response.json([{ type: "file", path: "cusp.json", oid: gitBlobId(new TextEncoder().encode(claimJson)), size: claimJson.length }, { type: "file", path: weights[0]!.path, oid: "00", size: 1, lfs: { oid: weights[0]!.sha256, size: 1 } }]));
    if (u === `/${o.repo}/resolve/${commit}/cusp.json`) return Promise.resolve(new Response(claimJson));
    return Promise.resolve(new Response("", { status: 404 }));
  }) as never, "https://hub.invalid");
  return { hub, commit, weights, claimJson };
}
