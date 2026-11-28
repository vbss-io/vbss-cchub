import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsNotification } from "../operations-types";
import { CriticalAlertBanner } from "./CriticalAlertBanner";

const NOW = new Date(2026, 10, 18, 12, 0).getTime();

const alert = (overrides: Partial<OpsNotification> = {}): OpsNotification => ({
  id: "n1",
  agentId: "a1",
  runId: null,
  title: "Backups stopped",
  body: "",
  severity: "critical",
  desktop: "sent",
  desktopReason: null,
  createdAt: NOW - 5 * 60_000,
  readAt: null,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (alerts: OpsNotification[], extra: Partial<Parameters<typeof CriticalAlertBanner>[0]> = {}) => {
  const handlers = { onOpen: vi.fn(), onMarkRead: vi.fn() };
  const view = render(<CriticalAlertBanner alerts={alerts} agentNames={{ a1: "Cost watcher" }} busy={false} error={null} {...handlers} {...extra} />);
  return { ...handlers, ...view };
};

test("renders nothing without alerts", () => {
  const { container } = setup([]);
  expect(container.firstChild).toBeNull();
});

test("is an alert with the newest title, the agent name and the time", () => {
  setup([alert({ id: "old", title: "Older", createdAt: NOW - 3_600_000 }), alert()]);
  const banner = screen.getByRole("alert");
  expect(banner.textContent).toContain("Backups stopped");
  expect(banner.textContent).not.toContain("Older");
  expect(banner.textContent).toContain("Cost watcher · 5m ago");
  expect(banner.textContent).toContain("+1 more");
});

test("says nothing about more when there is one alert, and names an unknown agent plainly", () => {
  setup([alert({ agentId: "gone" })]);
  const banner = screen.getByRole("alert");
  expect(banner.textContent).not.toContain("more");
  expect(banner.textContent).toContain("An agent · 5m ago");
});

test("the buttons open Needs you and mark the shown alert as read", async () => {
  const user = userEvent.setup();
  const { onOpen, onMarkRead } = setup([alert({ id: "old", createdAt: NOW - 3_600_000 }), alert({ id: "new" })]);
  await user.click(screen.getByRole("button", { name: "Open Needs you" }));
  expect(onOpen).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Mark as read" }));
  expect(onMarkRead).toHaveBeenCalledWith("new");
});

test("shows a mark-as-read failure and disables the button while busy", () => {
  setup([alert()], { busy: true, error: "Could not mark the alert as read." });
  expect(screen.getByText("Could not mark the alert as read.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Mark as read" }) as HTMLButtonElement).disabled).toBe(true);
});
