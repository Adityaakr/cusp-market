# Security policy

CUSP runs on Solana devnet with test USDC. It has had no external audit. Please report problems anyway: the same code
is meant to handle real money later.

## Report a vulnerability

Send the report privately, not in a public issue, pull request or chat:

- Email: **`<SECURITY CONTACT: to be filled in by the owner>`**

Until that address is filled in, open a public issue that only asks for a private contact. Leave every detail of the
problem out of it.

A useful report says which part is affected (file, route or instruction), what an attacker gains, and how to reproduce
it. A failing test or a devnet transaction is ideal. Do not include other people's prompts, keys or personal data.

We aim to acknowledge a report within 3 working days and to give a first assessment within 10. We will agree a
disclosure date with you and credit you if you want. There is no paid bug bounty.

## Supported versions

Security fixes land on `main` only. The hosted gateway and app are deployed from `main`.

| Part | Supported |
|---|---|
| Hosted gateway (`api/`) and app | the current deployment |
| `cusp-node` | the latest release; run `cusp-node update` |
| CUSP program | v2 on devnet, `84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE` |
| Program v1 and older branches | no |

## Scope

In scope:

- the gateway: `api/`
- the provider node, its installer, updater, desktop app and images: `node/`
- the on-chain program: `protocol/`
- the SDK, verifier and agent packages: `sdk/`, `verifier/`, `agents/`, `gateway/`
- the site and app: `app/`, `components/`, `lib/`

We most want to hear about: spending or minting credits that are not yours, forging or replaying receipts, vouchers or
sign-ins, reading another account's data, taking a provider's earnings or stake, running code on a provider's machine,
and getting a malicious release accepted by the installer or updater.

Out of scope:

- the Solana Foundation payment channels program, Solana itself, Cloudflare, and the inference engines (report those
  upstream)
- a provider reading the prompts it serves. That is a known limit of the design, described in the
  [threat model](docs/security/threat-model.md)
- denial of service by traffic volume, spam, and social engineering
- scanner output without a working attack

## Testing rules

Test on devnet or a local stack (`npm run dev:stack --prefix api`), with your own accounts and nodes. Do not degrade the
hosted service, do not touch other people's data or funds, and stop once you have shown the problem. We will not pursue
anyone who follows these rules in good faith.

## Known limits

The [threat model](docs/security/threat-model.md) lists what CUSP does not protect against, and the
[December 2026 review](docs/security/review-2026-12.md) lists what an internal review found, what was fixed and which
risks were accepted.
