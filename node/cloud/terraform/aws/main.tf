# CUSP provider nodes on AWS GPU instances: one instance, one GPU and one receipt key per node.
# The nodes dial out to the gateway, so the security group allows no inbound traffic at all.

locals {
  catalogue = jsondecode(file("${path.module}/catalogue.json"))
  build     = local.catalogue.builds[var.model]
  size      = try(local.catalogue.sizes[var.model][var.gpu], null)
  machine   = var.instance_type != "" ? var.instance_type : local.catalogue.machines[var.gpu].aws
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

data "aws_ssm_parameter" "ami" {
  name = "/aws/service/deeplearning/ami/x86_64/base-oss-nvidia-driver-gpu-ubuntu-24.04/latest/ami-id"
}

data "aws_subnet" "this" {
  id = var.subnet_id
}

resource "aws_security_group" "node" {
  name_prefix = "${var.name}-"
  description = "CUSP nodes: outbound only"
  vpc_id      = data.aws_subnet.this.vpc_id
  tags        = var.tags

  egress {
    description = "gateway, Hugging Face, container registry, package mirrors"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_instance" "node" {
  for_each = local.nodes

  ami                         = data.aws_ssm_parameter.ami.value
  instance_type               = local.machine
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [aws_security_group.node.id]
  associate_public_ip_address = var.public_ip
  iam_instance_profile        = var.iam_instance_profile != "" ? var.iam_instance_profile : null

  user_data = templatefile("${path.module}/setup.sh.tftpl", {
    image              = var.image
    auto_update        = var.auto_update
    docker_log_options = var.docker_log_options
    env_file           = join("\n", [for k, v in merge(local.settings, { CUSP_RECEIPT_KEY = trimspace(var.receipt_keys[each.key]) }) : "${k}=${v}"])
  })
  user_data_replace_on_change = true

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.disk_gb
    encrypted   = true
  }

  tags        = merge(var.tags, { Name = "${var.name}-${each.key}", "cusp-node" = each.key })
  volume_tags = merge(var.tags, { Name = "${var.name}-${each.key}" })

  lifecycle {
    # A newer base image alone must not replace a running node.
    ignore_changes = [ami]

    precondition {
      condition     = local.machine != ""
      error_message = "AWS has no instance type on file for this GPU; set instance_type."
    }
    precondition {
      condition     = local.size != null || (var.max_model_len > 0 && var.capacity > 0)
      error_message = "This model does not fit on this GPU (see `cusp-node cloud gpus`). Pick a larger GPU."
    }
  }
}
