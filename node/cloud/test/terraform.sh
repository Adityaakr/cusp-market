#!/bin/sh
# Validate and test the Terraform modules in a container, against mocked providers. Creates nothing anywhere.
# The provider plugins are large, so they are kept in a Docker volume per module (cusp-terraform-aws, cusp-terraform-gcp).
set -eu
dir="$(CDPATH='' cd -- "$(dirname -- "$0")/../terraform" && pwd)"
check() {
  docker run --rm -v "$dir/$1:/src:ro" -v "cusp-terraform-$1:/plugins" -e TF_PLUGIN_CACHE_DIR=/plugins -e TF_PLUGIN_CACHE_MAY_BREAK_DEPENDENCY_LOCK_FILE=1 --entrypoint sh hashicorp/terraform:1.17 -euc '
    [ -f /src/main.tf ] && [ -f /src/tests/plan.tftest.hcl ] || { echo "the module is not visible to Docker"; exit 1; }
    terraform fmt -check -recursive /src
    cp -R /src /work && cd /work
    terraform init -backend=false -input=false -no-color >/tmp/init 2>&1 || { cat /tmp/init; exit 1; }
    terraform validate -no-color
    terraform test -no-color'
}
check aws & a=$!
check gcp & b=$!
wait "$a"
wait "$b"
