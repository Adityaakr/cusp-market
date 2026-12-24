# CUSP provider nodes on Google Cloud GPU machines: one machine, one GPU and one receipt key per node.
# The nodes dial out to the gateway, so no firewall rule is created.

locals {
  catalogue = jsondecode(file("${path.module}/catalogue.json"))
  build     = local.catalogue.builds[var.model]
  size      = try(local.catalogue.sizes[var.model][var.gpu], null)
  machine   = var.machine_type != "" ? var.machine_type : local.catalogue.machines[var.gpu].gcp
  # Node names are not secret; only the keys are.
  nodes = toset(nonsensitive(keys(var.receipt_keys)))

  settings = merge(
    {
      CUSP_PROVIDER               = var.provider_wallet
      VLLM_MODEL                  = local.build.repo
      VLLM_REVISION               = local.build.revision
      VLLM_MAX_MODEL_LEN          = tostring(var.max_model_len > 0 ? var.max_model_len : try(local.size.max_model_len, 0))
      VLLM_GPU_MEMORY_UTILIZATION = "0.90"
      CUSP_CAPACITY               = tostring(var.capacity > 0 ? var.capacity : try(local.size.capacity, 0))
    },
    local.build.tool_parser != "" ? { VLLM_TOOL_PARSER = local.build.tool_parser } : {},
    var.gateway_url != "" ? { CUSP_API = var.gateway_url } : {},
    var.hf_token != "" ? { HF_TOKEN = var.hf_token } : {},
  )
}

# G2 and G4 machines run plain Ubuntu; the setup script installs the NVIDIA driver on first boot.
data "google_compute_image" "ubuntu" {
  family  = "ubuntu-2404-lts-amd64"
  project = "ubuntu-os-cloud"
}

resource "google_compute_instance" "node" {
  for_each = local.nodes

  name         = "${var.name}-${each.key}"
  zone         = var.zone
  machine_type = local.machine
  labels       = merge(var.labels, { "cusp-node" = each.key })

  boot_disk {
    initialize_params {
      image = data.google_compute_image.ubuntu.self_link
      size  = var.disk_gb
      type  = startswith(local.machine, "g4-") ? "hyperdisk-balanced" : "pd-ssd"
    }
  }

  network_interface {
    subnetwork = var.subnetwork

    dynamic "access_config" {
      for_each = var.public_ip ? [1] : []
      content {}
    }
  }

  scheduling {
    # GPU machines cannot move to another host while running.
    on_host_maintenance = "TERMINATE"
    automatic_restart   = true
  }

  shielded_instance_config {
    # The NVIDIA driver built on first boot is not signed for Secure Boot.
    enable_secure_boot          = false
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  metadata = {
    block-project-ssh-keys = "true"
    user-data = templatefile("${path.module}/setup.sh.tftpl", {
      image              = var.image
      auto_update        = var.auto_update
      docker_log_options = var.docker_log_options
      env_file           = join("\n", [for k, v in merge(local.settings, { CUSP_RECEIPT_KEY = trimspace(var.receipt_keys[each.key]) }) : "${k}=${v}"])
    })
  }

  lifecycle {
    # A newer Ubuntu image alone must not replace a running node.
    ignore_changes = [boot_disk[0].initialize_params[0].image]

    precondition {
      condition     = local.machine != ""
      error_message = "Google Cloud has no machine type on file for this GPU; set machine_type."
    }
    precondition {
      condition     = local.size != null || (var.max_model_len > 0 && var.capacity > 0)
      error_message = "This model does not fit on this GPU (see `cusp-node cloud gpus`). Pick a larger GPU."
    }
  }
}
