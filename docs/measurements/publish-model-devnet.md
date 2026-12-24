# Publishing a model of your own, live (devnet)

`node/test/live/publish-model.ts` with `CUSP_LIVE=devnet`, against `https://api.cusp.fi` on 2026-12-24 (20:33:54 UTC):
every step passed. The node is the released `cusp-node` 0.1.5 (darwin-arm64), installed with the one-line installer.
**The engine is a stand-in that answers with fixed text**, and the model files are 253-byte GGUF headers: the run proves
the path a model takes, not the speed or quality of one. The wallet
[AQrDBaYX…zEk3](https://explorer.solana.com/address/AQrDBaYXocTMwjuJmCe9ARej2gnu7NwDseqwpzNPzEk3?cluster=devnet) is a throwaway key that had registered and staked in an earlier run.

| Step | Result | On chain |
|---|---|---|
| Inspect the file | Not a catalogue model; named the command to publish it | |
| `quickstart --model-path … --as e2e-aqrdba-0rpzo/tiny-tale` | Hashed (`f330f96d6eff…`), loaded, timed, connected | |
| `register`, signed in the wallet | The node's receipt key; then the model's entry and its price | [2CioXKTR…EQd8](https://explorer.solana.com/tx/2CioXKTRfDK86muhckZkjDxAVqu64nANzb38mpoXaMkJ86pQKDsros7RwbrmEedxj6VfzHJDZ1Aqc6E6bT1JEQd8?cluster=devnet), [2HLunAcL…NopB](https://explorer.solana.com/tx/2HLunAcLVBTyFLweoXUs3W41mKjs7mssrdJq7nieMKBubidhADj5yjL8Q4xV93HESJ5q9Lq93C6UdhEgJp7ANopB?cluster=devnet) |
| Listed | `/v1/models` has it with `community: true`, its creator, fingerprint and price | |
| A buyer tops up 0.2 CUSP USDC | Credited | [5QZ1noUM…LDGt](https://explorer.solana.com/tx/5QZ1noUMDHwakxutBvXC87MQbXgreuaLJVwjF6fZf8EMhsoUpWSCA3u5Jyw5byUqFMu2K646NMHi7LRdiM6bLDGt?cluster=devnet) |
| Paid by name | 17 micro-USDC, tier `signed`; the receipt's `manifestRoot` is the file's sha256 | |
| `cusp/auto` | Answered from a catalogue model, not from this one | |
| A second model on the running node | Published and priced without a restart | [2QwTM2D1…oXJL](https://explorer.solana.com/tx/2QwTM2D1SH3keaKcR9E5kYSuTWfiG2tgp3uHZhCjdKhsa9nJdLWv3LCKmBq1KgtwzPQGvtHWsWEnHVmcxyc6oXJL?cluster=devnet) |
| A model that cannot load | Refused with the engine's reason and a smaller quantization to try | |
| Unpublish, and close the offer | A request for it answers 503 | [2prVDvh4…yQPU](https://explorer.solana.com/tx/2prVDvh4KY3RPdy4Yo5Lywc62YLdxng584UqnPZm8UzGWNW8GU4M5CUQj9JSta6RJbdAQtdJzxRC65yYCQykyQPU?cluster=devnet) |

Tier `signed` means the provider claimed that file for that exact request and answer; it does not prove the model ran.
