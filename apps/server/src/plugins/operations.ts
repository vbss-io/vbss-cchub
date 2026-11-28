import { operationsRouter } from "../operations/routes.js";
import { OPERATIONS_MCP_TOOLS } from "../operations/setup-guide.js";
import type { ServerPlugin } from "./types.js";

export const operationsPlugin: ServerPlugin = {
  id: "operations",
  name: "Operations",
  featureKey: "operations",
  tools: OPERATIONS_MCP_TOOLS,
  routes: [{ order: 172, mount: "/delegation/operations", router: operationsRouter }],
};
