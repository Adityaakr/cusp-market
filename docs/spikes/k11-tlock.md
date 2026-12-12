# K11 spike: time-locked bid reveals with drand tlock

K11 asks how sealed bids get revealed. The recommended option, (b), has two parts. `RevealBid` becomes permissionless, and the client time-locks its reveal payload until `commit_end`, so a keeper or the buyer can reveal and nobody, CUSP included, can read a bid before the commit phase closes. The report asked for a 2-3 day spike to confirm that time-lock libraries work in the browser and in the agent SDK, with a keeper holding the plaintext as the fallback if they do not.

**Result: they work in both.** One codebase (`spikes/tlock/`, tlock-js 0.9.0 on drand quicknet) sealed a real bid payload in Node 22 and in headless Chrome 153. In both, it was refused before the unlock round, opened after it, and checked against the on-chain commitment. Tampered and swapped ciphertexts were rejected. Nothing in the spike touches the program or the SDK, and the K11 decision is still open.

## What was built

| File | What it does |
|---|---|
| `spikes/tlock/src/sealed-bid.ts` | A 113-byte reveal payload (`version, block, bidder, price u64, qty u64, salt[32]`), `sealBid` (time-lock to the first quicknet round at or after `commit_end + margin`), `openBid` (decrypt, decode, recompute `bidCommitment` with the SDK's own function, refuse on mismatch) |
| `spikes/tlock/src/measure.ts` | The run: seal 9 s ahead, early decrypt (must fail), wait, open, tamper, swap, then timings (30 encrypts to a round 30 days out, 10 decrypts of a past round) and sizes |
| `spikes/tlock/src/run-node.ts`, `src/browser.ts`, `browser/index.html`, `src/serve.ts` | The same measurement in Node and in a page served on 127.0.0.1 (esbuild bundle) |
| `spikes/tlock/test/sealed-bid.test.ts` | Offline tests: payload round trip and validation, the commitment equals the SDK's `bidCommitment` and changes with every field, and the unlock round is never published before the deadline |

Run it: `cd spikes/tlock && npm ci && npm test && npm run node -- --out node.json`; for the browser, `npm run bundle && npm run serve` and open `http://127.0.0.1:47321/`. The measurement reads public drand data (`api.drand.sh`) and sends nothing anywhere.

## Measurements (2026-12-12, Apple silicon laptop)

| | Node 22.23 | Headless Chrome 153 |
|---|---|---|
| Fetch chain info (once; can be pinned) | 1,250 ms | 247 ms |
| Seal one bid, first call | 107 ms | 177 ms |
| Seal, median of 30 | 17.6 ms | 58 ms |
| Early decrypt | refused at once: "too early … decryptable at round N" | same |
| Open after unlock (beacon fetch + decrypt + commitment check) | 1,264 ms, 2.8 s after the round time | 285 ms, 1.9 s after the round time |
| Decrypt a past round, median of 10 (includes the beacon fetch over HTTP) | 279 ms | 102 ms |
| Tampered ciphertext | rejected ("XorSigma is of invalid length") | rejected |
| A valid ciphertext of another bid, against this commitment | rejected (commitment mismatch) | rejected |
| Payload / ciphertext | 113 bytes / 710 bytes armored age | same |
| Bundle (spike page, minified) | n/a | 749 KB, 232 KB gzipped, of which tlock-js is 20 KB and @noble/curves 156 KB; web3.js (110 KB) comes from the spike, and the app already ships it |

Raw outputs are in `docs/measurements/tlock-node.json` and `docs/measurements/tlock-browser.json`.

## Findings that change the design

1. **Do not use tlock's `roundAt(commit_end)`.** It returns the round *in progress* at that time, and that round is published up to one period (3 s) **before** `commit_end`. A bid locked to it can be opened while the commit phase is still open. The first run showed this (`unlocksAtMinusCommitEnd: -2`). `firstRoundAtOrAfter()` fixes it, and a test covers every offset in a period.
2. **Add a clock margin.** `commit_end` is checked against the Solana `Clock` sysvar, while drand rounds follow wall-clock time. The two can drift by seconds. Lock to `commit_end + margin` (`sealBid(…, marginSecs)`), and make the reveal window much longer than the margin. On the product schedule (days of commit, hours of reveal) a 60 s margin costs nothing.
3. **The commitment check is what makes a permissionless reveal safe.** Decryption only proves that the round passed. `openBid` recomputes `bidCommitment(block, bidder, price, qty, salt)` and refuses a payload that does not match, the same check `RevealBid` makes on chain (`auction.rs`). A keeper that swaps in a different valid ciphertext cannot reveal anything but the true bid.
4. **Encryption needs no network if the chain info is pinned.** Sealing needs only quicknet's public key and genesis time (chain hash `52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971`). Pinning them in the SDK removes the one-time chain-info fetch and the trust in whichever relay served it. Opening needs the round's signature, which any drand relay or a keeper can fetch.

## Trust and liveness

- **Who can open early:** only a threshold of the League of Entropy nodes that run quicknet, acting together. CUSP, the keeper and the gateway cannot. This is the property option (a) cannot offer.
- **If drand stalls:** the ciphertext stays locked. The bidder still holds the plaintext (the SDK keeps `price, qty, salt` locally to make the commitment), so the fallback is the bidder or their agent revealing directly, which works with a permissionless `RevealBid`. Products that cannot rely on the buyer being online can also give a keeper the plaintext; this is the report's fallback, and it costs bid privacy against that keeper only.
- **If nobody reveals:** this is the same as today: an unrevealed bid is refunded, not filled. Auto-reveal only raises the reveal rate.

## Where the ciphertext lives

| Option | Cost | Notes |
|---|---|---|
| On chain, in the `Bid` account | 710 bytes armored; binary age would be smaller (not measured). At the rent-exempt rate of 6,960 lamports per byte, 710 bytes is about 0.0049 SOL, refunded when the bid account closes | Fully permissionless: any keeper can find and reveal every bid from chain data |
| Off chain (gateway or keeper store), with only a hash on chain | none on chain | Reveal depends on that store being up. The hash lets anyone check they hold the right ciphertext |

Both work with the same payload and code. The choice is part of K11 and the M6 program change, not this spike.

## What the spike does not cover

- The program change itself (dropping the `bidder` signer from `RevealBid`): that is M6, after K11 is decided.
- A keeper service. The reveal flow here runs in the test process.
- Mobile browsers and wallets' in-app browsers. Only desktop headless Chrome was run.
- The agent SDK as a package. The spike imports the SDK's `crypto.ts` directly and runs in Node, the runtime the agent SDK targets. It does not add tlock-js to the SDK's dependencies.
