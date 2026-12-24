---
name: cusp-provider
description: Set up a CUSP provider node end to end on this machine or a rented cloud GPU - install the signed cusp-node, find models already on the machine, link the owner's Solana wallet by address only, start the node and check admission. Never handles keys or seed phrases; asks before any download, cloud spend or stake. Use when asked to set up, run or troubleshoot a CUSP provider node.
---

# CUSP for agents: set up a provider node

You are a coding agent. A person (the owner) wants their machine, or a GPU they rent, to serve open models on CUSP and earn the price they post per request. This guide takes you from nothing to a connected, checked node. Every command is non-interactive; most print one JSON object with `--json`. Each step says what to run, what success looks like, how to verify it, and what to do on failure.

Guide for cusp-node 0.1.5 or later. Also served at https://cusp.fi/provider.md and as an Agent Skill at https://cusp.fi/skills/cusp-provider/SKILL.md.

## Safety contract

You must keep all of these. If a step would break one, stop and ask the owner.

1. **No keys.** Never ask for, read, print, copy or store a private key, seed phrase or keypair file. The owner's wallet is linked by its public address only (`--provider <ADDRESS>`). Do not open the key files in `~/.cusp/node/`. Do not ask for cloud API keys in the chat: the owner sets them in their own shell.
2. **Ask before spending or installing.** Get an explicit "yes" in this conversation before each of: installing Ollama, downloading a model (give the size), renting a cloud GPU (give the price per hour), staking or any on-chain transaction (give the amount).
3. **No staking on your own.** Never run `cusp-node register`, `cusp-node stake ...` or `cusp-node login --register` without a yes to that exact amount. `quickstart --yes` never stakes; always pass `--no-register` to it.
4. **Plan first.** Run the dry run (step 3) and show the owner the plan before the real run.
5. **Never weaken checks.** Do not set `CUSP_ALLOW_UNVERIFIED=1` or skip a signature check. If one fails, stop and report it.

## Conventions

`$N` below stands for `~/.cusp/bin/cusp-node`. Write the full path in every command: shell variables do not carry over between your tool calls, and `~/.cusp/bin` is not on `PATH` until the owner opens a new shell.

Exit codes: `0` success. `1` failed (the message says why). `2` bad input (an option, address or path). `3` set up but CUSP cannot see the node yet. `cusp-node doctor` exits `1` when any check fails; read its `checks`.

## Step 0. Ask the owner

- Their **Solana wallet address** (base58, 32 to 44 characters). It receives earnings and holds any stake. You never create or hold it.
- **Where to run:** this machine, a model file they point to, an inference server already running (its URL), or a rented cloud GPU (step 7).

Verify: the address matches `^[1-9A-HJ-NP-Za-km-z]{32,44}$`. If they paste words or a number array, that is a seed phrase or key: do not use it, tell them, and ask for the address.

## Step 1. Install

```sh
curl -fsSL https://cusp.fi/install.sh | CUSP_NO_QUICKSTART=1 CUSP_NO_MODIFY_PATH=1 sh
$N version
```

Success: exit 0, the installer prints `checksum and signature verified`, and `version` prints 0.1.5 or later (an older node: `$N update`). It installs into `~/.cusp` only (no sudo). `CUSP_NO_MODIFY_PATH=1` leaves the owner's shell startup files alone, so the installer warns that `~/.cusp/bin` is not on `PATH`: expected, keep using `$N`. Without it, the installer adds one marked line (`# cusp-node`) to the shell startup file.

On failure: see the error table. Native Windows is not supported; use WSL.

## Step 2. Inspect the machine (read-only)

```sh
$N doctor --json         # {"ok":bool,"checks":[{"ok":bool,"check":"..."}]}: hardware, engines, service, node (and the gateway once a node is set up)
$N models list --json    # [{name, source, quantization, sizeGiB, model:{id,label}|null, servable, publishable, fits, note}]
$N engines --json        # hardware, running engines, local models, catalogue models that fit
```

Nothing here starts an engine or loads a model. Memory is rounded differently from command to command (GB in the summaries, MiB in `engines --json`); quote the `engines --json` hardware figure. On a fresh machine `doctor` exits 1 with `"ok": false` because no engine, service or node exists yet: expected before step 4. Pick the source:

- A local model with `"servable": true` and `"fits": true`: served with no download. Prefer it.
- A file or folder the owner names: `$N models inspect <path> --json`.
- A local model with `"publishable": true`: not a catalogue build, but it can be served under the owner's own name, however slowly (step 4b).
- A running server: pass its URL as `--engine-url`.
- Otherwise quickstart downloads the catalogue build that fits (it tells you the size in step 3).

`"servable": false` with `"publishable": false` means it cannot be served (an embedding model, for example); the `note` says why.

## Step 3. Plan (dry run, changes nothing)

```sh
$N quickstart --dry-run --yes --json --no-register --provider <ADDRESS> [--model-path <file> | --engine-url <url> | --model <id>]
```

Success: exit 0, stdout is one JSON object: `planned` (commands a real run would run, in order), `model` (`{"id", "fromMachine"}`; `fromMachine: false` means a download), `engine`, `local`, `"dryRun": true`. Progress text is on stderr and describes the steps a real run would take; in cusp-node 0.1.3 it says `pulling …` and `is ready` for a model it would download, but a dry run downloads nothing: trust `dryRun` and `planned`. In `planned`, `cusp-node service install` installs the login service and starts the node.

The download size: the `catalog` entry of `engines --json` whose `id` equals `model.id` (`downloadGiB`).

Tell the owner, in plain words: the model, whether Ollama gets installed, whether a download happens and how big, and that the node runs as a login service that dials out to CUSP (no open port). Ask for a yes to each item that needs one under rule 2 (installing Ollama and downloading are separate questions). A yes to setup is not a yes to staking.

## Step 4. Set up and start

```sh
$N quickstart --yes --json --no-register --provider <ADDRESS> [same source flag as step 3]
```

Success: exit 0 and `"connected": true`. It does exactly what the plan said: maybe installs Ollama and pulls the model, runs `init` (this node's receipt key, the wallet linked by address, the model mapped to its catalogue build), installs the login service and waits up to 90 seconds for CUSP to see the node.

Verify:

```sh
$N status --json    # state.link.phase is "connected"; state.models lists the served model
```

Exit 3: the node is set up but not seen yet. Wait 30 seconds and run `status --json` again; if it is still not connected, read `~/.cusp/node/logs/node.log` and use the error table.

## Step 4b. Publish a model outside the catalogue (optional)

Any chat model that runs on the machine can be served under the owner's own name. Ask the owner for the name (`<handle>/<model>`, lowercase) and tell them the model will be public under it, and that Ollama keeps its own copy of a file (as large as the file).

```sh
$N models publish <file, or its name in Ollama or LM Studio> --as <handle>/<model> --dry-run
$N models publish <the same> --as <handle>/<model> --yes --json
```

Success: exit 0 and one JSON object with `id`, `fingerprint` (sha256 of the weights) and the measured speed. It hashes the file, loads the model and times a real answer, so a large model takes minutes. The node then takes one request at a time. With no node set up yet, use `$N quickstart ... --model-path <file> --as <handle>/<model>` in steps 3 and 4 instead.

Exit 1 with `it does not run on this machine`: report the reason and the smaller quantization it suggests. `/v1/models` lists it, as a community model, once it has a price (step 6; on a registered provider: `$N offer --model <handle>/<model> --price-in <n> --price-out <n>`). It gets no canary prompts, so step 5 has nothing to show for it. To take it off: `$N models unpublish <handle>/<model>`.

## Step 5. Admission checks

```sh
$N checks --json    # [] until checks have run; then [{model, passed, checks:[{name, ok, detail}]}]
```

Admission runs after the node connects (health, model list, streaming, tool calls, canary prompts, token counts) and can take several minutes. An empty array means not yet: check again later. Report each failed check with its `detail`. An unregistered node gets canaries only, so the owner sees results before staking.

## Step 6. Staking (optional; only with the owner's explicit yes)

Explain first: registering stakes **10 USDC** (the program minimum; more with `--stake <USDC>`) from the owner's wallet into the CUSP program, registers this node's receipt key and posts a price per model, in USDC per 1M tokens (for example `--price-in 0.05 --price-out 0.20`). A registered node receives buyers' traffic; new providers start on probation. Unstaking starts an unbonding period (7 days by default) before the USDC can be withdrawn. Report the network and currency the CLI prints.

The wallet is linked by address, so this machine cannot sign for it. After a yes:

```sh
$N register --name "<name>" --price-in 0.05 --price-out 0.20 --json
```

It sends nothing: it prints the transactions unsigned, for the owner's wallet to sign and send. Alternatively the owner runs `cusp-node login --keypair <their keypair file> --register --stake 10` themselves. Do not run that for them and do not touch the file. Skipping staking is fine; the node stays connected for admission checks.

## Step 7. Cloud GPU instead (costs money)

```sh
$N cloud gpus                                                      # GPUs that fit each model, price per hour
$N cloud up --provider <p> --gpu <g> --wallet <ADDRESS> --dry-run   # prints what would be sent; contacts nobody
```

Providers: `runpod`, `vast`, `lambda`, `modal`, `aws`, `gcp`, `akash`, `ionet`. Ask which provider, which GPU and the most they will pay per hour. Ask the owner to set the provider's credential in their own shell (`$N cloud --help` names each, for example `RUNPOD_API_KEY`). Show the dry run, get a yes, then:

```sh
$N cloud up --provider <p> --gpu <g> --wallet <ADDRESS> --max-price <USD per hour> --yes
$N cloud list     # verify: the node is listed and running
```

`$N cloud down <name>` stops it and stops the billing.

## Step 8. Report to the owner

- Dashboard: `https://cusp.fi/app/provider?provider=<ADDRESS>` (nodes, checks, earnings).
- Leaderboard: `https://cusp.fi/app/leaderboard`
- What you ran, the model served and whether it came from the machine, the admission result, and whether the node is staked.
- Ask the owner to back up the node directory themselves: `cusp-node backup --out <folder>`. You do not read or copy it.

## Errors

Match the text the command printed.

| Error text (start) | Meaning | Do this |
|---|---|---|
| `--provider must be a wallet address` | Not an address | Ask for the public address again. Never accept a seed phrase or key |
| `SHA256SUMS signature does not match the release key` | The download is not the signed release | Stop. Report it. Do not retry with checks off |
| `cannot check the release signature here` | No openssl 3 or perl | Ask the owner to install openssl 3, then rerun step 1 |
| `Native Windows is not supported yet` | Windows shell | Install WSL (`wsl --install`) and run everything inside Ubuntu |
| `No engine found and --no-ollama was given` | No engine, Ollama not allowed | Drop `--no-ollama` (ask first), or pass `--engine-url` |
| `no engine on the default ports` (doctor) | Normal before setup | Continue: quickstart sets up the engine in step 4 |
| `nothing answers at` | No server at that URL | Check the URL and that the server is running, then rerun |
| `This machine has` ... `the smallest catalogue build needs` | Too little memory | Use `--engine-url` to a bigger machine, or a cloud GPU (step 7) |
| `has no Ollama build in the catalogue (vLLM only)` | That model needs vLLM | Choose another model, or a cloud GPU |
| `does not exist` / `is not readable by this user` | Bad `--model-path` | Ask the owner for the right path |
| `is not a GGUF file` / `has no config.json and no .gguf file` | Not a model | Ask for a `.gguf` file or a model folder |
| `holds N GGUF files; point at one of them` | Folder with several files | Pick one with the owner, pass its full path |
| `is part N of a split GGUF` | Not the first part | Pass the `-00001-of-` file |
| `it does not run on this machine` / `it cannot run here` | The engine could not load the file or answer with it | Try the smaller quantization the message names |
| `is neither a file nor a model found on this machine` | Wrong path or name | `models list --json`, then use a `name` or `path` from it |
| `Ollama does not list` | The model vanished from Ollama | Run `ollama list`, then rerun step 3 |
| `no local model maps to a CUSP model` | The engine serves nothing listed | Publish it (step 4b), or use `--model <id>` |
| `the gateway does not see this node after` | Exit 3 | `status --json`, then `~/.cusp/node/logs/node.log`; check outbound HTTPS is allowed |
| `checks` shows a failed canary or token-count check | Wrong model or chat template | Serve the catalogue build (`--model <id>`) |
| The login service did not install | No launchd or systemd user session | `nohup $N start >> ~/.cusp/node/logs/node.log 2>&1 &` |
| `status` or the dashboard shows an earlier wallet or engine | The node was started by cusp-node 0.1.3 or older, which reads its settings only when it starts | `$N restart` |
| Connected, no paid traffic | Not registered, or on probation | Step 6, or wait out probation |

## Stop or uninstall

```sh
$N service stop        # stop serving; in-flight requests drain first
$N service uninstall   # remove the login service
```

Removing `~/.cusp` deletes this node's receipt key: ask the owner first, and have them run `cusp-node backup --out <folder>` before. If they staked, they unstake from their wallet (`cusp-node stake unstake <USDC>`, then `cusp-node stake withdraw` after unbonding). Ollama, if quickstart installed it, stays installed.

## Reference

| Command | Use |
|---|---|
| `quickstart --yes --json --no-register --provider <A>` | Set up and start, unattended |
| `quickstart --dry-run ...` | The same, changing nothing |
| `--model-path <file>`, `--engine-url <url>`, `--model <id>` | Choose the source (env `CUSP_MODEL_PATH`, `CUSP_ENGINE_URL`) |
| `CUSP_PROVIDER=<A>` | Same as `--provider` |
| `models list --json`, `models inspect <path> --json` | What is on the machine; what a file is |
| `models add <path>` | Serve another GGUF file of a catalogue build from a running node |
| `models publish <path or name> --as <handle>/<model>`, `models unpublish <id>` | Serve any other model under the owner's own name; take it off |
| `doctor --json`, `status --json`, `checks --json` | Health, connection, admission |
| `restart` | Restart the node: in-flight requests finish first, exit 0 once it is connected again |
| `service stop`, `service start`, `service uninstall` | The login service |
| `<command> --help` | What a command does and its options; runs nothing |

A running node takes changes by itself: `login --pubkey`, `init --force`, `models add`, `models publish`, `register`, `offer` and `stake` print whether the node applied them, restarted, or what to run. A registration the owner signs elsewhere reaches a connected node without a restart.

Run a node, for people: https://cusp.fi/docs/run-a-node. All of CUSP for agents: https://cusp.fi/llms.txt
