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
