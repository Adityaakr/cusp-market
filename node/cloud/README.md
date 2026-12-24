# Run a CUSP node on a rented GPU

`cusp-node cloud up` rents a GPU at one of eight providers and starts a node on it: vLLM and `cusp-node` in one
container, connected to the gateway. There are also Terraform modules for AWS and Google Cloud, a Helm chart for
Kubernetes, and plain templates for each provider's own console or API.

**Status: devnet.** You pay the provider real money, and the node earns devnet test USDC, which is worth nothing.
Rent a GPU to try the system or to prepare, not for income.

**What has been tested.** The launchers are tested against mocks of each provider's documented API, and the container
against a stub engine. No launcher has run against a live provider account yet, and the image has not run on a real GPU.
Use `--dry-run` first, and check the provider's own console after your first launch.

## Start one

```sh
cusp-node cloud gpus                                   # what fits, how many chats, list prices
export RUNPOD_API_KEY=...                              # see the table below
cusp-node cloud up --provider runpod --gpu rtx4090 --dry-run
cusp-node cloud up --provider runpod --gpu rtx4090
cusp-node cloud list
cusp-node cloud down <name>                            # stops it, and the bill
```

`up` shows the live price where the provider's API gives one, and asks before it spends. `--max-price USD` refuses
anything dearer per hour. `--yes` skips the question and requires `--max-price`.

If the connection drops while a launch is being sent, the command does not know whether the machine exists. It keeps the
record, does not try again, and tells you to look in the provider's console.

| Provider | Credential | Notes |
|---|---|---|
| `runpod` | `RUNPOD_API_KEY` | Secure Cloud, or `--community` for cheaper hosts run by third parties |
| `vast` | `VAST_API_KEY` | Picks the cheapest offer with the right card and a new enough driver. Hosts are third parties |
| `lambda` | `LAMBDA_API_KEY` | Whole machine. Needs `--ssh-key NAME`, a key already in your account |
| `modal` | the `modal` command, logged in | One container kept warm |
| `aws` | the `aws` command, logged in | Whole machine. Runs AWS's own permission dry run first |
| `gcp` | the `gcloud` command, logged in | Whole machine. States no price through its API, so `--yes` is refused |
| `akash` | `AKASH_API_KEY` | Takes the cheapest bid. Closes the deployment if no bid is acceptable |
| `ionet` | `IONET_API_KEY` | Prepaid: `--hours N` is paid up front |

A host run by a third party can read what is in its machine's memory, including prompts and the node's receipt key.

## Keys

Every cloud node gets its own **receipt key**, made on your computer and kept in `~/.cusp/cloud/<name>/`. The node signs
receipts and vouchers with it. Keep that directory: a machine can be lost, the key should not be.

Your **provider wallet's private key never leaves your computer**. Only its public key is sent.

A new receipt key has to be registered for your provider on devnet. Until then the gateway sends that node test prompts
only.

## Which GPU

A model has to fit in GPU memory together with its chats:

```
weights + chat memory (KV cache) + about 10% working space  ≤  GPU memory
chat memory per token = 2 × layers × KV heads × head size × bytes per value
```

The table shows, for each GPU, the longest chat in tokens and the number of requests accepted at once. A dash means the
model does not fit with useful room for chats.

<!-- generated: sizes -->
| GPU | qwen/qwen3-8b | qwen/qwen3-4b | openai/gpt-oss-20b | google/gemma-4-26b-a4b-it |
|---|---|---|---|---|
| NVIDIA L4 24 GB (`l4`) | 24576 / 6 | 32768 / 8 | 32768 / 8 | - |
| NVIDIA A10 24 GB (`a10`) | 24576 / 6 | 32768 / 8 | 32768 / 8 | - |
| NVIDIA RTX 3090 24 GB (`rtx3090`) | 32768 / 8 | 32768 / 8 | 32768 / 8 | - |
| NVIDIA RTX 4090 24 GB (`rtx4090`) | 32768 / 8 | 32768 / 8 | 32768 / 8 | - |
| NVIDIA RTX 5090 32 GB (`rtx5090`) | 32768 / 8 | 32768 / 8 | 32768 / 8 | - |
| NVIDIA RTX A6000 48 GB (`a6000`) | 32768 / 16 | 32768 / 16 | 32768 / 16 | - |
| NVIDIA L40S 48 GB (`l40s`) | 32768 / 16 | 32768 / 16 | 32768 / 16 | - |
| NVIDIA A100 80 GB (`a100-80gb`) | 32768 / 32 | 32768 / 32 | 32768 / 32 | 32768 / 32 |
| NVIDIA H100 80 GB (`h100`) | 32768 / 32 | 32768 / 32 | 32768 / 32 | 32768 / 32 |
| NVIDIA RTX PRO 6000 96 GB (`rtxpro6000`) | 32768 / 32 | 32768 / 32 | 32768 / 32 | 32768 / 32 |
| NVIDIA H200 141 GB (`h200`) | 32768 / 32 | 32768 / 32 | 32768 / 32 | 32768 / 32 |
<!-- /generated -->

Choose the cheapest GPU that fits your model with the chat length you want. Then add nodes, not bigger GPUs: two nodes
with one GPU each serve more requests than one node split over two, and fail separately (`--count N`). Split a model
over several GPUs (`--gpus N`) only when it does not fit on one.

## Terraform (AWS, Google Cloud)

One machine, one GPU and one receipt key per node. Nothing listens for inbound traffic.

```sh
cusp-node cloud keys --count 2 --prefix node --out keys
```

```hcl
module "cusp" {
  source          = "github.com/Adityaakr/cusp-market//node/cloud/terraform/aws"
  provider_wallet = "YOUR_PROVIDER_WALLET_PUBLIC_KEY"
  subnet_id       = "subnet-..."
  gpu             = "l4"
  model           = "qwen/qwen3-8b"
  receipt_keys    = { for i in range(2) : "node-${i}" => file("keys/node-${i}.json") }
}
```

For Google Cloud use `terraform/gcp`, with `zone` in place of `subnet_id`. Receipt keys end up in the Terraform state
and in the machine's user data, so keep the state private and encrypted, and limit who can read instance metadata.

- **Updates:** a version tag never changes, so by default a node stays on the version you chose. To follow new versions,
  set `image = "ghcr.io/adityaakr/cusp-node:cuda"` and `auto_update = true`: the machine checks that tag once a day,
  drains, and restarts on the new build. **The `cuda` tag is not published yet**; until it is, use version tags, or a
  moving tag of your own build. Following a moving tag trusts every future release, so leave it off if you want to review them.
- **Logs:** `docker_log_options` takes any Docker logging driver. The AWS variable's description has a CloudWatch example.

## Kubernetes

For a cluster with the NVIDIA device plugin. Each replica is one node with its own GPU, key and volume.

```sh
cusp-node cloud keys --count 4 --prefix cusp-gpu-node --out keys
kubectl create secret generic cusp-receipt-keys --from-file=keys/
helm install cusp-gpu-node node/cloud/helm/cusp-gpu-node \
  --set providerWallet=YOUR_PROVIDER_WALLET_PUBLIC_KEY --set replicaCount=4 --set gpu=l40s
```

The key files must be named after the pods. With another release name, check the names with `helm template` first.
The chart refuses a model that does not fit the GPU. `values.yaml` describes every setting, including a Grafana
dashboard, Prometheus alerts, and scaling with KEDA from the gateway's capacity plan.

## Health, metrics and logs

Port 8080 serves `/healthz` (alive), `/readyz` (model loaded and connected) and `/metrics` (Prometheus). It has no
password, so do not expose it to the internet. On Akash one exposed port is mandatory and this is the one, so there
`/metrics` is public: it shows your request counts and test earnings, and no prompts or keys.

A node says when it is still loading, and the gateway routes nothing to it until the model can serve. If vLLM or
`cusp-node` crashes, the container restarts it. On stop, the node finishes open requests first (60 seconds by default).

Logs go to standard output, so each platform's own log tools collect them: `kubectl logs`, the provider's console, or a
Docker logging driver. On AWS, Google Cloud and Lambda the first boot writes to `/var/log/cusp-setup.log`.

## The image

`ghcr.io/adityaakr/cusp-node:<version>-cuda` is vLLM 0.35.0 with `cusp-node` added, for `linux/amd64`. The image is 10 GB to download and 34 GB unpacked, so a first start takes a while, and a
Kubernetes node needs about 45 GB free for it.

vLLM's image needs a host driver that supports CUDA 13.2. The launchers filter hosts for it, and on datacenter GPUs with
an older driver the container turns on NVIDIA's compatibility libraries.

To run your own build, use `--image REF` or `$CUSP_GPU_IMAGE`:

```sh
docker build -f node/docker/Dockerfile -t cusp-node:local .
docker build --platform linux/amd64 -f node/cloud/docker/Dockerfile -t YOUR_REGISTRY/cusp-node:dev node/cloud/docker
```

## Templates

`templates/` holds the exact request or file for Runpod, Vast.ai, Lambda, Modal, Akash and io.net, for use in their own
consoles or APIs. Replace `YOUR_PROVIDER_WALLET_PUBLIC_KEY` and `<secret>` (the contents of one file from
`cusp-node cloud keys`). They are generated: run `npm run --prefix node/cloud generate` after changing the code.

## Tests

```sh
npm test --prefix node/cloud                  # sizing, launchers, commands, generated files
npm run --prefix node/cloud test:image        # the container with a stub engine (needs Docker)
npm run --prefix node/cloud test:setup        # the first-boot script in Ubuntu
npm run --prefix node/cloud test:terraform
npm run --prefix node/cloud test:helm
```
