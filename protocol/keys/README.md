# Program keys

The program's localnet id, `7JkpSxtF48dJx37B5A8oMPYg6cpxRhSXnPntvo7KRLhM`, is fixed in `declare_id!`
(`programs/cusp/src/lib.rs`), `Anchor.toml` and the SDK's IDL. Its keypair is not in the repository: a published
program keypair lets anyone take that address on a public cluster. Keypair files here are gitignored.

Local runs work without it. `scripts/lib/local-validator.sh` then loads the built program into the throwaway
validator at genesis (`solana-test-validator --upgradeable-program`), with the run's deployer key as the upgrade
authority, so `init_config` and the upgrade-authority handover behave as after a real deploy.

If you hold the localnet keypair, put it at `keys/cusp-program-keypair.json`: the scripts then deploy through
`scripts/deploy.sh program`, the path a real launch takes, and `protocol/scripts/build.sh` copies it to
`target/deploy/` for `anchor build`.

The mainnet program id comes from a separate key ceremony (`docs/mainnet-readiness.md`); `scripts/deploy.sh` never
sends the localnet id or a localnet build to a public cluster.
