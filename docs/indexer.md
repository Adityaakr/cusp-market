# CUSP indexer (M8 prototype)

The app and the gateway list program accounts (models, providers, blocks, channels, listings) on almost every request. On localnet they use `getProgramAccounts`; on mainnet that call is slow, rate-limited and often disabled by RPC providers, and it does not scale to 100k users. The M8 indexer replaces it with a Postgres copy of every CUSP account, kept current from a Yellowstone gRPC stream and served over a small HTTP API.

The ARC M8 gate has three conditions: **zero `getProgramAccounts` from the app**, **an induced stream gap replayed**, and **drift 0** against RPC. `scripts/indexer-e2e.sh` checks all three on localnet.

```
solana-test-validator ── Yellowstone gRPC plugin (v14.2.4, built for Agave 4.1.2)
        │ accounts (owner = CUSP), CUSP transactions, slot status, commitment confirmed, from_slot
        ▼
cusp-indexer ingest ── Carbon 3.0 pipeline ── Postgres (cusp_accounts, cusp_cursor, cusp_stream_log)
                                                   ▲
cusp-indexer serve ── GET /v1/accounts … ──────────┘── SDK indexerAccounts() ── gateway, app
```

## Pieces

| Path | What it is |
|---|---|
| `indexer/decoder/` | `carbon-cusp-decoder`, generated from `sdk/src/idl/cusp.json` by carbon-cli 3.0.0 (see "Regenerating the decoder") |
| `indexer/cusp-indexer/src/stream.rs` | A resumable Yellowstone datasource for Carbon (see "Why a custom datasource") |
| `indexer/cusp-indexer/src/sink.rs` | Carbon processors: account writes, account closes, and the cursor on each confirmed slot |
| `indexer/cusp-indexer/src/store.rs` | Schema and the ordering rules (below) |
| `indexer/cusp-indexer/src/bootstrap.rs` | The snapshot: one `getProgramAccounts` from the **indexer** on first start, or when the stream cannot replay from the cursor |
| `indexer/cusp-indexer/src/api.rs` | The read API |
| `sdk/src/indexer.ts` | `indexerAccounts(url, { connection })`, an `AccountSource` for `CuspClient`, and `forbidGetProgramAccounts(connection)` |
| `gateway/src/indexer/check.ts` | `reconcile` (drift against RPC) and `parity` (every list call through RPC and through the indexer, compared) |
| `scripts/indexer-e2e.sh` | The localnet gate |

Run it: `cusp-indexer run --db postgres://… --grpc http://127.0.0.1:10000 --rpc http://127.0.0.1:8899` runs ingest and the API in one process. `ingest` and `serve` run them separately; the e2e script uses that so it can kill ingest alone. The flags also read `DATABASE_URL`, `CUSP_GRPC`, `CUSP_RPC`, `CUSP_INDEXER_LISTEN` (default `127.0.0.1:8787`), `CUSP_PROGRAM_ID` and `CUSP_REPLAY_MARGIN` (default 32 slots).

## Read API

| Route | Returns |
|---|---|
| `GET /v1/health` | `{ program, slot, live, deleted }`; `slot` is the cursor |
| `GET /v1/accounts?kind=Block&memcmp=8:<base58>&min_slot=N[&include_deleted=1]` | `{ slot, accounts: [{ pubkey, lamports, slot, kind, data, deleted }] }`, ordered by pubkey; `data` is base64 of the raw account, so clients decode it with the same Anchor coder they use for RPC |
| `GET /v1/accounts/<pubkey>?min_slot=N` | `{ slot, account | null }` |

`memcmp` takes the same offset and base58 bytes as an RPC `memcmp` filter and may repeat. **Freshness:** with `min_slot`, the API waits up to 2 s for the cursor to reach it, then answers 503. The SDK client asks RPC for the confirmed slot first (one `getSlot`), passes it as `min_slot` and retries a 503 for up to 15 s. A read issued after a confirmed write therefore sees that write.

## Cursor and ordering rules

- **The cursor is the last confirmed slot whose updates are all applied.** At confirmed commitment, the plugin sends a slot's account and transaction messages first, then that slot's Confirmed status, both live and on replay. Carbon's pipeline handles updates one at a time in arrival order. The cursor moves on the Confirmed status, so everything at or below it is in Postgres. It only moves forward (`GREATEST`).
- **Writes:** an update at slot `s` applies if the stored row is older (`stored.slot < s`), or if it is at the same slot and not deleted. Within a slot the plugin sends only the account's last write (the highest `write_version`). Replaying old slots therefore never rolls a row back.
- **Closes:** Anchor's `close` hands the account to the System program, so an owner-filtered account stream never sees it close. The indexer subscribes to successful CUSP transactions as well. Any account they leave with zero lamports (static keys and both loaded-address lists) is marked deleted at that slot, if the stored row is not newer. Closed rows stay as tombstones (`deleted = true`), which is what lets `reconcile` tell "closed" from "never seen".
- **Errors stop the process.** Carbon only logs processor errors and moves on, which would advance the cursor past a lost write. The sinks therefore exit (code 70) on any database error, and the restart resumes from the durable cursor.

## Gaps and restarts

On start, ingest reads the cursor and subscribes with `from_slot = cursor - margin` (32 slots of overlap; the ordering rules make the overlap harmless). The plugin replays those slots from its `replay_stored_slots` buffer (1,500 in the e2e config), then continues live. If the cursor has fallen out of the buffer (`OutOfRange`), or there is no cursor yet, ingest takes a snapshot: one `getProgramAccounts` with `withContext`, upsert everything at the snapshot slot, mark rows absent from it as deleted, set the cursor, and subscribe from there. Each subscribe and snapshot is a row in `cusp_stream_log`. **Mainnet sizing:** the buffer must cover the longest outage you want to survive without a snapshot. At about 2.5 slots/s, 1,500 slots is 10 minutes.

### Why a custom datasource

Carbon 3.0's stock `yellowstone-grpc` datasource always subscribes with `from_slot: None` and drops `write_version`, so it cannot resume after a gap. `stream.rs` is a small datasource with the resume logic above. It turns account messages into Carbon `AccountUpdate`s, CUSP transactions into `AccountDeletion`s, and Confirmed slots into `SlotStatus`. It reconnects with backoff from 200 ms to 5 s.

## Gateway and app

`CuspClient` accepts `accounts: AccountSource`. With it, the five list calls (`listModels`, `listProviders`, `listBlocks`, `listChannels`, `listListings`) read through the source and decode with the program's own coder. Without it they call `getProgramAccounts` as before. The gateway takes `--indexer URL` (`CUSP_INDEXER`) and `--forbid-gpa` (`CUSP_FORBID_GPA=1`). The latter makes `getProgramAccounts` throw on the gateway's connection, so any leftover call fails loudly instead of silently hitting RPC. `/health` reports the read source and the indexer call count. The app can pass the same `indexerAccounts(...)` source to its client.

## Results (localnet, 2026-12-12)

`scripts/indexer-e2e.sh` starts a private Postgres, a validator with the plugin, and the indexer. It then runs the full 25-check market cycle with the gateway reading through the indexer and `getProgramAccounts` forbidden on its connection. Partway through, the script SIGKILLs ingest for 12-14 s and restarts it. 15 s after the restart (while blocks, channels and bid books are live) and again at the end, it checks drift and parity.

| Run | Gap (cursor at kill → chain slot at restart, resumed from) | Gateway `getProgramAccounts` | Drift mid-cycle | Drift at end | Parity (all list calls, with filters) | Cycle |
|---|---|---|---|---|---|---|
| idx4 | 108 → 133, from 76 | 0 | 0 (15 accounts, 6 closed tracked) | 0 (5 accounts, 16 closed) | identical | 25/25 |
| idx6 | 98 → 128, from 66 | 0 | 0 (15, 6) | 0 (5, 16) | identical | 25/25 |
| idx8 | 101 → 122, from 69 | 0 | 0 (15, 6) | 0 (5, 16) | identical | 25/25 |
| idx9 | 99 → 121, from 67 | 0 | 0 (15, 6) | 0 (5, 16) | identical | 25/25 |

idx2, the first passing run, came before the mid-cycle check existed and showed drift 0 at the end. The Rust unit tests cover the stream conversion (closes from zero post-balances, loaded addresses included) and the store ordering rules against a real Postgres (`CUSP_TEST_DATABASE_URL=… cargo test`).

**Not every run passed. Two failures are not explained yet:**

- **idx3:** while ingest was down, the gateway answered one redeem with 402 `cusp_no_claims`, skipping the buyer's only channel. A request issued during the gap waits on `min_slot`, so it should have blocked until ingest caught up. The drift check 15 s after the restart was 0, and the same scenario passed in four later runs. That run had no debug logs, and the skip reason was not printed. Both are now recorded: the cycle prints the gateway's error body, and the e2e runs ingest and serve with `RUST_LOG=cusp_indexer=debug`, which logs every applied write, cursor advance and API read with its `min_slot` and cursor. Treat this as an open correctness question until a run with those logs either reproduces it or rules it out.
- **idx5:** the cycle process exited during the reveal phase without printing an error, while the indexer was healthy (drift 0, parity identical at the mid-cycle check). The script now reports the cycle's exit code and the signal, if any.
- idx7 failed because the laptop went to sleep for about 9.5 minutes mid-cycle (`pmset` log), and the compressed 60 s delivery window closed. That is environmental.

## Not done here

- Regenerating the decoder for program v1.1. `indexer/decoder/` was generated from the IDL before v1.1, which changed
  account layouts (channels gained a rent payer, a signer policy and pending settlement fields) and added
  instructions and events. It still builds, but it must be regenerated from the current `sdk/src/idl/cusp.json`
  (see "Regenerating the decoder") before the indexer is run against a v1.1 deployment.
- Running against mainnet. Reading public mainnet data would be allowed, but the program is not deployed there, and a Yellowstone endpoint is a paid service (Triton, Helius and others). Point `--grpc` and `--x-token` at one when it is.
- Running more than one ingest. One writer per database is assumed; a hot standby needs a lease.
- Indexing instructions and events (fills, settlements) for history pages. The decoder already has the instruction and event types.
- Load-testing the API toward 100k users. Reads are single indexed queries on one table; the next step is a read replica and HTTP caching keyed on `slot`.

## Regenerating the decoder

carbon-cli 3.0.0 is not on npm (the latest there is 2.0.0). Build it from the `v3.0.0` tag of `sevenlabs-hq/carbon`: in `packages/{versions,renderer,cli}`, run `tsup --no-dts` and copy `renderer/templates` next to its `dist`. Then run:

```
node <carbon>/packages/cli/dist/cli.js parse --idl sdk/src/idl/cusp.json --out-dir indexer/decoder \
  --name cusp --with-postgres false --with-graphql false --with-serde true --standalone false
cargo fmt --manifest-path indexer/Cargo.toml
```

Regenerate whenever the IDL changes. A changed account layout also means re-snapshotting: delete the cursor row and restart ingest.
