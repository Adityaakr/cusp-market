/**
 * Entry point of the `cusp-node` single-file binary and of the source launcher (bin/run.mjs): the setup commands
 * this package owns (quickstart, service, doctor, backup, engines), and everything else from the node core's CLI
 * (node/src/cli.ts).
 */
import { main } from "../../src/cli";
import { INSTALL_HELP, isInstallCommand, runInstallCommand } from "./commands";

async function run(argv: string[]): Promise<number> {
  const cmd = argv[0];
  if (isInstallCommand(cmd)) return runInstallCommand(cmd, argv.slice(1));
  await main(argv);
  if (cmd === undefined || cmd === "help" || cmd === "--help" || cmd === "-h") process.stdout.write(`\nSetup commands\n${INSTALL_HELP}`);
  return 0;
}

run(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    process.stderr.write(`cusp-node: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  },
);
