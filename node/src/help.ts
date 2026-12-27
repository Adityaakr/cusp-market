/**
 * Help texts: the overview (`cusp-node help`) and one page per command (`cusp-node <command> --help`). The option
 * blocks are shared by both, so they cannot drift. Asking for help never runs the command.
 */
import { ENGINE_KINDS } from "./engines/types";
import { NODE_VERSION } from "./version";

export interface HelpDefaults {
  api: string;
  statusPort: number;
}

const common = (d: HelpDefaults) => `Common options
  --home DIR          Node directory (default ~/.cusp/node, or $CUSP_NODE_HOME / $CUSP_HOME)
  --api URL           Gateway base URL (default ${d.api}, or $CUSP_API); --gateway is the same
  --json              Machine-readable output (status, earnings, settle, withdraw, checks)
`;

const INIT = (d: HelpDefaults) => `  --engine-url URL    Engine base URL (default: probe Ollama :11434, llama.cpp :8080, vLLM :8000, SGLang :30000, LM Studio :1234);
                      repeat it for replicas of the same engine (one per GPU): requests go to the least busy one
  --engine KIND|URL   ${ENGINE_KINDS.join(" | ")}, or the engine URL
  --provider PUBKEY   Provider authority (your wallet); default: generate authority.json in the node directory
  --authority PATH    Use this Solana keypair file as the provider authority
  --map A=B           Map engine model A to CUSP model B (B = <id>, <id>@<manifestRoot>, or hf:<repo>[:<file>]); repeatable
  --community FILE    Publish the model described in this file (what cusp-node models publish writes)
  --capacity N        Requests served at once (default: the engine's parallel slots, or an estimate)
  --phone             Phone settings (automatic on Android): one request at a time, 4096-token context, and serve
                      only while charging, on Wi-Fi and with the battery under 40 °C (needs Termux:API)
  --status-port N     Local status server on 127.0.0.1 (default ${d.statusPort}; 0 disables)
  --expect REPO       Do not wait for the engine: it will serve this Hugging Face repo (with --engine and --engine-url)
  --context N         Context per stream for the memory math (default 8192); with --expect: the context length the
                      engine is started with
  --verify-weights    Hash each local weights file and check it against the pinned manifest
  --catalogue FILE    Read the model catalogue from a file instead of <api>/v1/models
  --force             Overwrite an existing config (keys are always kept); a running node takes the new one
  --bench             Run the concurrency ramp and set capacity from it
`;

const START = `  --drain-timeout S   On SIGINT/SIGTERM, stop taking requests and wait this long for in-flight ones (default 30);
                      a second signal stops at once
  --health-port N     Serve /metrics (Prometheus), /healthz and /readyz on this machine only (or $CUSP_HEALTH_PORT);
                      CUSP_HEALTH_HOST=0.0.0.0 lets other machines reach them
`;

const PLAN = `  --engine KIND       Engine to launch (default: the configured one, else vllm with a GPU, llama.cpp without)
  --model ID          One catalogue model; --quant LABEL: one build; --all: show every plan's math
  --context N         Context per stream (default 8192); --min-streams N: streams a plan must fit (default 2)
  --gpu NAME:GB       Plan for another machine (repeatable), with --ram GB, --unified (Apple) and --nvlink
`;

const BENCH = `  --slo-ttft MS       TTFT p95 limit (default 2000); --slo-gap MS: worst p95 inter-chunk gap limit (default 150)
  --max N             Most streams to try; --max-tokens N: answer length per request
  --apply             Write the measured capacity to the config; a running node takes it
  --spec URL          Compare a speculative-decoding engine at URL with the plain one (--requests N, default 8)
`;

const PRICES = `  --price-in USDC     Price per 1M input tokens, e.g. 0.05
  --price-out USDC    Price per 1M output tokens, e.g. 0.20
  --price-cached USDC Price per 1M cached input tokens (default: the input price)
`;

const REGISTER = `  --stake USDC        USDC to stake (default: the program's minimum)
  --stake-mint MINT   Stake in cusp (CUSP USDC, the default), circle (Circle USDC) or a mint address the program allows
  --name NAME         Provider name (at most 32 characters)
  --register-models   Also register a served build the program does not know yet, from its pinned manifest
`;

const OFFER = `  --model ID          Only this model (repeatable; default: every model the node serves)
  --close             Close the offer instead of pricing it
`;

const RPC = `  --rpc URL           Solana RPC (default: config rpc, $CUSP_RPC, or the public endpoint of the network CUSP runs on)
`;

const CLUSTER = `  --cluster NAME      Only for tests: localnet-mainnet-binary, a local validator running the mainnet program build
`;

const SETTLE = `  --fee-payer PATH    Keypair that pays the fee (default: the provider authority from init)
  --no-distribute     Settle only; distribute later
`;

const WITHDRAW = `  --to PUBKEY         The wallet to send to (required)
  --amount USDC       How much, e.g. 1.5, or all (default: all)
  --mint PUBKEY       Token mint (default: the gateway's leg-2 mint, else Circle USDC)
`;

const LOGIN = `  --keypair PATH      A Solana keypair file: the node can then register, settle and withdraw
  --pubkey PUBKEY     A wallet address only: the node serves for it, and the wallet signs everything on chain
  --register          With --keypair: register right after (takes the register options too)
`;

export const helpOverview = (d: HelpDefaults): string => `cusp-node ${NODE_VERSION}: run a CUSP provider node

Usage: cusp-node <command> [options]       cusp-node <command> --help shows one command

Commands
  init        Generate keys, detect the local engine and its models, map them to CUSP models
  start       Connect to the gateway and serve requests; changes to the config are taken while it runs
  restart     Restart the running node: requests in flight finish first (a login service is restarted as one)
  status      Show connection, models, in-flight requests, today's requests and earnings
  earnings    Show leg-2 vouchers received from the gateway (--chain: compare with the channel accounts)
  settle      Settle and distribute the latest leg-2 vouchers on Solana (permissionless; you pay the fee)
  withdraw    Send USDC from the provider authority to another wallet (--to PUBKEY [--amount 1.5])
  register    Register this provider on the CUSP program: stake, this node's receipt key, an offer per model
  offer       Re-price (a new offer version) or --close the offers
  stake       add <USDC> | unstake <USDC> (starts unbonding) | withdraw (after unbonding)
  checks      Admission and canary results from the verifier, with what to fix
  login       Use an existing Solana wallet as the provider authority (--keypair PATH, or --pubkey PUBKEY)
  plan        The memory math for this machine: which model and quantization fit, how many streams, and the
              engine launch command with batching, chunked prefill, prefix caching and FlashAttention on
  bench       Concurrency ramp against the engine: sets advertised capacity from measured throughput and gaps
  version     Print the version

${common(d)}
init options
${INIT(d)}
login options
${LOGIN}
plan options
${PLAN}
bench options
${BENCH}
start options
${START}
register and offer options
${PRICES}
register options
${REGISTER}
offer options
${OFFER}
settle options
${SETTLE}
withdraw options
${WITHDRAW}
register, offer, stake, settle, withdraw and --chain options
${RPC}${CLUSTER}`;

const PAGES: Record<string, (d: HelpDefaults) => string> = {
  init: (d) => `init: generate keys, detect the local engine and its models, and map them to CUSP models

Usage: cusp-node init [options]

${INIT(d)}`,
  start: () => `start: connect to the gateway and serve requests until stopped

Usage: cusp-node start [options]

While it runs, changes made by login, init --force, models add and bench --apply are taken without a restart.

${START}`,
  restart: () => `restart: restart the running node

Usage: cusp-node restart

The node stops taking requests, finishes the ones in flight, and connects again. A node that runs as a login service
is restarted through launchd or systemd. If no node is running, it says so and starts nothing.
`,
  status: () => `status: connection, models, in-flight requests, today's requests and earnings

Usage: cusp-node status [--json] [--chain [--rpc URL]]

  --chain             Also read this provider's stake, status and offers from the CUSP program
`,
  earnings: () => `earnings: the leg-2 vouchers this node received from the gateway

Usage: cusp-node earnings [--json] [--chain [--rpc URL]]

  --chain             Compare each voucher with its payment channel account
`,
  settle: () => `settle: settle and distribute the latest leg-2 vouchers on Solana

Usage: cusp-node settle [options]

Sends transactions. Settling is permissionless; the fee payer pays the network fee.

${SETTLE}${RPC}${CLUSTER}`,
  withdraw: () => `withdraw: send USDC from the provider authority to another wallet

Usage: cusp-node withdraw --to <wallet> [options]

Sends a transaction. The node must hold the provider wallet's key; otherwise withdraw from the wallet itself.

${WITHDRAW}${RPC}${CLUSTER}`,
  register: () => `register: register this provider on the CUSP program

Usage: cusp-node register --price-in <USDC> --price-out <USDC> [options]

Stakes USDC, adds this node's receipt key and posts an offer for each model it serves. Steps already on chain are
skipped. With a watch-only wallet (login --pubkey) it prints the transactions unsigned, and your wallet signs them.

${PRICES}${REGISTER}${RPC}`,
  offer: () => `offer: post a new price for the models this node serves, or close the offers

Usage: cusp-node offer --price-in <USDC> --price-out <USDC> [options]
       cusp-node offer --close [--model ID]

${PRICES}${OFFER}${RPC}`,
  stake: () => `stake: change the USDC staked behind this provider

Usage: cusp-node stake add <USDC>        stake more
       cusp-node stake unstake <USDC>    start unbonding
       cusp-node stake withdraw          take out what finished unbonding

${RPC}`,
  checks: () => `checks: admission and canary results from the verifier, with what to fix

Usage: cusp-node checks [--json]
`,
  login: () => `login: use an existing Solana wallet as the provider authority

Usage: cusp-node login --pubkey <wallet>
       cusp-node login --keypair <file> [--register]

The receipt key stays on this node. A running node takes the new wallet at once, and login says so.

${LOGIN}`,
  plan: () => `plan: which model and quantization fit this machine, how many streams, and the engine launch command

Usage: cusp-node plan [options] [--json]

${PLAN}`,
  bench: () => `bench: concurrency ramp against the engine, to set capacity from measured throughput and gaps

Usage: cusp-node bench [options] [--json]

${BENCH}`,
  version: () => `version: print the version

Usage: cusp-node version
`,
};
PAGES.admission = PAGES.checks!;

/** One command's page, or null for a name this CLI does not know. */
export function helpFor(cmd: string, d: HelpDefaults): string | null {
  return Object.hasOwn(PAGES, cmd) ? `cusp-node ${PAGES[cmd]!(d)}\n${common(d)}` : null;
}

/** `--help` or `-h` anywhere before `--`. */
export function wantsHelp(argv: string[]): boolean {
  const end = argv.indexOf("--");
  return (end < 0 ? argv : argv.slice(0, end)).some((a) => a === "--help" || a === "-h");
}
