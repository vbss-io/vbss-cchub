import { operationsRouter } from "../operations/routes.js";
import type { ServerPlugin } from "./types.js";

export const operationsPlugin: ServerPlugin = {
  id: "operations",
  name: "Operations",
  featureKey: "operations",
  tools: [],
  routes: [{ order: 172, mount: "/delegation/operations", router: operationsRouter }],
};
