# cusp-verifier

The CUSP verifier runs off the Worker, on a small always-on machine (plus a rented GPU for re-execution later). It
decides each endpoint's verification tier and score, and posts the evidence on devnet. The contract is
`docs/spec.md` sections 6 and 9.

| Part | Where | What it does |
|---|---|---|
| Score v1 | `src/score/` | Wilson lower bounds, the 14-day window, the probation and fault gate, `score_bps` |
| Evidence trees | `src/merkle.ts`, `src/leaves.ts` | Score, usage and receipt leaves; sorted-pair Merkle trees and proofs |

## Develop

```
npm ci --prefix sdk && npm ci --prefix gateway && npm ci --prefix verifier
npm --prefix verifier run typecheck
npm --prefix verifier test
```

`test/score-vectors.json` is shared with the program's tests. Regenerate it with
`npx tsx scripts/score-vectors.ts` (run inside `verifier/`), and check that it is current with `--check`.
