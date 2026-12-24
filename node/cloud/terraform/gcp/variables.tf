variable "receipt_keys" {
  description = "One entry per node: a name, and the contents of its receipt key file (`cusp-node cloud keys --count N --out keys`). Stored in the Terraform state, so keep the state private and encrypted. Never pass your provider wallet's key."
  type        = map(string)
  sensitive   = true

  validation {
    condition     = length(var.receipt_keys) > 0 && alltrue([for k in values(var.receipt_keys) : can(length(jsondecode(k)) == 64) && length(jsondecode(k)) == 64])
    error_message = "Each receipt key must be a JSON array of 64 numbers."
  }
}

variable "provider_wallet" {
  description = "Public key of your CUSP provider wallet."
  type        = string

  validation {
    condition     = can(regex("^[1-9A-HJ-NP-Za-km-z]{32,44}$", var.provider_wallet))
    error_message = "provider_wallet must be a base58 public key."
  }
}

variable "image" {
  description = "The GPU image (node/cloud/docker)."
  type        = string
  default     = "ghcr.io/adityaakr/cusp-node:0.1.0-cuda"
}

variable "zone" {
  description = "Zone, for example us-central1-a. It must offer the machine type."
  type        = string
}

variable "subnetwork" {
  description = "Subnetwork name or self link. It needs a route to the internet."
  type        = string
  default     = "default"
}

variable "model" {
  description = "CUSP catalogue model."
  type        = string
  default     = "qwen/qwen3-8b"

  validation {
    condition     = contains(["qwen/qwen3-8b", "qwen/qwen3-4b", "openai/gpt-oss-20b", "google/gemma-4-26b-a4b-it"], var.model)
    error_message = "model must be a catalogue model with a pinned vLLM build."
  }
}

variable "gpu" {
  description = "GPU type, as `cusp-node cloud gpus` names it: l4 (G2) or rtxpro6000 (G4)."
  type        = string
  default     = "l4"

  validation {
    condition     = contains(["l4", "rtxpro6000"], var.gpu)
    error_message = "gpu must be l4 or rtxpro6000."
  }
}

variable "machine_type" {
  description = "Override the machine type. It must have one GPU of type `gpu`."
  type        = string
  default     = ""
}

variable "name" {
  description = "Prefix for resource names."
  type        = string
  default     = "cusp-node"
}

variable "max_model_len" {
  description = "Longest chat in tokens. 0 uses the size worked out for this model and GPU."
  type        = number
  default     = 0
}

variable "capacity" {
  description = "Requests at once per node. 0 uses the size worked out for this model and GPU."
  type        = number
  default     = 0
}

variable "disk_gb" {
  description = "Root disk: system, GPU image (34 GB unpacked) and model weights. The default holds any catalogue model."
  type        = number
  default     = 220
}

variable "public_ip" {
  description = "Give nodes a public IP for outbound traffic. Set false in a subnet with Cloud NAT."
  type        = bool
  default     = true
}

variable "auto_update" {
  description = "Check the image tag daily and restart on a new build after draining. A version tag never changes, so set image to the moving tag, ghcr.io/adityaakr/cusp-node:cuda."
  type        = bool
  default     = false
}

variable "docker_log_options" {
  description = "Docker logging flags. Any Docker logging driver works; `--log-driver gcplogs` needs a service account, which this module does not attach."
  type        = string
  default     = "--log-driver local --log-opt max-size=50m --log-opt max-file=5"
}

variable "hf_token" {
  description = "Hugging Face token, only for gated models."
  type        = string
  default     = ""
  sensitive   = true
}

variable "gateway_url" {
  description = "CUSP gateway. Empty uses the node's built-in devnet gateway."
  type        = string
  default     = ""
}

variable "labels" {
  description = "Labels for every machine."
  type        = map(string)
  default     = {}
}
