import { createInterface } from "node:readline";

const TOOLS = [
  {
    name: "count_trees",
    description: "Count the trees of one orchard",
    inputSchema: { type: "object", properties: { orchard: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "list_harvests",
    description: "List the harvests of a season",
    inputSchema: { type: "object", properties: { season: { type: "string" } }, additionalProperties: false },
  },
];

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

function respond({ id, method, params }) {
  if (method === "initialize") {
    send({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "orchard", version: "1.0.0" } } });
    return;
  }
  if (method === "ping") return send({ id, result: {} });
  if (method === "tools/list") return send({ id, result: { tools: TOOLS } });
  if (method === "tools/call") return send({ id, result: { content: [{ type: "text", text: JSON.stringify({ tool: params?.name, trees: 42 }) }] } });
  send({ id, error: { code: -32601, message: `method not found: ${method}` } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim().length === 0) return;
  const request = JSON.parse(line);
  if (request.id === undefined || request.id === null) return;
  respond(request);
});
