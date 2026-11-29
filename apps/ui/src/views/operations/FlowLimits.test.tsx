import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { attentionLines, breachCount, LIMITS_TAG_GAP, LIMITS_TAG_W } from "../../operations-flow-model";
import type { OpsFlow } from "../../operations-types";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { flowAgent, flowFixture, flowSource } from "../../test-support/operations-flow-fixtures";
import { FlowTab } from "./FlowTab";

const api = vi.hoisted(() => ({
  fetchOpsFlow: vi.fn<() => Promise<unknown>>(),
  runOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  runOpsChain: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

const flowWith = (breaches: OpsFlow["attention"]["breaches"], onBreach: boolean | "absent" = true): OpsFlow =>
  flowFixture({
    agents: [flowAgent({ id: "a1", name: "Cost watcher", sources: ["s1"], ...(onBreach === "absent" ? {} : { onBreach }) }), flowAgent({ id: "a2", name: "Release helper", area: "Engineering" })],
    sources: [flowSource({ id: "s1", name: "Billing server" })],
    attention: { openDecisions: 3, criticalAlerts: 1, pendingProposals: 0, ...(breaches === undefined ? {} : { breaches }) },
  });

function Host() {
  const [view, setView] = useState("all");
  return <FlowTab state={operationsState({ version: 1 })} actions={{ onOpenAgent: vi.fn(), onOpenSources: vi.fn(), onOpenNeeds: vi.fn(), onOpenChain: vi.fn() }} onOpenSetup={vi.fn()} view={view} onViewChange={setView} />;
}

const map = () => screen.findByRole("group", { name: "Map of your agents, sources and chains" });

test("an agent that runs on limits carries a small limits tag, in its name and in the map", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowWith(2));
  render(<Host />);
  const svg = await map();
  const tag = svg.querySelector(".ops-flow__limits") as SVGGElement;
  expect(tag).not.toBeNull();
  expect(within(tag as unknown as HTMLElement).getByText("limits")).toBeTruthy();
  expect(tag.querySelector("title")?.textContent).toBe("Also runs when a pinned number crosses a limit");
  expect(svg.querySelectorAll(".ops-flow__limits")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /^Cost watcher\..*Also runs when a pinned number crosses a limit\.$/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Release helper\./ }).getAttribute("aria-label")).not.toContain("limit");
});

test("the tag sits at the right end of the status line and the status text gives it room", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowWith(0));
  render(<Host />);
  const svg = await map();
  const node = screen.getByRole("button", { name: /^Cost watcher\./ });
  const body = node.querySelector(".ops-flow__body") as SVGRectElement;
  const width = Number(body.getAttribute("width"));
  const tag = node.querySelector(".ops-flow__limits") as SVGGElement;
  const [x] = (tag.getAttribute("transform") ?? "").match(/-?\d+(\.\d+)?/g)!.map(Number);
  expect(x).toBe(width - 12 - LIMITS_TAG_W);
  expect(x! + LIMITS_TAG_W).toBeLessThan(width);
  const plain = svg.querySelectorAll(".ops-flow__node--agent")[1] as SVGGElement;
  const status = (group: Element) => (group.querySelector(".ops-flow__status")?.textContent ?? "").length;
  expect(status(node)).toBeLessThanOrEqual(status(plain));
  expect(LIMITS_TAG_GAP).toBeGreaterThanOrEqual(8);
});

test("the tag is absent on an older hub that sends no onBreach and for agents that do not run on limits", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowWith(undefined, "absent"));
  render(<Host />);
  const svg = await map();
  expect(svg.querySelector(".ops-flow__limits")).toBeNull();
});

test("the You node counts the limit breaches next to decisions and alerts", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowWith(4));
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(<Host />);
  const svg = within((await map()) as unknown as HTMLElement);
  expect(svg.getByText("3 decisions to make")).toBeTruthy();
  expect(svg.getByText("1 critical alert")).toBeTruthy();
  expect(svg.getByText("4 limit breaches")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^You\. .*4 limit breaches$/ }));
  const panel = within(screen.getByRole("complementary", { name: "You details" }));
  expect(panel.getByText("Limit breaches")).toBeTruthy();
});

test("the breach count is a plain count, or the sum of warning and critical, and absent for an older hub", () => {
  expect(breachCount(3)).toBe(3);
  expect(breachCount({ warning: 2, critical: 1 })).toBe(3);
  expect(breachCount(undefined)).toBeNull();
  expect(breachCount(Number.NaN)).toBeNull();
  expect(attentionLines({ openDecisions: 1, criticalAlerts: 0, pendingProposals: 0 })).toHaveLength(3);
  expect(attentionLines({ openDecisions: 1, criticalAlerts: 0, pendingProposals: 0, breaches: 1 }).at(-1)).toEqual({ label: "limit breach", count: 1 });
  expect(attentionLines({ openDecisions: 0, criticalAlerts: 0, pendingProposals: 0, breaches: 0 }).at(-1)).toEqual({ label: "limit breaches", count: 0 });
});

test("an older hub with no breach count leaves the You node with its three lines", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowWith(undefined));
  render(<Host />);
  const svg = within((await map()) as unknown as HTMLElement);
  expect(svg.queryByText(/limit breach/)).toBeNull();
});
