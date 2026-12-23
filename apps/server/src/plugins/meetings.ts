import { meetingsRouter } from "../meetings/routes.js";
import { meetingsService } from "../meetings/service.js";
import type { ServerPlugin } from "./types.js";

export const meetingsPlugin: ServerPlugin = {
  id: "meetings",
  name: "Meetings",
  featureKey: "meetings",
  tools: [],
  routes: [{ order: 174, mount: "/delegation/meetings", router: () => meetingsRouter(meetingsService()) }],
};
