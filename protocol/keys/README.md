# Program keys

The v2 program id, `84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE`, is fixed in `declare_id!`
(`programs/cusp/src/lib.rs`), `Anchor.toml` and the SDK's IDL (`sdk/src/program/idl`). The same id serves localnet
tests and the devnet deploy. Its keypair is not in the repository: a published program keypair lets anyone take that
address on a public cluster. Keypair files here are gitignored.

Builds and LiteSVM tests need only `declare_id!`. If you hold the keypair, put it at `keys/cusp-program-keypair.json`:
`protocol/scripts/build.sh` copies it to `target/deploy/`, and `scripts/deploy-devnet.sh` deploys with it.

The mainnet program id comes from a separate key ceremony (`docs/mainnet-readiness.md`); nothing here sends a build
to mainnet.
