/**
 * @cusp/agents: how agents find, pay for and check inference on CUSP. See agents/README.md.
 *
 * - CuspBuyer: models -> endpoints -> chat with a checked receipt -> receipt lookup (shared by everything below)
 * - createCuspPlugin (from "@cusp/agents/agent-kit"): the Solana Agent Kit plugin
 * - createCuspMcpServer: the MCP server (stdio entry: src/mcp/server.ts)
 * - startHouseBuyer: the OpenAI-compatible upstream that `pay gate` fronts for pay.sh clients
 */
export * from "./buyer";
export { buyerFromEnv, createCuspMcpServer, type BuyerPort, type CuspMcpOptions } from "./mcp/server";
export { FileX402SessionStore } from "./pay/session-file";
export { startHouseBuyer, type HouseBuyerOptions } from "./pay/house-buyer";
