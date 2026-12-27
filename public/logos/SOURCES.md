# Logo sources

Official logo artwork downloaded from each organisation's own website or press kit on
2026-12-11. The logos are shown for identification only. None of these organisations
is a CUSP partner, customer or endorser, and the site does not say otherwise.

Changes made to the files: `width`/`height="100%"`, `class` and `aria-hidden` attributes
were removed, and an `xmlns` was added where the logo was inline markup. Artwork was not
edited, except where noted below.

## Logo strip ("Works with the providers and rails builders already use")

| File | Organisation | Source |
| --- | --- | --- |
| together-ai.svg | Together AI | together.ai, site header logo (inline SVG) |
| fireworks-ai.svg | Fireworks AI | fireworks.ai, site header symbol and wordmark (two inline SVGs joined side by side, as the header shows them) |
| deepinfra.svg | DeepInfra | deepinfra.com, site header logo (inline SVG); white fill changed to black for use on a light background |
| hyperbolic.svg | Hyperbolic | hyperbolic.ai, site header logo (inline SVG) |
| io-net.svg | io.net | io.net, site header logo (inline SVG) |
| akash.svg | Akash Network | akash.network, `akash-logo-dark` SVG |
| nous-research.svg | Nous Research | nousresearch.com, site header badge (inline SVG, outline variant) |
| solana.svg | Solana | solana.com/branding, `solanaLogo.svg` |
| usdc.svg | USDC (Circle) | circle.com/pressroom brand kit, `usdc.zip` → `Lockup/USDC Lockup.svg` |
| phantom.svg | Phantom | phantom.com, site header logo (inline SVG) |
| jupiter.svg | Jupiter | jup.ag, `favicon.svg` (the Jupiter mark; the site header sets "Jupiter" as text beside it) |
| pyth.svg | Pyth Network | pyth.network, site header symbol and wordmark (two SVG sprites joined side by side, as the header shows them) |

## Who is asking cards

| File | Organisation | Source |
| --- | --- | --- |
| multicoin-capital.svg | Multicoin Capital | multicoin.capital, site header mark (inline SVG) |
| solana-foundation.svg | Solana Foundation | solana.com/branding, `solanaLogoMark.svg` |
| galaxy.svg | Galaxy | galaxy.com, site header mark (inline SVG) |

## Hero

| File | Organisation | Source |
| --- | --- | --- |
| solana-logomark.svg | Solana | solana.com/branding, `solanaLogoMark.svg` (byte-identical copy of solana-foundation.svg), shown unmodified beside the word Solana |
| solana-on-light.svg | Solana | solana.com/branding, `solanaLogo.svg` with the wordmark in black, as Solana's own version for light backgrounds; the gradient mark is unmodified |

## Integrations strip ("Works with the SDKs, engines and payment rails you already use")

Downloaded 2026-12-24, files unchanged. Shown for identification only (nominative use); none of these projects is a
CUSP partner or endorser. OpenAI and x402 are set as text: OpenAI's brand page says not to use its logo without
permission, and the x402 brand guidelines ask to be contacted before the logo is used on a website.

| File | Project | Source | Terms |
| --- | --- | --- | --- |
| integrations/vllm.svg | vLLM (Linux Foundation) | github.com/vllm-project/media-kit, `vLLM-Logo.svg` (symbol) | Media kit: "Don't modify or distort" |
| integrations/sglang.svg | SGLang | github.com/sgl-project/sglang, `assets/logo_square.svg` | No published brand terms |
| integrations/llama-cpp.svg | llama.cpp (ggml-org) | github.com/ggml-org/llama-brand, symbol SVG | BRAND-USAGE.md permits nominative use; credit github.com/ggml-org/llama-brand |
| integrations/ollama.svg | Ollama | github.com/ollama/ollama, `docs/favicon-dark.svg` | No published brand terms |
| integrations/mlx.svg | MLX (Apple, ml-explore) | github.com/ml-explore/mlx, `docs/logo/mlx_logo.svg` | No published brand terms |
| integrations/mcp.svg | Model Context Protocol (Linux Foundation) | Simple Icons (CC0), `modelcontextprotocol.svg` | LF trademark policy; no endorsement implied |
| integrations/hugging-face.svg | Hugging Face | Simple Icons (CC0), `huggingface.svg` | No endorsement implied |
| solana-logomark.svg, usdc.svg | Solana, Circle | see the tables above | |

## Provider page hardware picker ("Connect your first node")

These marks name the hardware a node runs on. They are inline SVG in
`components/app/provider/HardwarePicker.tsx`, not files in this folder.

| Mark | Organisation | Source | Changes |
| --- | --- | --- | --- |
| Apple logo | Apple | apple.com, global navigation Apple logo (inline SVG, 14×44) | viewBox cropped to the glyph (`0 12 14 17`); path unchanged |
| NVIDIA logo | NVIDIA | nvidia.com, `nvidia-logo-black.svg` (brochure images) | paths unchanged; drawn in one ink colour (`currentColor`), NVIDIA's one-colour treatment, instead of the green eye on black |

Cloud providers `cusp-node cloud up` can rent from (files in `cloud/`, plus `akash.svg` and `io-net.svg` above). The
picker draws each file as a one-colour mark (CSS mask in the text colour); the files themselves are as downloaded,
except where noted.

| File | Organisation | Source |
| --- | --- | --- |
| cloud/runpod.svg | RunPod | runpod.io, site header logo (`runpod-logo-white.svg`) |
| cloud/vast-ai.svg | Vast.ai | vast.ai, `vast_logo.svg` |
| cloud/lambda.svg | Lambda | lambda.ai, site header logo (`logo-white-*.svg`) |
| cloud/modal.svg | Modal | modal.com, site header mark and wordmark (two inline SVGs joined side by side in their shared coordinates, as the header shows them; the wordmark's CSS ink colour written as a fill) |
| cloud/aws.svg | Amazon Web Services | aws.amazon.com, site header logo (inline SVG; `viewbox` spelled `viewBox` so the file renders on its own) |
| cloud/google-cloud.svg | Google Cloud | cloud.google.com, `google-cloud-logo-fullcolor.svg` |

Coding agents a provider can hand the node setup to ("Let your agent set it up", files in `agents/`). Drawn as one-colour
marks (CSS mask in the text colour) to name the tool; files as downloaded. Codex and "any agent" use a plain terminal
glyph, not a brand mark.

| File | Organisation | Source |
| --- | --- | --- |
| agents/claude.svg | Anthropic (Claude) | simple-icons 16.41.0 (CC0-1.0), `icons/claude.svg` |
| agents/cursor.svg | Anysphere (Cursor) | simple-icons 16.41.0 (CC0-1.0), `icons/cursor.svg` |
| agents/googlegemini.svg | Google (Gemini) | simple-icons 16.41.0 (CC0-1.0), `icons/googlegemini.svg` |

## Wallets (sign-in dialog, `wallets/`)

Downloaded on 2026-12-27. An installed wallet shows the icon it reports itself; these files are for wallets that are not installed.

| File | Organisation | Source |
| --- | --- | --- |
| wallets/phantom.svg | Phantom | docs.phantom.com/resources/assets, integration assets zip, `Phantom-Icon_App.svg` |
| wallets/solflare.svg | Solflare | solflare.com brand kit zip, `Solflare_INSIGNIA_Obsidian_Noir_BACKGROUND_Yellow.svg` |
| wallets/backpack.png | Backpack | backpack.app, site icon (128 px) |
| wallets/nightly.svg | Nightly | nightly.app/branding logo pack, `Nightly Logo Dark Square.svg` |

## Model makers (`makers/`, beside model names on /providers/models, the docs model table, the app's model pages and the model pickers)

Copied on 2026-12-27 from the same files Vara Inference serves, which were downloaded from the `@lobehub/icons-static-svg`
package, version 1.107.0 (lobe-icons, https://github.com/lobehub/lobe-icons, MIT licence). They are the makers' own brand
marks, shown to identify who made a model (nominative use): none of these makers is a CUSP partner or endorser. Changes:
`width`/`height` set to 24 and the inline `style` removed; one-colour marks drawn in `currentColor` are filled `#121212`
(an `<img>` has no current colour). Artwork unchanged. `lib/cusp/makers.ts` maps each model's organisation to its
maker.

Makers with no mark in lobe-icons use their organisation's own Hugging Face avatar, downloaded on 2026-12-28 from
`https://huggingface.co/api/organizations/<org>/avatar` (which names the image on cdn-avatars.huggingface.co) and
self-hosted: converted from WebP to PNG and scaled to 64 x 64 px, artwork otherwise unchanged. Shown to identify who
made a model (nominative use); none of these makers is a CUSP partner or endorser. Only a community model, listed
under a provider's handle, still gets a monogram.

| File | Maker | lobe-icons file |
| --- | --- | --- |
| makers/qwen.svg | Qwen (Alibaba) | qwen-color.svg |
| makers/gemma.svg | Google (Gemma) | gemma-color.svg |
| makers/meta.svg | Meta | meta-color.svg |
| makers/mistral.svg | Mistral AI | mistral-color.svg |
| makers/deepseek.svg | DeepSeek | deepseek-color.svg |
| makers/kimi.svg | Moonshot AI (Kimi) | kimi-color.svg |
| makers/zai.svg | Z.ai (Zhipu, GLM) | zai.svg |
| makers/minimax.svg | MiniMax | minimax-color.svg |
| makers/nvidia.svg | NVIDIA | nvidia-color.svg |
| makers/microsoft.svg | Microsoft | microsoft-color.svg |
| makers/ibm.svg | IBM (Granite) | ibm.svg |
| makers/tencent.svg | Tencent | tencent-color.svg |
| makers/xiaomi-mimo.svg | Xiaomi MiMo | xiaomimimo.svg |
| makers/openai.svg | the gpt-oss maker | openai.svg |
| makers/huggingface.svg | Hugging Face (SmolLM) | huggingface-color.svg |
| makers/liquid.svg | Liquid AI | liquid.svg |
| makers/ling.svg | inclusionAI (Ling) | ling-color.svg |
| makers/baidu.svg | Baidu (ERNIE) | baidu-color.svg |
| makers/thinkingmachines.png | Thinking Machines (Inkling) | Hugging Face avatar of `thinkingmachines` |
| makers/prism-ml.png | PrismML (Bonsai) | Hugging Face avatar of `prism-ml` |
| makers/openbmb.png | OpenBMB (MiniCPM) | Hugging Face avatar of `openbmb` |
| makers/nanbeige.png | Nanbeige | Hugging Face avatar of `Nanbeige` |
| makers/ornith.png | Ornith | Hugging Face avatar of `ornith-ai` |
| makers/primeintellect.png | Prime Intellect | Hugging Face avatar of `PrimeIntellect` |
| makers/ifm.png | IFM | Hugging Face avatar of `IFM` |
