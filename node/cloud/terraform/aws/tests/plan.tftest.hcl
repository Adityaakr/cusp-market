# Plans against mocked providers: no account, no network calls to the cloud, nothing created.
mock_provider "aws" {
  mock_data "aws_ssm_parameter" {
    defaults = { value = "ami-0123456789abcdef0" }
  }
  mock_data "aws_subnet" {
    defaults = { vpc_id = "vpc-1" }
  }
}

variables {
  # Not a real key: 64 numbers that belong to nobody.
  receipt_keys = {
    a = jsonencode([for i in range(64) : i])
    b = jsonencode([for i in range(64) : 255 - i])
  }
  provider_wallet = "4Nd1mYQZ8kq2mYw3rB3cVf5S1hN7t9pXzLrE6uJdCgAa"
  image           = "registry.example/cusp-gpu-node:1"
  subnet_id       = "subnet-1"
}

run "one_machine_per_key" {
  command = plan

  assert {
    condition     = length(aws_instance.node) == 2
    error_message = "one machine per receipt key"
  }
  assert {
    condition     = aws_instance.node["a"].instance_type == "g6.2xlarge"
    error_message = "the L4 machine type"
  }
  assert {
    condition     = strcontains(aws_instance.node["a"].user_data, "VLLM_REVISION=b968826d9c46dd6066d109eabc6255188de91218\n") && strcontains(aws_instance.node["a"].user_data, "VLLM_MAX_MODEL_LEN=24576\n") && strcontains(aws_instance.node["a"].user_data, "CUSP_CAPACITY=6\n")
    error_message = "the setup script carries the pinned build and the size for this GPU"
  }
  assert {
    condition     = strcontains(aws_instance.node["a"].user_data, "CUSP_RECEIPT_KEY=[0,1,2,") && !strcontains(aws_instance.node["a"].user_data, "[255,254,")
    error_message = "each machine gets its own key and no other"
  }
  assert {
    condition     = !strcontains(aws_instance.node["a"].user_data, "cusp-node-update.timer") && strcontains(aws_instance.node["a"].user_data, "for i in 1 2 3 4 5 6; do")
    error_message = "no updater unless asked, and the script is intact"
  }
}

run "auto_update" {
  command = plan
  variables {
    auto_update = true
  }
  assert {
    condition     = strcontains(aws_instance.node["a"].user_data, "systemctl enable --now cusp-node-update.timer")
    error_message = "the updater is installed"
  }
}

run "a_model_that_does_not_fit_is_refused" {
  command = plan
  variables {
    model = "google/gemma-4-26b-a4b-it"
  }
  expect_failures = [aws_instance.node]
}

run "a_wallet_key_file_is_refused" {
  command = plan
  variables {
    provider_wallet = "/home/me/id.json"
  }
  expect_failures = [var.provider_wallet]
}
