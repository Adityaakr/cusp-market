# Agent wallets: policy format and refusal codes

An agent wallet is an API key that a wallet account (the owner) creates for one agent, with a policy the gateway
enforces on every request before it routes or holds any money. The owner sets the policy with their wallet session;
the agent holding the key can read its limits but cannot change them. Requests are paid from the owner's credits (or
the owner's operator channel), so the owner funds once and gives each agent its own budget.

Code: `api/src/keys/policy.ts` (the rules, pure and unit tested), `api/src/keys/approvals.ts` (the approval queue), `api/src/index.ts` (the routes and the chat route's
checks), `api/src/payments/channel-session.ts` (caps, rate limit and pause, checked where holds are serialised).
Managed from `/app/agents`.

This file is the contract for the agent toolkit (MCP tools, SDK helpers, docs): field names and codes here are stable.

## Policy

Every field is optional. `null` (or leaving it out on create) means no rule. Money is micro-USDC as a string of digits
(1 USDC = `"1000000"`); prices are USD per 1M tokens, fees included.

| Field | Type | Rule |
|---|---|---|
| `request_cap_micro` | string | The most one request may cost. Checked against the request's worst case (prompt estimate plus `max_tokens` at the provider's price), so lowering `max_tokens` can make a request fit |
| `daily_cap_micro` | string | The most the agent spends per UTC day |
| `total_cap_micro` | string | The most the agent ever spends; does not reset |
| `allowed_models` | string[] | Model ids that may answer. `cusp/auto` and fallbacks choose among them |
| `backup_model` | string | The one model tried when the requested one is offline or over `max_price`. Counts as allowed |
| `allowed_providers` | string[] | Provider ids (authority public key) or provider names that may serve the agent |
| `min_tier` | string | The lowest verification tier an endpoint may have: `signed`, `metered`, `audited`, `re-executed` (from low to high; `upstream-attested` ranks with `metered`) |
| `max_price` | `{ prompt, completion }` | Highest price per 1M tokens; the lower of this and the request's own `provider.max_price` applies |
| `rate_limit_per_min` | integer, 1 to 600 | Requests the agent may start per rolling minute |
| `expires_at` | integer, unix ms | After this moment every request is refused |
| `approval_above_micro` | string | A request whose worst case is above this needs the owner's approval first (see Approvals) |

State, set with the same `PATCH`, not part of the policy:

| Field | Type | Effect |
|---|---|---|
| `paused` | boolean | `true` stops the agent at once, `false` resumes it. Spend and history stay |

Revoking the key (`DELETE /v1/keys/{prefix}`) is the per-agent kill switch: permanent and immediate. The account-wide
kill switch, `POST /v1/agents/stop`, stops every key of the account at once until `POST /v1/agents/resume`.

Example policy:

```json
{
  "name": "research-agent",
  "request_cap_micro": "20000",
  "daily_cap_micro": "500000",
  "total_cap_micro": "5000000",
  "allowed_models": ["qwen/qwen3-8b", "openai/gpt-oss-20b"],
  "allowed_providers": null,
  "min_tier": "signed",
  "max_price": { "prompt": 0.5, "completion": 1.5 },
  "rate_limit_per_min": 30,
  "expires_at": 1798761600000,
  "approval_above_micro": "10000"
}
```

## Routes

All owner routes take the owner's wallet session (`Authorization: Bearer v1.…`); an API key is refused, so an agent
cannot widen its own limits.

| Route | What |
|---|---|
| `POST /v1/keys` | Create an agent key with a policy. Returns the key once |
| `GET /v1/keys` | Every key with its policy, `paused`, spend (`spent_today_micro`, `spent_total_micro`, `daily_left_micro`, `total_left_micro`), `allowance` and `refusals_today`; top level `agents_stopped_at` |
| `PATCH /v1/keys/{prefix}` | Change the policy or `paused`. A field left out stays, `null` clears it |
| `DELETE /v1/keys/{prefix}` | Revoke (kill) the agent |
| `GET /v1/keys/{prefix}/activity?limit=50` | The agent's spend log: `{ requests, refusals, approvals }`, newest first |
| `POST /v1/agents/stop`, `POST /v1/agents/resume` | Account-wide kill switch |
| `GET /v1/approvals?status=pending` | Approval requests from the owner's agents |
| `POST /v1/approvals/{id}/approve`, `POST /v1/approvals/{id}/deny` | Decide one. Approving with `{ "ask_above_micro": "1300" }` also raises the agent's `approval_above_micro` |
| `POST /v1/approvals/decide` | Decide several: `{ "decision": "approve" or "deny", "ids": [...] }`, at most 90 |
| `POST /v1/keys/{prefix}/allowance`, `DELETE` the same | Let the agent spend for a while without asking: `{ "amount_micro": "50000", "minutes": 60 }`; `DELETE` ends it |

The agent itself, with its key:

| Route | What |
|---|---|
| `GET /v1/account` | `key`: its name, prefix, policy, `paused`, spend, what is left under each cap, and `allowance` |
| `GET /v1/approvals/{id}` | The state of an approval it asked for: `status` (`pending`, `approved`, `denied`, `used` or `expired`) and `reason` |

Answers to an agent with a cap carry `cusp-key-daily-cap-micro`, `cusp-key-daily-left-micro`,
`cusp-key-total-cap-micro` and `cusp-key-total-left-micro`, counted after this request.

## Refusals

A refused request costs nothing and holds nothing. The body is OpenAI-shaped and always names the rule:

```json
{
  "error": {
    "type": "permission_error",
    "code": "request_cap",
    "rule": "request_cap_micro",
    "message": "this request may cost up to 0.031 USDC; this agent may spend at most 0.02 USDC per request. Lower max_tokens, or the owner can raise request_cap_micro on https://cusp.fi/app/agents",
    "cap_micro": "20000",
    "needed_micro": "31000"
  }
}
```

`code` is what an agent branches on; `rule` is the policy field to change; the other fields depend on the code.
Every refusal of a policy rule is written to the agent's spend log.

| Code | Status | `rule` | Extra fields | What would pass |
|---|---|---|---|---|
| `agent_revoked` | 401 | `revoked` | | Nothing: the key is dead |
| `policy_hash_mismatch` | 403 | `policy_hash` | `policy_hash`, `onchain_policy_hash` | The owner signs the current rules on Solana, or puts back the signed ones |
| `agent_not_registered` | 403 | `registration` | | The owner registers the agent. 401 for a signature by a key that is no active agent's |
| `agent_owner_mismatch` | 403 | `registration` | | Nothing here: Solana names another owner for it |
| `chain_unavailable` | 503 | `registration` | `retry_after_s` | Solana answers again: retry |
| `agents_stopped` | 403 | `agents_stopped` | `stopped_at` | The owner resumes all agents |
| `agent_paused` | 403 | `paused` | `paused_at` | The owner resumes this agent |
| `agent_expired` | 403 | `expires_at` | `expires_at` | The owner moves `expires_at` |
| `model_not_allowed` | 403 | `allowed_models` | `model`, `allowed_models` | Name an allowed model, or `cusp/auto` |
| `provider_not_allowed` | 403 | `allowed_providers` | `allowed_providers`, `live_providers` | An allowed provider comes online, or the owner widens the list |
| `tier_not_allowed` | 403 | `min_tier` | `min_tier`, `best_tier` | An endpoint at that tier serves the model |
| `price_above_key_limit` | 403 | `max_price` | `limit`, `cheapest` | A cheaper offer, or the owner raises `max_price` |
| `request_cap` | 403 | `request_cap_micro` | `cap_micro`, `needed_micro` | Lower `max_tokens` or a shorter prompt |
| `approval_required` | 403 | `approval_above_micro` | `approval_id`, `threshold_micro`, `needed_micro`, `expires_at`, `approve_url` | The owner approves; resend the same body with `x-cusp-approval: <approval_id>` |
| `approval_invalid` | 403 | `approval_above_micro` | `approval_id`, `status`, `reason` | Depends on `reason` (see Approvals) |
| `agent_rate_limit` | 429 | `rate_limit_per_min` | `limit`, `retry_after_s` | Wait `retry_after_s` (also in `retry-after`) |
| `key_total_cap` | 403 | `total_cap_micro` | `cap_micro`, `needed_micro`, `left_micro` | The owner raises the cap |
| `key_spend_cap` | 429 | `daily_cap_micro` | `cap_micro`, `needed_micro`, `left_micro` | 00:00 UTC, or a cheaper request |
| `daily_spend_cap` | 429 | | `needed_micro`, `left_micro` | The account's own daily cap: 00:00 UTC |
| `insufficient_balance` | 402 | | `needed_micro`, `available_micro` | The owner adds credits |

Order of checks, first refusal wins:

1. Key valid and not revoked, account not stopped, agent not paused, not expired. A registered agent is then checked
   against its registration on Solana (see On chain).
2. `allowed_models`.
3. Routing with `allowed_providers`, `min_tier` and `max_price` applied. If no endpoint is left only because of one of
   these rules, that rule is the refusal; if none would serve without them either, the usual 503
   `no_provider_available`.
4. `request_cap_micro`, then `approval_above_micro` with the approval the request names, against the worst case of the
   model about to be tried.
5. In the account's Durable Object, where concurrent requests are serialised: paused, revoked or stopped again (so a
   change takes effect at once, not after the 30-second key cache), then, for a request above `approval_above_micro` with
   no usable approval, whether an allowance covers it (`approval_required` if not), then `rate_limit_per_min`, `total_cap_micro`,
   `daily_cap_micro`, the account's daily cap, and the balance.

## Approvals

When a request's worst case is above `approval_above_micro` and no approval is attached, the gateway refuses it with
`approval_required` and records an approval request bound to the agent, the exact request body (its sha256) and the
worst case. The owner sees it on `/app/agents` (or `GET /v1/approvals`) and approves or denies it.

The agent polls `GET /v1/approvals/{id}` and, once `approved`, resends the same body with
`x-cusp-approval: <approval_id>`. An approval is used once, for that body only, at a cost up to the worst case
approved; it expires one hour after it was asked for. A request that then fails before any answer gives the approval
back.

`reason` says why an approval is in its state (`GET /v1/approvals/{id}`) or cannot be used (`approval_invalid`):

| `reason` | Where | Meaning | What the agent does |
|---|---|---|---|
| `null` | state | The status says it all: `pending`, `approved` or `used` | Poll, or resend once `approved` |
| `ask_above_raised` | state, `approved` | The owner raised the ask-above amount over this request | Resend |
| `allowance` | state, `approved` | The owner's allowance covers it now | Resend while it lasts |
| `denied_by_owner` | both | The owner said no | Do not ask again for the same thing |
| `not_approved_in_time` | both, `expired` | Nobody decided within the hour | Send without the header to ask again |
| `not_used_in_time` | both, `expired` | Approved, but not resent within the hour | Send without the header to ask again |
| `waiting` | refusal | Still `pending` | Poll |
| `already_used`, `different_request`, `costs_more`, `unknown_approval` | refusal | It does not fit this request | Send without the header to ask again |

**Several at once.** `POST /v1/approvals/decide` takes the ids the owner saw, so a request that arrives meanwhile is
never decided unseen. It returns `decided` (ids) and `skipped` (ids with the `status` and `reason` they are in). A
decision is final.

**Approve and stop asking for similar.** Approving with `ask_above_micro` also raises the agent's
`approval_above_micro` to that amount, which must cover the request (400 `ask_above_too_low`). It is never lowered this
way. The answer's `ask_above` is `{ previous_micro, micro }`, or null when it was already as high; to undo, `PATCH` the
key back to `previous_micro`. Other waiting requests the new amount covers leave the queue, and return if it is undone
within their hour. An agent registered on Solana runs only under the rules its owner signed there, so for one this is
refused before anything is decided (409 `rules_signed_onchain`): change the rule and sign it, or give an allowance, which
is not part of the policy.

**Allowance.** `POST /v1/keys/{prefix}/allowance` lets one agent spend up to `amount_micro` over the next `minutes` (1 to
1440) on requests above `approval_above_micro`, without asking. A key without that rule never asks, so it is refused
there (400 `no_ask_above`).

- It lifts only the asking. `request_cap_micro`, `total_cap_micro`, `daily_cap_micro`, the account's cap, the rate limit
  and pause, stop and revoke all still refuse.
- It is kept in the account's Durable Object. Requests in flight count at their worst case and answered ones at what
  they were billed, so parallel requests cannot pass it together. That includes requests a registered agent pays from
  its own channel.
- A request that does not fit in what is left asks the owner as usual. Requests at or below `approval_above_micro`, and
  approved ones, do not draw on it.
- A new allowance replaces the one running. It ends at `expires_at`; a request already running then is still answered.
- Owner and agent both read it as `allowance`: `{ amount_micro, used_micro, left_micro, created_at, expires_at }`, or
  null when none is running.

**Not decided in time.** After its hour a waiting request leaves the queue by itself. The spend log keeps it as
`expired` with `not_approved_in_time`, and the agent gets the same reason when it polls or resends.

## Spend log

`GET /v1/keys/{prefix}/activity` returns, newest first:

- `requests`: `{ id, created_at, model, provider, status, billed_micro, prompt_tokens, completion_tokens, tier, receipt_hash }`
  for every request the agent made, with the receipt hash to check;
- `refusals`: `{ id, created_at, code, rule, model, needed_micro, message }` for every policy refusal;
- `approvals`: `{ id, created_at, status, reason, model, needed_micro, decided_at, used_at, expires_at }`.

## On chain

An owner can register an agent on the Solana Agent Registry (8004). Its registry address is its own ed25519 public key,
made in the owner's browser; CUSP never sees the secret half. From then on the gateway runs the agent only under the
rules whose hash its owner signed on Solana. Devnet only: a mainnet RPC, by its URL, its genesis hash or `CLUSTER`, is
refused (`mainnet_refused`) before anything is read or built.

Code: `sdk/src/agent-onchain.ts` (hash, instructions, reading), `api/src/keys/onchain.ts` (the check),
`api/src/keys/onchain-routes.ts` (the routes). Existing instructions only; no program was changed.

### The registry entry

Owned by the owner's wallet, with this metadata:

| Key | Value | Can change |
|---|---|---|
| `cusp.role` | `buyer` | no |
| `cusp.agent_key` | the agent's public key | no |
| `cusp.policy_hash` | the policy hash, 64 hex characters | yes, by the owner's signature |
| `cusp.links` | the agent's public page | yes |
| `cusp.status` | `revoked`, once the owner revokes it | no |

**Policy hash:** sha256 of the canonical JSON (keys sorted, no spaces) of the policy fields that are set, plus
`"v": "cusp.agent-policy.v1"`. Lists are de-duplicated and sorted. The name, `paused` and allowances are not rules and
are not in it. `policyHash()` in `@cusp/sdk/agent-onchain` computes it.

### Owner routes

With the wallet session. Each returns an unsigned `transaction` (base64) and its `signers`; `confirm` then reads the
result from Solana and records only what it finds there.

| Route | What |
|---|---|
| `POST /v1/keys/{prefix}/onchain/register { agent_key }` | Register the agent. The agent's key signs too, which proves the owner has it |
| `POST /v1/keys/{prefix}/onchain/policy` | Write the hash of the rules as they are now |
| `POST /v1/keys/{prefix}/onchain/revoke` | Mark it revoked, for good. Also works after the key was revoked here |
| `POST /v1/keys/{prefix}/onchain/fund { amount_micro, mint? }` | Open the agent's payment channel with its key as the only signer, or top up the open one |
| `POST /v1/keys/{prefix}/onchain/confirm { agent_key?, signature?, channel? }` | Read the registration, and the channel when named |

`GET /v1/keys` carries `onchain` for each key: `null`, or the agent's address, both hashes, `state` (`active`,
`policy_hash_mismatch`, `revoked`) and its `channel`. `POST /v1/account/channel/close { channel }` settles what the agent
spent and returns the rest to the owner's wallet.

**Two layers of budget.** The channel is the hard total: Solana never lets it pay out more than it holds. The gateway
enforces the finer rules on every request. What the agent spends from its channel and from the owner's credits counts
together against its caps.

### How a registered agent pays

| With | Paid from |
|---|---|
| Its API key | the owner's credits |
| `x-cusp-auth` signed by its key, with its own public key as `owner`, a null `channel` and no API key | the owner's credits |
| Session mode (`x-cusp-channel`, `x-cusp-voucher`, `x-cusp-auth`), signed by its key | its own channel |

All three are held to the policy and to the registration. Vouchers are cumulative, so an agent that restarts must keep
its session state (`store` in `CuspSession`). The 402 front door refuses a voucher signed by a registered agent's key,
because its rules would not apply there.

The gateway keeps a reading of the registry for a minute. Before it refuses on one, it reads both the chain and the rules
again, so newly signed rules count at once. While Solana does not answer, the last reading serves for up to 10 minutes;
after that requests are refused with `chain_unavailable`. A revocation made only on Solana takes effect within a minute.

### Public record

Registering makes the agent's name, rules, spend and receipts public:

| Route | What |
|---|---|
| `GET /v1/agents/{agent}` | Name, owner, rules, registration, channel, spend, and the latest receipts |
| `GET /v1/agents/{agent}/outcomes` | Feedback CUSP's attestor wrote about it, from the registry's events in its latest 40 transactions |
| `GET /v1/agents/{agent}/card.json` | The 8004 registration file its entry points at |

`/app/agents/{agent}` shows the same, with a button that hashes the rules in the browser and reads the signed hash from
Solana directly.

`scripts/agent-registry.sh --buyers` runs all of this against the devnet programs on a local validator.

## Not covered yet

- A session key that is not a registered agent's is held to its channel's deposit and the vouchers it signs, not to a
  policy.
- The policy hash is not in receipts.
- CUSP does not yet write outcomes about buyer agents, so `outcomes` is empty until it does.
