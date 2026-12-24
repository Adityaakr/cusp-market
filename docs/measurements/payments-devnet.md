# Payments hub on devnet: serve → settle → withdraw

Run on 2026-12-24 by `api/test/payments/hub-run.ts --cluster devnet` (lane M, milestone M4). The program is the
Solana Foundation payment-channels program `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`, unchanged, as deployed on devnet. Money is a CUSP test
mint ([`7FRtrE…LSqb`](https://explorer.solana.com/address/7FRtrEktb7cboQogZovpxzJoRSe2mdLtXJT9NiTELSqb?cluster=devnet), 6 decimals, no freeze authority), not USDC. Devnet only; nothing here touched mainnet.

Everything off chain is the Worker code path: `CuspPaymentEngine` (ChannelSession and ProviderLedger cores on
memory storage instead of Durable Objects), admission, and the settlement loop `OpsCore`, which is what the
`PaymentsOps` Durable Object runs on its alarm. RPC goes through the fetch-based client; there is no web3.js anywhere in
the path.

**Result: 11/11 checks passed, 18 transactions, 44 s.**

## What happened

1. A buyer opened an operator-mode channel ([`53Kq7p…g85r`](https://explorer.solana.com/address/53Kq7psifoLTpdbTHSLrpZ2ARdXPCppg8VRSjTEPg85r?cluster=devnet), 2 test USDC, payee = lifecycle key
   [`8cbwYo…pECG`](https://explorer.solana.com/address/8cbwYoy2SPH327VcToe5kkn6wTsv3CEkSMKu4ZHppECG?cluster=devnet), splits 100% to the vault [`GsY91K…HdCE`](https://explorer.solana.com/address/GsY91KX6nRW8P91H7dnpAPK9XWUZrJJ5ruSaf7ddHdCE?cluster=devnet), grace 3600 s). Admission read the channel from
   chain and admitted it.
2. 8 paid requests: each one placed a hold, got a signed receipt, and was captured. Each served request credited the
   provider [`9Vxeoz…Bty5`](https://explorer.solana.com/address/9VxeozgPMiMGti5XhCsLjhdP7Du2Eotz3JXNFP5CBty5?cluster=devnet) with its price minus the 2% fee.
3. One loop pass did two things. Leg 2 opened the provider's channel ([`HwrmBA…1sr6`](https://explorer.solana.com/address/HwrmBA9L4A4scdM2VXyPWxwngit5ggFBJYsMSPNd1sr6?cluster=devnet): treasury
   [`CBMCd2…s5t7`](https://explorer.solana.com/address/CBMCd2F6RGhp6grRqf7PSKKXW18BEcZGBKp7EjD1s5t7?cluster=devnet) → provider, signer = router key [`Dpn5Gi…Jzcq`](https://explorer.solana.com/address/Dpn5GiqeMS4Xqky9svEkf4AEWCATtsXn7bvw69jRJzcq?cluster=devnet), grace 86400 s, no splits). Leg 1 claimed the
   buyer's operator voucher into the vault.
4. The provider pulled its voucher from `GET /v1/node/vouchers`, signed with its receipt key, then settled and
   distributed it itself. The money is in the provider's own wallet.
5. 4 more requests. The provider then withdrew by closing (`settle_and_seal` + `distribute` with its latest voucher).
   The next pass's close-watch marked the channel closed, and the unspent deposit was back in the treasury.
6. The buyer called `request_close`. The next pass answered inside the grace with `settle_and_seal` carrying the final
   operator voucher, then distributed.

## Checks

| Check | Result |
|---|---|
| buyer channel admitted from chain | PASS: 53Kq7psifoLTpdbTHSLrpZ2ARdXPCppg8VRSjTEPg85r |
| the loop opens the provider's leg-2 channel | PASS: channel HwrmBA9L4A4scdM2VXyPWxwngit5ggFBJYsMSPNd1sr6, deposit 1.749786 |
| the loop claims the buyer's vouchers | PASS: settled, distributed |
| provider's wallet holds what it was credited | PASS: 0.749786 = credited 0.749786 |
| withdraw: the provider holds everything credited | PASS: 1.222734 = credited 1.222734 |
| close-watch marks the leg-2 channel closed, unspent deposit back in the treasury | PASS: refund 0.527052; provider no longer on the work list |
| request_close answered with settle_and_seal and distributed | PASS: close_requested, sealed_with_voucher, distributed |
| books: vault = billed | PASS: vault 1.247682, billed 1.247682 |
| books: buyer = 10 − billed | PASS: buyer 8.752318 |
| books: treasury = 20 − provider paid; provider = credited | PASS: treasury 18.777266, provider 1.222734 |
| books: CUSP's take = billed − credited | PASS: margin 0.024948 on 1.247682 billed (fee 200 bps) |

## Transactions

| Step | Signature |
|---|---|
| create test mint | [`2iWWEqWPknVGCXMJ…`](https://explorer.solana.com/tx/2iWWEqWPknVGCXMJAYXN1xPasnu14asEhs8UpVTxWBrYimjQfU9LBZoVmR4GAqDXTbQZ3ggPaVHsS9eYw2dcAbuf?cluster=devnet) |
| create token accounts | [`2jJd8XD87Dd7Thjz…`](https://explorer.solana.com/tx/2jJd8XD87Dd7ThjzFscxZDExdX5KqArHo482maewBiw52Z8t4HYF3DCwuuuC4T8DRjvY2wQnkBaiNwdF5uoKxs3T?cluster=devnet) |
| mint test USDC | [`s9DLSE5aiRgFGDZX…`](https://explorer.solana.com/tx/s9DLSE5aiRgFGDZXX8u3sEPDox5yvFgFdUETJGRu1KvXEEK6gTXrQjfWMP3vwNBbGZZJXrdKWaKTHFiUJ56Aoes?cluster=devnet) |
| mint 20 test USDC to the treasury | [`NiNkEWVaJjo7B17Q…`](https://explorer.solana.com/tx/NiNkEWVaJjo7B17QKHqeDUJGFf1pV6rXcpj9tYMbWfrSRr573qBcjZmQANUtz4iW1kpcJTQ59Jx7tdvJrQySeZF?cluster=devnet) |
| buyer opens a channel (2 test USDC) | [`2uB9CcPtJ3GYHDnc…`](https://explorer.solana.com/tx/2uB9CcPtJ3GYHDncpPuPSEJNRLA4U7THNizn3DcDucG7NdAVmDZNnDCpdnnvwVsFJ2u1cowwz8j6ysgfXEAiXoVX?cluster=devnet) |
| first pass: opened | [`4aUJyhNaMBMYUw9r…`](https://explorer.solana.com/tx/4aUJyhNaMBMYUw9rsEDqmTXXQsDsMYSQNBDbprLoPachbPg1zv3P5PuadPCvVZ9JqDTyDQ4jeEW2nn4NRB8PZkD2?cluster=devnet) |
| first pass: settled | [`45RUnXSGg2KJhocw…`](https://explorer.solana.com/tx/45RUnXSGg2KJhocwp3JUGGM5ibSmieGDxPzUu8njf3MABgFZBMDAr42di5bfkSRT1ZpmqDd7QRxZ1gPPMZKkWo5s?cluster=devnet) |
| first pass: distributed | [`3xPPtc6o1chM8sk5…`](https://explorer.solana.com/tx/3xPPtc6o1chM8sk5DhkRkE51eA7DW5Qh1h4QVz5pMEwjpeVgNw9c5D2dMunvBt3LojKNTpkp2Ln6EFbud2AFfMRV?cluster=devnet) |
| provider settles + distributes its voucher | [`4eyeSf55USpvWUfE…`](https://explorer.solana.com/tx/4eyeSf55USpvWUfEcWLTVG4rsRZDynKq8W9ApEKdBnvWocwy1cMciB8GDPohBy3jTuoW8SnupdBAFjxrBoriT3Xz?cluster=devnet) |
| provider withdraws: settle_and_seal + distribute | [`4S6uBpqfPakLUhfW…`](https://explorer.solana.com/tx/4S6uBpqfPakLUhfW5CXqt769hGPtJDj4eeWueNuVBo7UqUxpQQYp4CBGbGkrwd257h1VQu98Hv1SE9hWf8xmYHmS?cluster=devnet) |
| buyer request_close | [`3soDEPSB8UsuHEVo…`](https://explorer.solana.com/tx/3soDEPSB8UsuHEVoRC9FKjimvqDayYcsBQDcStfuPKbixmxLXUxkN3jqBu6gWFtgEkwaDxyWMQUHe4byLi3TArcp?cluster=devnet) |
| answer request_close: sealed_with_voucher + distributed | [`3azbxw4SXYLVNAtu…`](https://explorer.solana.com/tx/3azbxw4SXYLVNAtuKYKMwrFgJ2EPWUeV1Lsd2h67TBQtvXVEzSQ9ag6Q2EZyezdxxtyWjHrfG6PnPkBBUoYx1jQT?cluster=devnet) |
| return lifecycle SOL to the funder | [`ehAXVv2kHFtcVUqx…`](https://explorer.solana.com/tx/ehAXVv2kHFtcVUqx3ZPWyrNp7eHeXVvfCBtkU6U4strHMNHJcRhbaydNpZJBc6wRCgZUHZ7mpg97zm2sU63s6Lp?cluster=devnet) |
| return treasury SOL to the funder | [`9Nez42x6L9Fb2TK1…`](https://explorer.solana.com/tx/9Nez42x6L9Fb2TK16CiqG4XJC7PjZcZcGQohAhPkXshEjYSPtVRfkfDMsYwG1YzktbGAEjDaaJmKwMHambHUQfu?cluster=devnet) |
| return provider SOL to the funder | [`2HJTctyCCHZVvjNj…`](https://explorer.solana.com/tx/2HJTctyCCHZVvjNjbRxkcq4jh5tyAjjPe9TqctW9CwWxwtg2mBCKXgi7orMDTyhySPRssZKsLDuAEP2QF9pEp6kH?cluster=devnet) |
| return buyer SOL to the funder | [`4t2pYvunJ42m2CNX…`](https://explorer.solana.com/tx/4t2pYvunJ42m2CNX7kaCTGgEbsgv4J6ouSqGKmBshfRc16QFf4SV6dqxbzn5EvJxAEYKittbum491NvnreBHut8Y?cluster=devnet) |
| return mintAuth SOL to the funder | [`4gA9ieqdvo6bkBSd…`](https://explorer.solana.com/tx/4gA9ieqdvo6bkBSdQGsL2DN7rLHdJzznw5Dw9BxEDU9dGes2Uh5HD8nPDxKxvkj2sUAehsC48bhaW7NWXeyeyd8P?cluster=devnet) |

## Books

Billed to the buyer: 1.247682. Credited to the provider: 1.222734. The vault holds what was
billed; the provider's wallet holds what was credited; the treasury paid the provider exactly that amount and got the
rest of the leg-2 deposit back. The run keys were throwaway: they were funded with 0.14 devnet SOL and every leftover
lamport went back to the funder at the end.

## Reproduce

```
scripts/sf-payments.sh --out <dir>         # localnet: leg 1, leg 2, and this hub run on the mainnet binary
cd api && node_modules/.bin/tsx test/payments/hub-run.ts --rpc https://api.devnet.solana.com --cluster devnet \
  --funder <devnet keypair.json> --keys <dir outside the repo> --out <dir>
```
