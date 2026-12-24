# Program v2 on devnet

Devnet only. Program `84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE`, deployed and configured by
`scripts/deploy-devnet.sh` with the CUSP owner key as upgrade authority and admin.

| Step | Transaction |
|---|---|
| Deploy (464,448 bytes) | [2qT8t5Go…kUAn](https://explorer.solana.com/tx/2qT8t5Godq8ha5ivUFoJdKFkrf9ofMqNpWdrotD7Pc4VrqEXY3rryc9cJztPjihCohXnc7kboSiMVThAgnmXUkan?cluster=devnet) |
| `init_config` (devnet parameters) | [4d9v1jMN…mYYex](https://explorer.solana.com/tx/4d9v1jMNg51gEyQtsXTifBdYmP5JmAWHnatoiHd6vkSZd7DuRvdrwy8hAKEHBYSGtPDjxKNUWhqmv2DxtwmmYYex?cluster=devnet) |
| Upgrade to 479,560 bytes (adds `set_usdc_mint`) | [2T3C6xLu…zCiK](https://explorer.solana.com/tx/2T3C6xLuRdBsJ1VFFveBZ9eDz1mbwLRBN1VqvGSz3W4RKXMGNiBK8M2ABcT58P9T5rJdS85GAuzFoTZzBZpWzCiK?cluster=devnet) |
| `set_usdc_mint` to CUSP test USDC | [5sCoxJNo…7beQ8](https://explorer.solana.com/tx/5sCoxJNozGkG7cuBVvDFUZAbhAUzq5PGW8o7Y59fxt2EmaPYWm2ymiEa4UYcxv7pKgFNaYuDgq4wKQLCmTg7beQ8?cluster=devnet) |

Accounts: [program](https://explorer.solana.com/address/84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE?cluster=devnet),
[config](https://explorer.solana.com/address/8i3Jmzrzj74S2LgVCUqUouaPbRgKqxxCQ2M8ynBNPF6R?cluster=devnet),
settlement mint [2Q1KG8qH…YNum](https://explorer.solana.com/address/2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum?cluster=devnet).

Parameters: fee 200 bps, developer share 100 bps, max royalty 1,000 bps, minimum stake 10 test USDC, unbonding
7 days, claim window 7 days, unclaimed sweep 30 days. Every role (operator, attestor, claim verifier, pauser) is
the owner key until `set_role` hands them out.

Rerunning `scripts/deploy-devnet.sh` changes nothing: it compares the deployed bytes with the build and reads the
config first. `scripts/deploy-devnet.sh --check` reports the state without a key.

## SDK integration test

`sdk/src/program/program.devnet.test.ts` (`CUSP_IT_PAYER=<funded keypair> npx tsx --test src/program/program.devnet.test.ts`)
creates a fresh provider wallet and, through `CuspProgramClient`, registers it with the minimum stake, its receipt
key and one offer in a single transaction, reprices the offer (version 1 to 2), and checks that a stake below the
minimum and a second provider claiming the same receipt key are both refused. First run:

| Step | Transaction |
|---|---|
| Test model entry `cusp-test/stub-model` | [4y3GRTpK…oe6jde](https://explorer.solana.com/tx/4y3GRTpKo9nwypptfAvNTBZKX7daaW5zDk3CqCbdLbPUvwZSWtnpfuuJ6jQuv2aqFnLoMtdeRmLdGFYq6Foe6jde?cluster=devnet) |
| `register_provider` + `add_receipt_key` + `upsert_offer` | [5djMcwTh…oU93RXf](https://explorer.solana.com/tx/5djMcwThixem5hr6itjhG5G3YfVrZh5iLktTG5fRJzWcG9AHF3Jq31P1dPoqtaK7MUMts3NZ19bBfzkCaoU93RXf?cluster=devnet) |
| `upsert_offer` reprice (version 2) | [3Fv5DY1d…4ToGyF](https://explorer.solana.com/tx/3Fv5DY1dHMPnR22oDoV2n5tJ2RLJeQavaSh7wUB4nYjhMCVc9Rxh4fCjn3XUwzYvJQv7rjNQHheYY1iZU54ToGyF?cluster=devnet) |

Provider [DfSUL3tm…LcHg](https://explorer.solana.com/address/DfSUL3tmR7ezZC3uQHfn4Wn9h2zUQY2PRANJQinSLcHg?cluster=devnet), offer
[5N6uwGwX…2k51](https://explorer.solana.com/address/5N6uwGwXtnssqQ4u5HrqEomQmH7SLvZuuZ9KSCiZ2k51?cluster=devnet).
