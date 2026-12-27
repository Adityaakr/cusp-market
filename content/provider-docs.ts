/**
 * Docs for people who run a node: setting one up, and prices, probation and payouts. Listed in content/docs.ts.
 * Facts come from docs/spec.md (sections 5, 7, 8 and 9), node/README.md and the verifier's admission suite.
 */
import { apiBase } from "@/lib/site";
import type { Doc } from "./docs";

export const providerDocs: Doc[] = [
  {
    slug: "run-a-node",
    nav: "Run a node",
    title: "Run a node",
    description: "From a Mac, a GPU or a model you already run to a node that earns, in four steps.",
    blocks: [
      {
        p: "`cusp-node` puts an inference engine on CUSP. It dials out over one WebSocket, so you need no open port, domain or tunnel. It signs a receipt for each request and keeps the vouchers you are paid with. To see what a node could earn first, open [For providers](/providers).",
      },
      { h: "Before you start" },
      {
        table: {
          head: ["You need", "Details"],
          rows: [
            ["A machine", "An Apple silicon Mac with 16 GB, an NVIDIA GPU with 8 GB of VRAM, or a rented cloud GPU"],
            ["A Solana wallet", "Its public address only. Its key never goes on the node"],
            ["10 USDC and a little SOL", "Only when you register: the minimum stake, and network fees. Setting up and connecting are free"],
          ],
        },
      },
      { h: "1. Install" },
      { code: "curl -fsSL https://cusp.fi/install.sh | sh", lang: "sh", title: "macOS, Linux, or Windows through WSL" },
      {
        p: "This installs into `~/.cusp` with no sudo, then runs `cusp-node quickstart`. Quickstart looks for a model you already have. A build the catalogue lists is served as it is, and any other chat model can be published under your own name. With no model on the machine, it offers to install an engine and download the largest one that fits. Then it connects and waits until CUSP sees the node.",
      },
      { h: "Which model" },
      {
        p: "[Models you can serve](/providers/models) lists every pinned build, from models made for Android phones to data-centre models, with what each needs, how fast it runs and whether it fits a machine or phone you describe. On the machine itself, `models catalog` first names what to serve for each role (general, coding, reasoning, fast, vision, translation) with the command, then lists the models that fit:",
      },
      {
        code: `cusp-node models catalog              # what to serve here, then the models that fit
cusp-node models catalog --all        # also the ones too big for this machine
cusp-node models info qwen/qwen3.5-9b # one model in full: fit, speed, scores, engines, licence
cusp-node quickstart --model <id>     # serve one`,
        lang: "sh",
      },
      { h: "On an Android phone" },
      {
        p: "A phone with 6 GB of RAM or more can serve the models made for phones, in [Termux](https://termux.dev). The installer sees the phone and offers phone models only. The node serves one request at a time with a 4096-token context, and only while the phone is charging, on Wi-Fi and below 40 °C. It reads that through Termux:API, so install the Termux:API app as well. There is no signed Android build yet, so it installs from source:",
      },
      {
        code: `pkg install nodejs-lts git termux-api
curl -fsSL https://cusp.fi/install.sh | CUSP_INSTALL_METHOD=source sh`,
        lang: "sh",
        title: "Termux",
      },
      {
        table: {
          head: ["Instead of the installer", "Use"],
          rows: [
            ["Your coding agent", "Give it the line on [the agents page](/agents/node)"],
            ["A rented GPU", "`cusp-node cloud up`, or pick a host in [the app](/app/provider)"],
            ["Docker", "`sh node/docker/up.sh` from a clone of the repository"],
            ["A model file", "`cusp-node quickstart --model-path <file>`"],
            ["A server you already run", "`cusp-node init`, below"],
          ],
        },
      },
      { h: "2. Link your wallet" },
      { code: "cusp-node login --pubkey <your wallet address>", lang: "sh" },
      { p: "Your wallet is the provider: it holds the stake and receives the earnings. The node has its own receipt key, stored in `~/.cusp/node/`, which only signs receipts and connections." },
      { note: "If the node was already running, restart it: `cusp-node service stop`, then `cusp-node service start`. Until then it stays connected under the old address, and your console shows no provider." },
      { h: "3. Check it" },
      {
        code: `cusp-node status   # connection, models, today's requests
cusp-node checks   # admission results, and what to fix
cusp-node doctor   # this machine, engine, service, gateway`,
        lang: "sh",
      },
      { p: "The same results are in [your console](/app/provider), under Nodes. A node that has not registered can stay connected, but gets no buyers’ traffic." },
      { h: "4. Register and set prices" },
      {
        code: `cusp-node register --name <your name> \\
  --price-in 0.05 --price-out 0.20`,
        lang: "sh",
        title: "Example prices, USDC per 1M tokens",
      },
      {
        p: "This stakes 10 USDC (more with `--stake`), registers the node's receipt key and posts an offer for each model it serves. Because your wallet is linked by address, the node prints the transactions for your wallet to sign. Admission runs next, then probation: see [Prices and payouts](/docs/provider-payouts).",
      },
      { h: "Use an engine you already run" },
      {
        code: `cusp-node init --api ${apiBase}
cusp-node start`,
        lang: "sh",
      },
      { p: "`init` finds the engine on its usual port and matches each model to the catalogue. For another address, add `--engine <kind> --engine-url <url>`." },
      {
        table: {
          head: ["Engine", "Found at", "Matched by"],
          rows: [
            ["vLLM", ":8000", "Hugging Face repo"],
            ["Ollama 0.5+", ":11434", "`hf.co/<repo>:<quant>` names, or `--map`"],
            ["llama.cpp `llama-server`", ":8080", "Weights file name"],
            ["SGLang", ":30000", "Hugging Face repo"],
            ["LM Studio", ":1234", "`--map`"],
            ["MLX `mlx_lm.server`", "`--engine mlx`", "`--map <name>=hf:<repo>`"],
          ],
        },
      },
      { p: "A model that matches nothing is not announced by `init`. A different quantization is a different build, so a Q3 file never passes as Q4. Publish such a model under your own name instead." },
      { h: "Publish any model you run" },
      { p: "A model does not have to be in the catalogue. If it runs on your machine, even slowly, you can serve it under your own name, as `<your handle>/<model>`." },
      {
        code: `cusp-node models list
cusp-node models publish ~/models/my-model.gguf --as <handle>/<model>`,
        lang: "sh",
        title: "A file, or a model's name in Ollama or LM Studio",
      },
      { p: "This takes the sha256 of the weights as the model's fingerprint, loads the model, times a real answer and adds the model to your node. If it cannot run here, you get the engine's reason and a smaller quantization to try. The node then takes one request at a time, so the machine stays usable. Set its price with `cusp-node offer`, or in [the app](/app/provider)." },
      {
        ul: [
          "Buyers ask for it by its full id. `cusp/auto` never picks it, and no other model answers in its place.",
          "It is listed under Community models with your handle, your price and its measured speed. Slow models get a longer time limit.",
          "Every receipt carries the fingerprint. You state what the file is; CUSP does not check it.",
          "A request that fails is not charged, and earns nothing.",
          "The first price for a file also creates its entry on chain, which costs about 0.01 SOL in rent.",
          "`cusp-node models unpublish <handle>/<model>` takes it off again.",
        ],
      },
      { h: "Troubleshooting" },
      {
        table: {
          head: ["What you see", "What to do"],
          rows: [
            ["`init` finds no engine", "Start the engine first, or point at it: `--engine <kind> --engine-url http://127.0.0.1:<port>`"],
            ["A model is not announced", "It matched no catalogue build. Publish it under your own name with `cusp-node models publish <name>`, or map it with `--map <engine-model>=<cusp-id>` if it is one"],
            ["The console says there is no provider at your address", "The node is connected under another address. Run `cusp-node login --pubkey <address>`: a running node moves to it within seconds. Before 0.1.4, update first with `cusp-node update`"],
            ["The node never connects", "Run `cusp-node status`. It needs outbound HTTPS (port 443) and nothing inbound"],
            ["Connected, but no paid traffic", "Register with an offer for each model, then check admission. After that, price and score decide your share"],
            ["Requests fail with `model_not_loaded`", "The engine answered 404 for the model. Load it in the engine; requests go to other nodes meanwhile"],
            ["Anything else", "`cusp-node doctor` checks everything in one pass"],
          ],
        },
      },
    ],
  },
  {
    slug: "provider-payouts",
    nav: "Prices and payouts",
    title: "Prices, probation and payouts",
    description: "How you set a price, how traffic reaches you, and how earnings get to your wallet.",
    blocks: [
      { h: "Your price is yours" },
      { p: "You post a price per 1M input and output tokens on chain, and you receive all of it. Buyers pay 3% on top: 2% to CUSP and 1% to the model's developer, plus any royalty a claimed model sets." },
      { code: "you earn = input tokens × your input price + output tokens × your output price", lang: "text" },
      {
        code: `cusp-node offer --price-in 0.05 --price-out 0.18
cusp-node offer --model qwen/qwen3-8b --close`,
        lang: "sh",
        title: "Change a price, or stop offering a model",
      },
      { p: "Each change is a new version of your offer, and CUSP bills at the version posted on chain. `--price-cached` sets a separate price for cached input; without it, cached input costs the same as input. Compare live prices on [For providers](/providers#offers)." },
      { h: "Admission" },
      { p: "CUSP checks each model you serve. Canary prompts start once the node connects, so you can see results before you stake. To pass, the model also needs a posted price. The checks are automatic and the results are public." },
      {
        ul: [
          "The node is connected, and the model is a build the catalogue lists.",
          "Streaming and non-streaming answers arrive with correct receipts.",
          "Twelve canary prompts match the reference model's answers.",
          "Token counts match a recount with the model's own tokenizer.",
          "Tool calls and JSON mode work, if you say you support them.",
          "The node answers as many requests at once as it says it can.",
        ],
      },
      { p: "A failed check says what to fix. Admission runs again when the node reconnects. A model you publish under your own name has no reference to compare with, so it gets no canary prompts and its tier stays `signed`." },
      { h: "Probation" },
      { p: "New providers get paid traffic at half score. Probation ends after 7 days, 1,000 requests and 5 different buyers." },
      { h: "What decides your traffic" },
      { p: "Default routing draws a provider at random, weighted by score and by the square of how close its price is to the cheapest. The square makes price count for more than score. The score covers the last 14 days:" },
      {
        table: {
          head: ["Part", "What it measures"],
          rows: [
            ["Reliability", "How often requests and canaries get an answer"],
            ["Checks", "Canaries that match the model, and token counts that match the recount"],
            ["First token", "Your slow-end time to first token against the median for the model"],
            ["Value", "Good answers per dollar against the median for the model"],
          ],
        },
      },
      { p: "A bad signature, a hash that does not match, or usage above what was sent suspends the endpoint, and that answer is not paid." },
      { h: "Getting paid" },
      { p: "CUSP opens a payment channel to you and funds it. After each answer that passes its receipt checks, you get a signed voucher for your new running total. The latest voucher replaces the one before, so you only ever settle one." },
      {
        code: `cusp-node earnings                            # credited and not yet settled
cusp-node settle --fee-payer <keypair file>   # pay out to your wallet`,
        lang: "sh",
      },
      { p: "Settling pays the provider wallet directly, whenever you like. The fee payer is any small keypair with some SOL for the network fee; it never receives the earnings. If the node made its own wallet instead of linking yours, leave `--fee-payer` out and move the money with `cusp-node withdraw --to <address>`." },
      { p: "Failed and empty answers earn nothing. [Earnings](/app/provider/earnings) shows today, the last 7 days, what is unsettled and what was withheld." },
      { h: "Invite another provider" },
      { p: "Your invite link is on [Referrals](/app/provider/referrals). When a provider you invited has finished probation and served 1,000,000 checked tokens to independent buyers, you get 1% of what it earns from then on, for 180 days. It is paid daily in USDC to your provider wallet out of CUSP's 2% fee, so it takes nothing from the other provider. That provider gets 0.5% of its own earnings back for its first 30 days after probation. That page shows the current numbers." },
      { p: "Purchases by either of you, by anyone sharing your wallet, network or source of funds, or with free credits do not count. Refunded or flagged work is taken back from later payouts." },
      { h: "Leaving" },
      {
        code: `cusp-node service stop                        # finish current requests, take no more
cusp-node settle --fee-payer <keypair file>   # collect what you are owed
cusp-node stake unstake 10                    # start the 7-day wait
cusp-node stake withdraw                      # after 7 days`,
        lang: "sh",
      },
      { p: "With a linked wallet, the two stake commands print a transaction for your wallet to sign. Back up the node's keys with `cusp-node backup --out <folder>` before you delete `~/.cusp`." },
    ],
  },
];
