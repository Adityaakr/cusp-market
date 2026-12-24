# Agent surfaces end to end, live (devnet)

`agents/test/live-e2e.test.ts` against `https://api.cusp.fi` on 2026-12-24 (17:36:15 UTC), 6 of 6 gates passed.
Every wallet is a throwaway key that holds only what the run needs; every paying gate has a cap. Run it with
`CUSP_E2E_KEYS=<folder> CUSP_E2E_AGENT=claude npm --prefix agents run test:e2e`.

| Gate | What it proves | Result | On chain |
|---|---|---|---|
| mcp-remote | `/mcp` with no key: protocol 2025-06-18, the 6 tools that spend nothing, a quote (11 micro-USDC at 32 tokens, 4 ways to pay), `cusp_chat` refused without a key, bad arguments refused, GET 405 | pass | |
| credits | A fresh wallet signs in; the faucet was at its daily limit for the network, so it deposited 0.2 USDC and was credited exactly 200000; it made a key; `/mcp` with the key ran `cusp_chat`; receipt and stored receipt check out; the account was billed 11, exactly `costMicro` | pass | deposit [5XNqbGsd…E5sF](https://explorer.solana.com/tx/5XNqbGsdBxGHiMVuTKsGyYAqYcPrkH6L84v8Y3RoVkawGCSH8zcQg8fjoKQvtWXAm7rFCudnq1XWxiK4b4VWE5sF?cluster=devnet) |
| x402 | The reference agent (`agents/examples/x402-agent.ts`) refused a price above `--max-usdc 0.000001` with exit 2 and nothing moved; under a cap of 0.01 USDC it paid 11 micro-USDC, the wallet's balance fell by exactly that, receipt and stored receipt check out | pass | payment [5vvr5wAd…WMFe](https://explorer.solana.com/tx/5vvr5wAdSCRKr2NqL4QLou6De56zJ1buXLJaLJdWiqm2Tt59NSqGaC5wGm1BBmkgeawgHrbeHrbrUMiKY7oWMFe?cluster=devnet) |
| mcp-stdio | The local stdio server as its own process with a wallet offers 9 tools; `cusp_chat_x402` paid 11 micro-USDC under a 0.02 USDC cap; receipt checks out | pass | payment [3Bx8nPgb…3K5b](https://explorer.solana.com/tx/3Bx8nPgbGgBTuxZv8q5qiDbKj8y7mVYe82nTktLwxjLKKZ1VY1PBeoRKX72qYuENhDFLCfdZuLpaWN4Czx8R3K5b?cluster=devnet) |
| session | The agent opened its own payment channel [G6xC6U6f…xqnA](https://explorer.solana.com/address/G6xC6U6f3ygRtozanLAjZz14onFUQioUhkwfjqApxqnA?cluster=devnet) (payee CUSP, every split to the vault, 3600 s grace, 0.3 USDC deposit) and paid two answers, signing each voucher only after the receipt checked out; accepted 22 = the sum billed | pass | open [Xe7Bb1nk…gXr2](https://explorer.solana.com/tx/Xe7Bb1nknp6EA7Ww8gpXCuigc2Rm5Eam7PnzDdhqonjpJBu2vbVaYLYF8GZS9rizZ4UK5tdK1ajYSjzrmTogXr2?cluster=devnet) |
| agent | A headless coding agent (`claude -p`) in an empty sandbox folder, with only the developer prompt, the skill and the MCP server, set itself up and got an answer in 10 turns; the harness checked the receipt it reported by request id: tier `signed`, 11 micro-USDC | pass | |

Every answer came from `openai/gpt-oss-20b` on provider [EpZkjC8G…FSwJ](https://explorer.solana.com/address/EpZkjC8GRdVzNLop6dpx1c6dVdo4chtqJQpch1JrFSwJ?cluster=devnet), tier `signed`: the provider
claimed that model for that exact request and answer; it does not prove the model ran.

The first run found a client bug the suite now guards: two x402 payments of the same price under the same recent
blockhash were the same transaction, so the second was refused as a duplicate. The SDK now varies the compute unit
limit (20000 to 29999), and `api/test/x402-client.test.ts` checks that same-price payments differ and still pass the
gateway's checks.
