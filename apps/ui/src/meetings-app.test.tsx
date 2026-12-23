import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { HubEvents } from "./api";
import type { MeetingMessage } from "./meetings-types";
import { runtimeSnapshot, settings } from "./test-support/u3-fixtures";
import { captured, resetCaptured, stub } from "./test-support/u3-stubs";
import type { MeetingsView } from "./views/MeetingsView";

const hub = vi.hoisted(() => ({ handlers: null as HubEvents | null }));
const delegation = vi.hoisted(() => ({
  getSettings: vi.fn(),
  getUiPrefs: vi.fn(async () => ({ sidebar: null, layout: {} })),
  getConnect: vi.fn(async () => ({})),
  getTunnel: vi.fn(async () => ({ running: false })),
  getTasksBoard: vi.fn(async () => ({ tasks: [], projects: [] })),
  listReports: vi.fn(async () => []),
  listTasks: vi.fn(async () => []),
  listWorkspaces: vi.fn(async () => []),
  fetchLimits: vi.fn(async () => null),
}));

vi.mock("./api", () => ({
  hubBase: "http://127.0.0.1:4317",
  fetchClaims: vi.fn(async () => []),
  fetchCodexSessions: vi.fn(async () => []),
  fetchGroups: vi.fn(async () => []),
  fetchPermissions: vi.fn(async () => []),
  fetchRuntimes: vi.fn(async () => runtimeSnapshot()),
  fetchSessions: vi.fn(async () => []),
  getHooks: vi.fn(async () => ({ installed: true, events: [] })),
  probeHealth: vi.fn(async () => true),
  reportUiDiag: vi.fn(async () => undefined),
  subscribe: vi.fn((handlers: HubEvents) => {
    hub.handlers = handlers;
    return () => undefined;
  }),
}));
vi.mock("./delegation", async (importOriginal) => ({ ...(await importOriginal<typeof import("./delegation")>()), ...delegation }));
vi.mock("./views/SessionsView", () => ({ SessionsView: stub("SessionsView") }));
vi.mock("./views/MeetingsView", () => ({ MeetingsView: stub("MeetingsView") }));

import { App } from "./App";

type Props = Parameters<typeof MeetingsView>[0];

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });

const boot = async (meetings: boolean) => {
  window.history.replaceState(null, "", "#/meetings/m1");
  delegation.getSettings.mockResolvedValue(settings({ meetings }));
  render(<App />);
  await flush();
};

const run = async (action: () => void) => {
  await act(async () => action());
  await flush();
};

beforeEach(() => {
  hub.handlers = null;
  resetCaptured();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("network is blocked in tests"))));
});

test("the Meetings view is not reachable while its feature is off", async () => {
  await boot(false);
  expect(screen.queryByTestId("MeetingsView")).toBeNull();
  expect(screen.getByTestId("SessionsView")).toBeTruthy();
});

test("the Meetings view gets the route param, stream events, reconnects and navigation", async () => {
  await boot(true);
  expect(screen.getByTestId("MeetingsView")).toBeTruthy();
  expect(document.querySelector(".head h1")?.textContent).toBe("Meetings");
  const props = captured<Props>("MeetingsView");
  expect(props.param).toBe("m1");
  expect(props.enabled).toBe(true);
  const messages: MeetingMessage[] = [];
  const stop = props.subscribe((message) => messages.push(message));
  await run(() => hub.handlers?.onMeetings?.({ kind: "deleted", meetingId: "m1" }));
  await run(() => hub.handlers?.onOpen?.());
  expect(messages).toEqual([{ kind: "deleted", meetingId: "m1" }, { kind: "reconnect" }]);
  stop();
  await run(() => hub.handlers?.onMeetings?.({ kind: "deleted", meetingId: "m2" }));
  expect(messages).toHaveLength(2);
  await run(() => captured<Props>("MeetingsView").onShow("m2"));
  expect(location.hash).toBe("#/meetings/m2");
  await run(() => captured<Props>("MeetingsView").onShow(null));
  expect(location.hash).toBe("#/meetings");
});
