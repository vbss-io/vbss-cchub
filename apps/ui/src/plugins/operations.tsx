import type { HubPlugin } from "./types";

function IconOperations({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v5l3 2" />
      <path d="M4 4l2.5 2.5M20 4l-2.5 2.5" />
    </svg>
  );
}

export const operationsPlugin: HubPlugin = {
  id: "operations",
  name: "Operations",
  description: "Agents that read your sources on a schedule and leave reports.",
  core: false,
  featureKey: "operations",
  views: [{ key: "operations", label: "Operations", icon: <IconOperations />, subtitle: "Agents, sources and their reports" }],
};
