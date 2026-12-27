# x402 on the live gateway (devnet, 2026-12-27)

Paid against `https://api.cusp.fi` after the release of `7b19056`, by one wallet that holds no SOL. The payer's change is read from each transaction, not from CUSP's answer. Amounts are micro-USDC.

| Payment | Result | Transactions |
|---|---|---|
| `exact`, SDK | paid 26, the quoted price | [transfer](https://explorer.solana.com/tx/5Y3dnZgSv5ddQ7PYrKG8PTPR4U9KCyjWAkr9XF63P9ry1RmijdfvZ2EBs5FLTAk8P15EBPNJQ5fpPQXTv72xavV6?cluster=devnet) |
| `upto`, SDK | quoted 130, charged 5, 125 returned | [close](https://explorer.solana.com/tx/3qsHBB7SMpsYM8JYSa2bPHCUmYazDRjLii9o5WCxNV2jCfAU252KdQaZFshEkew9AnudJX76y1TRdqqidoiTRoJv?cluster=devnet) |
| Session (`batch-settlement`, server vouchers), SDK | 3 requests: 5, 23 and 16; 29,956 of 30,000 returned | [open](https://explorer.solana.com/tx/cUxPHkFZaGTDowdt9LsJUrioUUPDb8dZV7YtnVoQKx2htndtnMatSaKbXHgWnDPTGPgfFNbga9hPVVSR8Hte8dk?cluster=devnet), [refund](https://explorer.solana.com/tx/zHVcu6Xo7YbXhSdkDVjQX2SXHMTfYP4Kv1xBf4k4gm7EXNmvMicdhgpSah1W5CHA3vMT9P7QrYtxmnfBLNb1YtR?cluster=devnet) |
| `batch-settlement`, client vouchers, x402 TypeScript client 2.35.0 | 2 requests at 16; 19,968 of 20,000 returned | [refund](https://explorer.solana.com/tx/5az8ByRpNGoyr65t9Y3VcNS7YLjyeDPV3EEt7ba8GWWXZb4EEY4drNPR9dAutW6VtP2dXijFD1ZbrQfiuzvW9ytg?cluster=devnet) |

Every receipt the SDK received checked out. CUSP paid each transaction's fee: 10,000 to 10,001 lamports, so an `upto` request, with its open and its close, costs CUSP about 0.00002 SOL. `X402_OFFERS` is unset, so all four offers are made.
