# Installing cusp-node

```sh
curl -fsSL https://cusp.fi/install.sh | sh
```

The script is `node/install/install.sh` in this repository. Read it before you pipe it to a shell. It is plain
POSIX `sh`.

## What it does

1. Detects the platform: macOS or Linux, x64 or arm64, and WSL. Native Windows shells are refused with a pointer
   to WSL. A Rosetta shell on Apple silicon gets the native arm64 build.
2. Installs `cusp-node` into `~/.cusp/bin`, using one of two methods:
   - **binary** (the default): downloads `cusp-node-<os>-<arch>` and `SHA256SUMS` from the release location and
     checks the release signature and the checksum before installing. The binary is built with `bun build --compile`, so it needs no Node.js.
   - **source** (only with `CUSP_INSTALL_METHOD=source`; not signed): uses Node.js 22+ if you have it, or downloads the official Node.js 22 build into
     `~/.cusp/runtime/node` and checks it against nodejs.org's `SHASUMS256.txt`. Then it fetches this repository at
     `CUSP_REF`, installs the `sdk/` and `node/` dependencies, and writes a small `cusp-node` launcher that runs
     `node/install/bin/run.mjs`.
3. Adds `~/.cusp/bin` to `PATH` in `~/.zshrc`, `~/.bashrc` or `~/.profile` (and fish, if you use it). The line is
   marked `# cusp-node` and is written only once.
4. Runs `cusp-node quickstart`. Under `curl … | sh`, stdin is the script, so quickstart reads your answers from
   the terminal. If there is no terminal (CI, cloud-init), it takes every default.

The installer never uses sudo. The one step that can is Ollama's own Linux installer. Quickstart asks before it
runs that installer, and the installer asks for your password itself.

## Options

Arguments after `sh -s --` go to quickstart:

```sh
curl -fsSL https://cusp.fi/install.sh | sh -s -- --yes --model qwen/qwen3-8b
```

| Quickstart option | Effect |
|---|---|
| `--yes` | Take every default without asking |
| `--api <url>` | The gateway base URL (default: the node's built-in gateway; also `CUSP_API`) |
| `--engine-url <url>` | Use the running engine at this URL: vLLM, Ollama, llama.cpp, SGLang, LM Studio or any server with the standard chat-completions API (also `--engine`, `CUSP_ENGINE_URL`) |
| `--model-path <path>` | Serve this GGUF file: its header is read, and it is imported into Ollama with no download: a build the catalogue lists as itself, any other under your own name (`--as`). A model folder (MLX or Hugging Face format) is checked and told how to serve. `~` is expanded (also `CUSP_MODEL_PATH`) |
| `--model <id>` | CUSP model id to serve, e.g. `qwen/qwen3-8b` (with a non-Ollama engine, maps its model to this id) |
| `--as <handle>/<model>` | The name to publish a model outside the catalogue under |
| `--provider <address>` | Link your wallet by address, so its key never touches this machine (also `CUSP_PROVIDER`) |
| `--no-ollama` | Never offer to install Ollama |
| `--no-service` | Do not install a login service; run in the foreground |
| `--register` / `--no-register` | Register (stake) without asking, or skip registering. Without either, `--yes` skips it |
| `--wait <secs>` | How long to wait for the gateway to see the node (default 90) |
| `--dry-run` | Change nothing: detect, choose, and list the commands a real run would run |
| `--json` | Print the result as one JSON object on stdout; progress goes to stderr |

### Models already on this machine

Before it offers a download, quickstart looks for models you already have: Ollama's list (or its folder when it is
not running), LM Studio, GGUF files in the Hugging Face cache and `~/models`, MLX models, and the engines running on
the usual ports. It only reads lists, folders and file headers: nothing is started or loaded. Each model is matched
to the catalogue by family and size and keeps the quantization it really has. A model whose quantization is one of
the catalogue's builds is offered first, with no download. Any other chat model can be published under your own
name. A catalogue model served this way still passes admission before buyers' traffic reaches it.

When the model already here is an older one the models research no longer picks (Qwen3 8B, for example), it is marked
legacy, and the catalogue's pick for this machine's memory is listed beside it with its download size and index score
(on a 16 GB Mac: Qwen3.5 9B). Serving what is already here stays the default, with no download; an unattended run
(`--yes`) serves it and prints the better pick with the command to switch. Ollama's cloud models (`glm-5.2:cloud`,
`gpt-oss:120b-cloud`) run on someone else's servers, so they are never listed or offered, and `models publish` refuses
them. A model named uncensored or abliterated can be published, with a warning: it goes out under your own name.

```sh
cusp-node models catalog                   # what to serve on this machine, then every model that fits
cusp-node models info <model>              # one catalogue model: fit here and why, speed, scores, engines, licence
cusp-node models list                      # what is on this machine, servable or not
cusp-node models inspect ~/models/x.gguf   # format, family, size and quantization from the file header
cusp-node models add ~/models/x.gguf       # serve a catalogue build from this node (imports it into the node's Ollama)
cusp-node models publish ~/models/y.gguf --as <handle>/<model>   # serve any other model under your own name
```

In the interactive quickstart, "Use a model file or folder I point to" takes a path or the URL of a running server.

| Installer environment | Effect |
|---|---|
| `CUSP_INSTALL_METHOD` | `binary`, `source` or `auto` (the default: the signed binary; source only when you ask for it) |
| `CUSP_DOWNLOAD_BASE` | Where binaries and `SHA256SUMS` live |
| `CUSP_VERSION` | Release tag (default `latest`) |
| `CUSP_REPO`, `CUSP_REF` | Source repository and ref for the source method (default this repo, `main`) |
| `CUSP_ROOT` | Install root (default `~/.cusp`) |
| `CUSP_NO_QUICKSTART=1` | Install only |
| `CUSP_NO_MODIFY_PATH=1` | Leave shell startup files alone |

## Where things are

| Path | What |
|---|---|
| `~/.cusp/bin/cusp-node` | The node |
| `~/.cusp/node/` (`$CUSP_NODE_HOME`) | `config.json`, `receipt-key.json`, `authority.json`, `state.json`, `vouchers.json`, `logs/node.log` |
| `~/Library/LaunchAgents/network.cusp.node.plist` | macOS login service |
| `~/.config/systemd/user/cusp-node.service` | Linux login service (`systemctl --user status cusp-node`) |

## Updating

Run the installer again. It replaces the binary or the source checkout and leaves `~/.cusp/node` (your keys)
alone. Then run `cusp-node restart`: requests in flight finish first, then the new version starts.

## Changing the setup while the node runs

A running node watches its `config.json`. `cusp-node login`, `init --force`, `models add` and `bench --apply` write that
file, wait for the node to take it, and print what happened: requests in flight finish, then the node connects again with
the new wallet, models or capacity. Nothing needs a manual restart. A file the node cannot use is refused: the node keeps
serving with its old settings and the command says why.

| Printed | Meaning |
|---|---|
| `the running node … took the new settings: connected as provider …` | Done |
| `… could not use the new config and still runs on the previous one: …` | Fix what it names; the node keeps serving meanwhile |
| `… still uses the old settings: it reads them only when it starts` | The node was started by 0.1.3 or older. Run the command it prints |

`cusp-node restart` restarts the node by hand. When a login service runs it, launchd or systemd does the restart.

## Uninstalling

```sh
cusp-node service uninstall
cusp-node backup --out ~/cusp-node-backup   # keep your keys first
rm -r ~/.cusp
```

Then delete the `# cusp-node` line from your shell startup file. If quickstart installed Ollama, Ollama is still
installed. Remove it the way its installer describes.

## Windows

Install WSL2 (`wsl --install` in PowerShell), open Ubuntu, and run the installer there. Ollama for Windows can
serve the node from the Windows side: start it with `OLLAMA_HOST=0.0.0.0`, then run
`cusp-node quickstart --engine http://$(hostname).local:11434` inside WSL. Alternatively, use Docker Desktop with the
[compose files](docker.md).

## Troubleshooting

| Symptom | Check |
|---|---|
| `could not download a signed … release` | The release location did not answer. Try again, or build from source with `CUSP_INSTALL_METHOD=source` (about 300 MB and a minute) |
| `checksum mismatch` | The download was corrupted or tampered with. The installer stops and installs nothing |
| Quickstart says the gateway does not see the node | `cusp-node doctor`, then `~/.cusp/node/logs/node.log`. Outbound WebSockets must be allowed |
| `systemctl --user` errors on a server | Run `sudo loginctl enable-linger $USER` so user services run without a login |
| WSL has no systemd | Add `[boot] systemd=true` to `/etc/wsl.conf` and restart WSL, or run `cusp-node start` in `tmux` |
| Model too large | `cusp-node quickstart --model qwen/qwen3-8b`, the smallest pinned build (table in [README.md](README.md)) |
| `init` says no local model maps | The engine serves a build the catalogue does not pin. Publish it under your own name with `cusp-node models publish`, pull a pinned build, or map it with `--map` ([node/README.md](../../node/README.md)) |

## Updating

```sh
cusp-node update --check      # is there a newer release?
cusp-node update              # install it
cusp-node update --auto on    # check every day (launchd job or systemd user timer); --auto off removes it
```

`update` reads the release's `VERSION`, downloads the binary for this machine and refuses it unless its SHA-256
matches `SHA256SUMS`. It runs the new binary once to check the version it reports, swaps it in with a rename
(keeping `~/.cusp/bin/cusp-node.old`) and restarts the login service. Stopping the service drains first: the node
takes no new requests and finishes the ones in flight (30 s by default; launchd and systemd wait 45 s before
they stop it by force). `--version X` installs a specific release, also an older one, to roll back. Installs from
source update by running the installer again.

## How downloads are checked

Every release carries `SHA256SUMS`, and the installer and `cusp-node update` refuse a binary whose SHA-256 does not
match it. Signed releases also carry `SHA256SUMS.sig`, an Ed25519 signature by the CUSP release key:

- `cusp-node update` always checks it (Node's built-in crypto) and refuses unsigned or wrongly signed releases.
  This covers the daily automatic update.
- `cusp-node update` also checks `VERSION` against the signed `SHA256SUMS`, so a server cannot pass an old release
  off as a new one.
- `install.sh` checks it with OpenSSL 3, or with the `perl` that macOS and most Linux systems ship. With neither it
  stops. `CUSP_ALLOW_UNVERIFIED=1` installs anyway, on HTTPS and the checksum alone.
- Downloads use HTTPS only. The source method is not signed, so the installer never picks it by itself.
- The release key's public half is pinned in `install.sh` and `node/install/src/update.ts`
  (`BUILTIN_RELEASE_PUBKEY`):

  ```
  -----BEGIN PUBLIC KEY-----
  MCowBQYDK2VwAyEAI+tKRv42UttI1le1r0clCDIGKYc/BajXfytrb2OK/Hg=
  -----END PUBLIC KEY-----
  ```

  Maintainers sign a build with `sh node/install/sign-release.sh node/install/dist <key.pem>`; the private key never
  enters this repository. To check a download by hand:
  `openssl pkeyutl -verify -pubin -inkey release.pub -rawin -in SHA256SUMS -sigfile <(openssl base64 -d -A -in SHA256SUMS.sig)`
  then `shasum -a 256 -c SHA256SUMS --ignore-missing`.
