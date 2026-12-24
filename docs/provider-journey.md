# Provider journey: run a node and earn

The checklist for the path an outside operator takes from a bare machine to USDC in their wallet. Each step names
what must be true, what is on `main` today, what is missing, and the lane that owns the gap. The end-to-end test
in step 9 walks the whole path; a step is only "done" when that test covers it.

Status words: **done** (on main and covered by a test), **partial** (on main, gaps listed), **building** (a lane
has it in progress), **not started**.

Devnet facts the steps rely on:

| What | Value |
| --- | --- |
| Gateway | `https://cusp-api.08quant.workers.dev` |
| Program v2 | `84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE` (deployed; `init_config` pending) |
| Settlement and stake mint | `2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum`: a CUSP test USDC (classic SPL Token, 6 decimals), minted by the CUSP owner key for devnet only |
| Payment channels | the Solana Foundation payment-channels program (pinned binary, see `docs/spot-payment-channels.md`) |

## 1. One-command install

Target: `curl -fsSL …/install.sh | sh` on Linux with an NVIDIA GPU and on macOS (Apple silicon); signed release
binaries with checksums verified; detects GPU and RAM; picks an engine (vLLM, SGLang, llama.cpp, Ollama, MLX); downloads
the model and checks its hash; installs a systemd or launchd service; follows an auto-update channel.

- On main: `node/install/install.sh` (no sudo, installs into `~/.cusp`, verifies `SHA256SUMS`), `node/install/src`
  (`quickstart`, `service`, `doctor`, `engines`, hardware detection, Ollama install), `node/install/build-binaries.sh`,
  `docs/node/install.md`, `docs/node/docker.md`.
- Gaps: release binaries are not yet published or signed (a signature over `SHA256SUMS`, with the public key pinned in
  `install.sh`); model download with a manifest hash check for engines other than Ollama; an auto-update channel
  (`stable` / `beta`, checked by the service, with rollback on a failed health check); a concurrency ramp test at install
  that sets advertised capacity (inference-efficiency spec C).
- Owner: N2 (`cusp-node-dist`). Status: **partial**.

## 2. `cusp-node login`: wallet, receipt key, on-chain registration

Target: link a Solana wallet, create the receipt key, register the provider on chain with stake, add the receipt key and
post offers (program v2), all from the CLI.

- On main: `cusp-node init` generates node keys and maps the engine's models to catalogue models; program v2 with
  providers, stake, receipt keys and versioned offers (`protocol/programs/cusp`, 626b967 and after).
- Gaps: the generated TypeScript client in `sdk/src/program/` (lane P, P3); `init_config` on devnet with the test mint;
  `cusp-node login` / `register` / `offer` on that client; the gateway reading registered providers, receipt keys and
  offers from chain instead of `HOUSE_PROVIDERS` (lead, chain sync).
- Owners: P (client, config), N1 (`cusp-node`, CLI), lead (chain sync). Status: **building**.

## 3. Outbound-only connection

Target: the node dials out over WebSocket (no open ports), sends heartbeats and capacity, and drains gracefully.

- On main: `GET /v1/node/connect` (subprotocol `cusp-node.v1`) on a Durable Object per signer; hello/welcome, ping/pong
  heartbeats, `status` frames with capacity, reconnect with backoff (`node/src/link.ts`); the gateway marks endpoints
  stale after 15 minutes without a heartbeat.
- Gaps: a `drain` frame (stop taking new requests, finish in-flight ones, then close) sent by the node on SIGTERM and
  by the gateway before maintenance; never routing to a node that reports its model still loading.
- Owners: N1 and lead. Status: **partial**.

## 4. Admission and canaries, automatically

Target: a new endpoint passes a published rule set before it gets organic traffic, canaries keep checking it, and the
operator sees each check with a pass or fail reason.

- On main: the admission suite and canary runner (`verifier/src/admission`, `verifier/src/canary`), probation rules
  (`verifier/src/score/probation.ts`); the gateway already refuses unregistered providers and does not bill a response
  whose receipt fails its checks (withheld on leg 2).
- Gaps: the verifier running admission automatically when a registered endpoint first connects; the gateway moving an
  endpoint from probation to active on the result; checks and reasons served at `GET /v1/providers/:provider/checks`
  and shown by `cusp-node status` and in the app.
- Owners: V (`cusp-verifier`), lead (gateway state and route). Status: **partial**.

## 5. Serve, get paid, withdraw

Target: every response carries a signed receipt; the provider earns vouchers on a payment channel funded by CUSP and
settles them to its own wallet; `cusp-node withdraw` moves the earnings out.

- On main: receipt v1 signed by the node and countersigned by the gateway; leg 2: the gateway credits the provider's
  share of each checked response and withholds faulty ones, pushes a `voucher` frame, and serves the latest voucher at
  `GET /v1/node/vouchers` (signed with `x-cusp-auth` by a receipt key); `Leg2Operator` opens and tops up a channel per
  provider; `cusp-node settle` and `cusp-node earnings --chain` (localnet proof on the pinned payment-channels binary).
- Gaps: leg-2 channels opened on devnet from the operator treasury (now funded with test USDC); `cusp-node withdraw`
  (settle, distribute, then transfer from the provider's token account to any address); the operator loop running on a
  schedule in the gateway.
- Owners: M (`cusp-payments`), N1, lead. Status: **partial**.

## 6. Reputation and leaderboard

Target: a daily score per provider and model built from measurements and checks, anchored on chain, with a public
leaderboard.

- On main: score v1 (`verifier/src/score/score.ts`: Wilson lower bounds on reliability and verification, a latency
  factor), Merkle leaves and `post_score` in program v2.
- Gaps: goodput in the score (requests that met the latency target and passed checks, per dollar; inference-efficiency
  spec A); the daily job posting scores to devnet; `GET /v1/providers` sorted by score; the leaderboard screen.
- Owners: V, A1 (`cusp-app-v2`), lead (API). Status: **partial**.

## 7. Provider dashboard and `cusp-node status`

Target: one place for an operator's nodes, activity, earnings, checks and logs.

- On main: `cusp-node status` (connection, models, in-flight, today's requests and earnings) with a local status server;
  the v1 app's provider page.
- Gaps: the v2 app's provider dashboard (nodes, requests, earnings and vouchers, checks with reasons, recent errors);
  `GET /v1/providers/:provider/activity` for it; logs shipped from the node (opt-in) and a Prometheus endpoint
  (inference-efficiency spec D).
- Owners: A1, N1, lead (API). Status: **partial**.

## 8. Docs

Target: a "Run a node" quickstart, hardware tiers, troubleshooting and FAQ.

- On main: `docs/node/README.md`, `install.md`, `docker.md`, `desktop.md`.
- Gaps: hardware tiers with the memory math (weights plus KV cache per concurrent context; inference-efficiency spec
  C), troubleshooting by error code, an operator FAQ (stake, pricing, payouts, withholding), the same pages on the site's
  docs.
- Owners: N2 (node docs), A2 (`cusp-site-v2`, site docs). Status: **partial**.

## 9. End-to-end test

Target: one test that goes install, register, admit, serve paid requests, settle and withdraw, on devnet, with the stub
engine, run in CI.

- On main: `api/test/e2e/local.ts` covers the gateway half against a local Worker: connect, sign in, key, streamed and
  JSON requests with verified receipts, a tampered receipt not billed, leg-2 credits and withholds, signed voucher pulls,
  starter limits. Lane M's localnet tests cover channels and settlement on the pinned binary.
- To build (lead): `api/test/e2e/provider-journey.ts`, one script with a step per item above:
  1. install `cusp-node` from the built binary into a temporary home (checksum verified);
  2. fund a fresh provider wallet from the e2e funder (test USDC and SOL), `login`, `register` with stake, add the
     receipt key, post an offer;
  3. start the node with the stub engine, outbound only;
  4. wait for admission to pass and the endpoint to turn active;
  5. buy N paid requests through the public API with an SDK client and check every receipt;
  6. wait for the leg-2 voucher, `settle` on chain, check the provider's token balance equals the voucher;
  7. `withdraw` to a second address and check the balance moved.
  It runs against a local Worker by default and against the deployed gateway with `--remote`; CI runs it on a schedule
  and on demand with a devnet funder key held as a repository secret.
- Status: **building**; steps 2, 4 and 7 wait on the gaps above.
