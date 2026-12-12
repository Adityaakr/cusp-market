/**
 * @cusp/agents: how agents find and buy inference on CUSP. See agents/README.md.
 *
 * - CuspBuyer: quote -> buy claims -> open a channel -> verified gateway calls -> close (shared by everything below)
 * - createCuspPlugin (from "@cusp/agents/agent-kit"): the Solana Agent Kit plugin
 * - createCuspMcpServer: the MCP server (stdio entry: src/mcp/server.ts)
 * - startHouseBuyer: the OpenAI-compatible upstream that `pay gate` fronts for pay.sh clients
 */
export * from "./buyer";
export * from "./quote";
export { buyerFromEnv, createCuspMcpServer, fileKeyStore, type BuyerPort, type CuspMcpOptions } from "./mcp/server";
export { startHouseBuyer, stockHouse, type HouseBuyerOptions } from "./pay/house-buyer";
