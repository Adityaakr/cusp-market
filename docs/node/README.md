# Run a CUSP provider node

CUSP is one standard chat-completions endpoint in front of inference providers that anyone can run. A provider node is
the program that connects your machine's inference engine to that endpoint. It signs a receipt for every request
it serves and earns your posted price for each one.

**Status: devnet.** Everything here runs on Solana devnet with test USDC. Nothing is real money yet, and nothing
here runs on mainnet. Mainnet waits for an external audit and the owner's decision.

```sh
curl -fsSL https://cusp.fi/install.sh | sh
```

That one command installs `cusp-node` into `~/.cusp` without sudo, then runs `cusp-node quickstart`. Quickstart:

1. reads your RAM and GPU and picks a model that fits;
2. reuses an engine you already run, or offers to install Ollama and download the model;
3. creates your node keys;
4. offers to register on devnet (you can skip this and do it later);
5. sets the node to start at login;
6. asks the gateway whether it can see your node, and shows the result.

Other ways to run it: [Docker](docker.md) (Ollama on CPU, or vLLM on NVIDIA), the [desktop app](desktop.md), and a
[rented cloud GPU](../../node/cloud/README.md) (`cusp-node cloud up`, Terraform, Helm).
[install.md](install.md) covers every installer option, updating, uninstalling and troubleshooting.

## How it works

```
 buyers ──▶ CUSP gateway ──(WebSocket, opened by your node)──▶ cusp-node ──▶ your engine (Ollama, vLLM, llama.cpp…)
                 ▲                                                  │
                 └──────────── streamed answer + signed receipt ◀───┘
```

- **No open port, domain or tunnel.** Your node dials out to the gateway over one WebSocket and keeps it open. The
  gateway sends it requests and receives streamed answers on that connection.
- **A receipt for every request.** For each request the node signs a receipt with its receipt key. The receipt names
  the model and its manifest, the engine, the quantization, hashes of the exact request and response, and the
  engine's own token counts. The gateway countersigns it, and the buyer gets both signatures
  ([spec section 4](../spec.md#4-receipt-v1)).
- **Prices live on chain.** You post your price per 1M input, output and cached tokens to the CUSP program on devnet.
  The gateway bills at the posted offer. Nothing the node says about price counts.

## Requirements

| | Minimum | Better |
|---|---|---|
| OS | macOS 12+, Linux (x64 or arm64, glibc), Windows 11 with WSL2 | Apple silicon Mac, or Linux with an NVIDIA GPU |
| Memory for the model | 8 GB (Qwen3 8B, 4-bit) | 16 GB for gpt-oss 20B; a 24 GB+ NVIDIA GPU for vLLM builds |
| Network | Outbound HTTPS and WebSocket | A stable wired connection: dropped connections cost uptime score |
| Uptime | Whenever you like | Always on. Score and routing favour steady endpoints |
| To register (optional at first) | A Solana devnet wallet with a little devnet SOL for fees | 10 devnet USDC to stake |

"Memory for the model" means VRAM on an NVIDIA or AMD GPU, about two thirds of unified memory on an Apple silicon
Mac, or about 60% of RAM on a CPU-only machine. CPU-only nodes work, but they are slow, so they score low on
throughput and get less traffic.

**Models the installer offers.** These are exactly the builds the gateway's catalogue pins
(`api/src/catalog/models.ts`), so `cusp-node init` matches each one to its manifest and your receipts name the
weights you really loaded. Quickstart picks the largest launch model that fits, and `--model` overrides it.

| CUSP model id | Ollama build (pinned GGUF) | Download | Needs | vLLM build | Needs | Served at launch |
|---|---|---|---|---|---|---|
| `qwen/qwen3-8b` | `hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M` | 4.7 GB | 8 GB | `Qwen/Qwen3-8B` bf16 | 22 GB | yes |
| `qwen/qwen3-4b` | `hf.co/unsloth/Qwen3-4B-GGUF:BF16` | 7.5 GB | 11 GB | `Qwen/Qwen3-4B` bf16 | 12 GB | |
| `openai/gpt-oss-20b` | `hf.co/ggml-org/gpt-oss-20b-GGUF:MXFP4` | 11.3 GB | 16 GB | `openai/gpt-oss-20b` mxfp4 | 20 GB | yes |
| `google/gemma-4-26b-a4b-it` | none pinned yet | | | `google/gemma-4-26b-a4b-it` bf16 | 60 GB | yes |

"Served at launch" models are the ones CUSP's own house nodes serve from day one, so buyers already ask for them.
The installer's table is `node/install/src/models.ts`, and a test keeps it in step with the gateway catalogue.

**Any other model.** A chat model outside the catalogue is served under your own name:
`cusp-node models publish <file, or its name in Ollama or LM Studio> --as <handle>/<model>`. The node takes the sha256
of the weights as its fingerprint, loads the model, times a real answer and serves it, however slowly it runs. Buyers
ask for it by its full id, and every receipt carries the fingerprint, which you state and CUSP does not check
([spec section 10](../spec.md)).

**Engines.** Any of Ollama, llama.cpp (`llama-server`), vLLM, SGLang, LM Studio, MLX, or another server with the
standard chat-completions API. On NVIDIA Linux, vLLM is the engine that can reach the `re-executed` tier (below).

## Joining: no listing process

Nobody approves a listing. The rules are published, and the checks are automated.

1. **Connect.** Run the node. Even unregistered, it connects and gets **admission canaries**: ordinary-looking
   test prompts. You see the results with `cusp-node status` and at `GET /v1/node/admission?provider=` before you
   stake anything.
2. **Register.** `cusp-node register` sends one devnet transaction from your provider wallet. It stakes 10 test
   USDC, adds your receipt key and posts an offer for each model you serve. (`register`, `offer` and `settle`
   arrive with the devnet program deploy. Until then, nodes run unregistered.)
3. **Admission.** The verifier checks health, that your models match your offers, streaming with usage, tool calls
   if you claim them, canaries against the model's reference outputs, token-count parity and throughput. If you
   pass, your status becomes `probation` on chain. If you fail, the reasons are public, and you can fix the problem
   and try again.
4. **Probation.** Your score is halved, and the spend routed to you is capped at 20 × your stake per day. Probation
   ends after 7 days, 1,000 organic requests and 5 distinct buyers. Then your status is `active`.

## Earnings

- **You keep your whole posted price.** For each request your node serves, you earn usage × your offer price. The
  buyer pays CUSP's 2% fee and the model developer's 1% share on top of that, plus a royalty of up to 10% if the
  model's developer has claimed the model.
- **Paid through a payment channel.** After each response passes the gateway's checks, the gateway sends your node a
  signed voucher for your new running total (the Solana Foundation payment channels program, unchanged). Your node
  keeps the latest one. `cusp-node settle` cashes it on devnet whenever you like. Settlement is permissionless, so
  you never need CUSP to pay you.
- **What you see:** `cusp-node status` and `cusp-node earnings` show today's requests, the latest voucher, and what
  has been settled. The desktop app shows the same numbers.
- **Failed requests earn nothing.** An empty or failed completion is not billed.

There is no token, no emission and no mining reward. Earnings come from buyers' requests only, and on devnet they
are test USDC.

## What is checked

Every request gets the `signed` tier. Higher tiers depend on your engine and the verifier's results
([spec section 6](../spec.md#6-verification-tiers)):

| Tier | What it proves | What it does not prove |
|---|---|---|
| `signed` | Your node claimed this model and manifest for this exact request and response, and cannot deny it | That the model ran |
| `metered` | Billing matches the visible tokens, counted with the model's own tokenizer | That the tokens came from that model; hidden reasoning |
| `audited` | Canary prompts, which look like real traffic, match the model's reference band over the last 7 days | Any single request; 8-bit quantization; a provider that spots canaries |
| `re-executed` | A secret sample of about 2% of real requests matches the model's weights when re-scored on a reference (vLLM endpoints) | Unsampled requests; fp8 against bf16; 8-bit KV cache; speculative decoding |

Named verifiers run these checks off chain. Solana holds identity, stake, prices, evidence roots and scores, and
moves the money.

## What gets you demoted

**Deterministic faults** are not billed, and they **suspend the endpoint** at once:

- a receipt with a bad signature, or signed by a key that is not registered to you;
- a request or response hash that does not match the bytes the gateway relayed;
- a receipt whose model or manifest does not match your listing (serving a different model or quantization than
  you posted);
- reported usage greater than what was relayed.

**Statistical failures** raise your audit rate and lower your score. These are canaries that drift outside the
model's reference band, token counts that do not match, slow first tokens and low throughput.

Nothing is slashed automatically in this version. Stake exists so that deposit, unbonding and refunds are
exercised, and so that later versions can use it.

**Score** is computed daily per provider and model over 14 days
([spec section 9](../spec.md#9-score)). It combines reliability, verification results, latency and throughput, and
a fault in the last 30 days sets it to zero. Routing prefers higher scores at equal price. CUSP's house nodes yield
traffic to admitted outside providers at equal score and price.

## Keys: back them up

`cusp-node init` creates your keys in `~/.cusp/node` (or `$CUSP_NODE_HOME`):

- `receipt-key.json`, the **receipt key**, which signs receipts and the connection hello, and is registered on chain
  for your provider;
- `authority.json`, the **provider wallet**, which owns your stake and offers and receives your earnings. Pass
  `--provider <pubkey>` to `init` to keep that wallet off the node machine entirely.

Run `cusp-node backup --out <folder>` (or use **Back up node keys** in the desktop app) and keep the copy offline.
If you lose the provider wallet, you lose its stake and earnings. Anyone who copies it controls them.

## Keeping the machine safe

The node runs other people's prompts through your engine. It opens no port, needs no root, and talks only to the
gateway over TLS and to your engine. To keep it that way:

- **Keep the provider wallet elsewhere.** Pass `--provider <pubkey>` to `init`. The receipt key on the machine can sign
  receipts but cannot touch your stake, and you can remove it on chain.
- **Do not expose the engine.** Let it listen on 127.0.0.1 or on a private container network. Ollama, vLLM and
  llama.cpp have no login by default, so anyone who reaches the port gets your GPU for free.
- **Isolate it if the machine does other work.** The [compose files](docker.md) run the node as an ordinary user with
  no Linux capabilities. Without containers, run it under an account that holds nothing else.
- **Keep it current.** `cusp-node update --auto on` installs signed releases daily. Update the engine yourself.
- **Use weights from the catalogue.** They are safetensors or GGUF files with pinned hashes. Do not turn on remote code
  (`--trust-remote-code`) for a model you have not read.

## Commands

| Command | Does |
|---|---|
| `cusp-node quickstart` | The guided setup above (`--yes` takes every default) |
| `cusp-node init` | Create keys, detect the engine, map models to pinned manifests ([node/README.md](../../node/README.md)) |
| `cusp-node models list\|inspect\|add\|publish\|unpublish` | Models on this machine; serve a catalogue build, or any other under your own name |
| `cusp-node start` | Connect to the gateway and serve; local status on `127.0.0.1:7470` |
| `cusp-node status` | Connection, models, requests in flight, today's requests and earnings (`--json`) |
| `cusp-node earnings` | Leg-2 vouchers received |
| `cusp-node register` / `offer` / `settle` | Stake, post prices and settle on devnet (with the program deploy) |
| `cusp-node service install\|uninstall\|start\|stop\|status` | Run at login (launchd on macOS, systemd user unit on Linux) |
| `cusp-node engines` | Engines running here and the catalogue models that fit |
| `cusp-node doctor` | Check the machine, the engine, the service and the gateway connection |
| `cusp-node backup` | Copy your keys to a folder |
