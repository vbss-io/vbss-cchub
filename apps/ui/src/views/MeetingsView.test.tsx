import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../delegation";
import { assetOf, cardOf, detailOf, meetingOf, segmentOf, statusOf } from "../meetings-fixtures";
import type { Meeting, MeetingDetail, MeetingMessage } from "../meetings-types";
import { session } from "../test-support/u3-fixtures";
import type { SessionRecord } from "../types";
import { MeetingsView } from "./MeetingsView";

const renders = vi.hoisted(() => ({ cards: 0 }));

vi.mock("./meetings/CardsPanel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./meetings/CardsPanel")>();
  return {
    CardsPanel: (props: Parameters<typeof actual.CardsPanel>[0]) => {
      renders.cards += 1;
      return <actual.CardsPanel {...props} />;
    },
  };
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Reply = (body: unknown) => Response | Promise<Response>;

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });

const hub = {
  status: statusOf(),
  meetings: [] as Meeting[],
  details: new Map<string, MeetingDetail>(),
  routes: new Map<string, Reply>(),
  calls: [] as Call[],
};

const listeners = new Set<(message: MeetingMessage) => void>();
const subscribe = (listener: (message: MeetingMessage) => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const emit = async (...messages: MeetingMessage[]) => {
  await act(async () => {
    for (const message of messages) for (const listener of listeners) listener(message);
  });
};

const serve = async (url: string, init?: RequestInit): Promise<Response> => {
  const method = init?.method ?? "GET";
  const path = url.split("/delegation/meetings")[1] ?? url;
  const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
  hub.calls.push({ method, path, body });
  const route = hub.routes.get(`${method} ${path}`);
  if (route) return route(body);
  if (method === "GET" && path === "/status") return json(hub.status);
  if (method === "GET" && path === "") return json({ meetings: hub.meetings });
  const detail = hub.details.get(path.slice(1));
  if (method === "GET" && detail) return json(detail);
  return json({ error: "not found" }, 404);
};

const workspaces: WorkspaceRecord[] = [
  { name: "api", file: "api.code-workspace", contextPath: "C:/work/api", repos: [], error: null },
  { name: "web", file: "web.code-workspace", contextPath: "C:/work/web", repos: [], error: null },
];

const sessions: Record<string, SessionRecord> = Object.fromEntries(
  [
    session({ sessionId: "s1", title: "Refactor auth", cwd: "C:/work/api", updatedAt: 5 }),
    session({ sessionId: "s2", title: null, customTitle: null, cwd: "C:/work/api/sub", updatedAt: 9 }),
    session({ sessionId: "s3", title: "Archived one", cwd: "C:/work/api", archivedAt: 1 }),
    session({ sessionId: "s4", title: "Elsewhere", cwd: "C:/work/web" }),
  ].map((item) => [item.sessionId, item]),
);

const shows: (string | null)[] = [];

function Host({ initial, enabled = true }: { initial: string | null; enabled?: boolean }) {
  const [param, setParam] = useState(initial);
  return (
    <MeetingsView
      workspaces={workspaces}
      sessions={sessions}
      subscribe={subscribe}
      enabled={enabled}
      param={param}
      onShow={(id) => {
        shows.push(id);
        setParam(id);
      }}
    />
  );
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const mount = async (initial: string | null = null) => {
  const view = render(<Host initial={initial} />);
  await flush();
  await flush();
  return view;
};

const click = async (name: string | RegExp, scope: HTMLElement = document.body) => {
  await userEvent.click(within(scope).getByRole("button", { name }));
  await flush();
};

const live = (detail: MeetingDetail = detailOf({ meeting: meetingOf({ startedAt: Date.now() - 65_000 }) })) => {
  hub.status = statusOf({ activeMeetingId: detail.meeting.id });
  hub.meetings = [detail.meeting];
  hub.details.set(detail.meeting.id, detail);
  return detail;
};

const finished = (overrides: Partial<MeetingDetail> = {}) => {
  const detail = detailOf({ meeting: meetingOf({ state: "done", startedAt: 1_000, endedAt: 126_000, focus: "billing" }), ...overrides });
  hub.meetings = [detail.meeting];
  hub.details.set(detail.meeting.id, detail);
  return detail;
};

const sent = (method: string, path: string) => hub.calls.filter((call) => call.method === method && call.path === path);
const card = (question: string) => screen.getByRole("article", { name: question });
const questions = () => screen.queryAllByRole("article").map((node) => node.getAttribute("aria-label"));

beforeEach(() => {
  hub.status = statusOf();
  hub.meetings = [];
  hub.details = new Map();
  hub.routes = new Map();
  hub.calls = [];
  shows.length = 0;
  renders.cards = 0;
  listeners.clear();
  vi.stubGlobal("fetch", vi.fn(serve));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("without a hub the view explains why and calls nothing", async () => {
  render(<Host initial={null} enabled={false} />);
  await flush();
  expect(screen.getByText(/The hub is not running/)).toBeTruthy();
  expect(hub.calls).toEqual([]);
});

test("a failed load shows the error and Retry loads again", async () => {
  hub.routes.set("GET /status", () => json({ error: "meetings store is locked" }, 500));
  await mount();
  expect(screen.getByRole("alert").textContent).toContain("meetings store is locked");
  hub.routes.clear();
  await click("Retry");
  expect(screen.getByRole("heading", { name: "Start a meeting" })).toBeTruthy();
});

test("missing assets are listed with their provenance and are downloaded only on request", async () => {
  hub.status = statusOf({ ready: false, assets: [assetOf(), assetOf({ id: "vad", name: "Voice detection", state: "ready" })] });
  hub.routes.set("POST /assets/install", () => json(statusOf({ ready: false, assets: [assetOf({ state: "downloading", receivedBytes: 1024 * 1024 })] })));
  await mount();
  const row = screen.getByText("Speech model").closest("li") as HTMLElement;
  for (const text of ["NVIDIA", "v3", "CC-BY-4.0", "2.0 MB", "huggingface.co", "4d64e9e96c27", "Not downloaded"]) expect(within(row).getByText(text)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Start a meeting" })).toBeNull();
  expect(sent("POST", "/assets/install")).toHaveLength(0);
  await click("Download and verify");
  expect(sent("POST", "/assets/install")[0]?.body).toEqual({ confirm: true });
  expect(screen.getByText("50% · 1.0 MB of 2.0 MB")).toBeTruthy();
  expect(screen.getByRole("progressbar", { name: "Downloading Speech model" }).getAttribute("value")).toBe("50");
});

test("a download can be cancelled, follows the stream and opens the start form when verified", async () => {
  hub.status = statusOf({ ready: false, assets: [assetOf({ state: "downloading" })] });
  hub.routes.set("POST /assets/cancel", () => json(statusOf({ ready: false, assets: [assetOf()] })));
  await mount();
  await emit({ kind: "assets", status: statusOf({ ready: false, assets: [assetOf({ state: "verifying", receivedBytes: 2 * 1024 * 1024 })] }) });
  expect(screen.getByRole("progressbar", { name: "Verifying Speech model" })).toBeTruthy();
  await click("Cancel download");
  expect(sent("POST", "/assets/cancel")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Download and verify" })).toBeTruthy();
  await emit({ kind: "assets", status: statusOf() });
  expect(screen.getByRole("heading", { name: "Start a meeting" })).toBeTruthy();
});

test("an invalid asset shows its error and offers a retry that can fail too", async () => {
  hub.status = statusOf({ ready: false, assets: [assetOf({ state: "invalid", error: "SHA-256 does not match; the file was deleted." })] });
  hub.routes.set("POST /assets/install", () => json({ error: "a download is already running" }, 409));
  await mount();
  expect(screen.getByRole("alert").textContent).toBe("SHA-256 does not match; the file was deleted.");
  await click("Retry download and verification");
  expect(screen.getByText("a download is already running")).toBeTruthy();
});

test("an unsupported platform or a missing engine is stated plainly", async () => {
  hub.status = statusOf({ ready: false, platformSupported: false, assets: [assetOf()] });
  const first = await mount();
  expect(screen.getByRole("alert").textContent).toContain("not supported on this platform");
  expect(screen.queryByRole("button", { name: "Download and verify" })).toBeNull();
  first.unmount();
  hub.status = statusOf({ ready: false, engineBinary: false });
  await mount();
  expect(screen.getByRole("alert").textContent).toContain("engine is missing");
  expect(screen.queryByRole("button", { name: "Download and verify" })).toBeNull();
});

test("the start form requires a workspace and one audio source before calling the hub", async () => {
  await mount();
  expect(screen.getByText("Audio stays on this PC and is never saved. The transcript and excerpts of documents from the workspace are sent to Claude to create cards.")).toBeTruthy();
  expect(screen.getByText("Use headphones to avoid echo.")).toBeTruthy();
  await userEvent.click(screen.getByRole("switch", { name: "My microphone" }));
  await userEvent.click(screen.getByRole("switch", { name: "Computer audio" }));
  await click("Start listening");
  expect(screen.getByText("Pick a workspace.")).toBeTruthy();
  expect(screen.getByText("Turn on at least one audio source.")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: /Workspace/ }).getAttribute("aria-invalid")).toBe("true");
  expect(sent("POST", "")).toHaveLength(0);
  expect(screen.getByText("No past meetings yet.")).toBeTruthy();
});

test("starting sends the chosen workspace, sessions and options and opens the live meeting", async () => {
  const detail = detailOf({ meeting: meetingOf({ id: "m9", state: "starting", prep: "running", startedAt: Date.now() }) });
  hub.routes.set("POST ", () => json(detail, 201));
  await mount();
  expect(screen.getByText("Pick a workspace to choose its sessions.")).toBeTruthy();
  const workspace = screen.getByRole("combobox", { name: /Workspace/ });
  await userEvent.selectOptions(workspace, "api");
  await click(/No sessions/);
  const boxes = screen.getAllByRole("checkbox").filter((node) => node.getAttribute("role") !== "switch");
  expect(boxes.map((node) => node.closest("label")?.textContent)).toEqual(["api/sub", "Refactor auth"]);
  await userEvent.click(screen.getByRole("checkbox", { name: "Refactor auth" }));
  expect(screen.getByRole("button", { name: /1 session/ })).toBeTruthy();
  await click("Clear");
  await userEvent.click(screen.getByRole("checkbox", { name: "Refactor auth" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Refactor auth" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Refactor auth" }));
  await userEvent.type(screen.getByRole("textbox", { name: /Focus/ }), "billing");
  await userEvent.type(screen.getByRole("textbox", { name: /Title/ }), "Sync");
  await userEvent.click(screen.getByRole("switch", { name: "Computer audio" }));
  hub.details.set("m9", detail);
  await click("Start listening");
  expect(sent("POST", "")[0]?.body).toEqual({ workspace: "api", sessionIds: ["s1"], focus: "billing", title: "Sync", listenMe: true, listenOthers: false });
  expect(shows).toEqual(["m9"]);
  expect(screen.getByText("Starting")).toBeTruthy();
  expect(screen.getByText(/Reading the workspace/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Pause" }) as HTMLButtonElement).disabled).toBe(true);
});

test("while the start checks the installed files the button says so", async () => {
  let answer: (response: Response) => void = () => undefined;
  hub.routes.set("POST ", () => new Promise<Response>((resolve) => (answer = resolve)));
  await mount();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: /Workspace/ }), "api");
  await click("Start listening");
  expect((screen.getByRole("button", { name: "Checking the speech files..." }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => answer(json({ error: "the meeting assets are not ready" }, 412)));
  expect(screen.getByRole("button", { name: "Start listening" })).toBeTruthy();
});

test("changing the workspace drops the chosen sessions and a workspace without sessions says so", async () => {
  await mount();
  const workspace = screen.getByRole("combobox", { name: /Workspace/ });
  await userEvent.selectOptions(workspace, "api");
  await click(/No sessions/);
  await userEvent.click(screen.getByRole("checkbox", { name: "Refactor auth" }));
  await userEvent.selectOptions(workspace, "web");
  expect(screen.getByRole("button", { name: /No sessions/ })).toBeTruthy();
  await userEvent.selectOptions(workspace, "");
  expect(screen.getByText("Pick a workspace to choose its sessions.")).toBeTruthy();
});

test("a refused start shows the reason and reloads the status", async () => {
  hub.routes.set("POST ", () => json({ error: "A meeting is already in progress." }, 409));
  await mount();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: /Workspace/ }), "web");
  const before = sent("GET", "/status").length;
  await click("Start listening");
  expect(screen.getByText("A meeting is already in progress.")).toBeTruthy();
  expect(sent("GET", "/status").length).toBe(before + 1);
  expect(shows).toEqual([]);
});

test("a live meeting shows state, elapsed time, levels and notes, and level events re-render only the meter", async () => {
  live(detailOf({ meeting: meetingOf({ startedAt: Date.now() - 65_000, warning: "Default microphone changed.", prep: "failed" }) }));
  await mount();
  expect(screen.getByText("Listening")).toBeTruthy();
  expect(screen.getByLabelText("Elapsed time").textContent).toBe("1:05");
  expect(screen.getByText("Default microphone changed.")).toBeTruthy();
  expect(screen.getByText(/Workspace preparation failed/)).toBeTruthy();
  expect(screen.getByText("No cards yet.")).toBeTruthy();
  expect(screen.getByText("Nothing transcribed yet.")).toBeTruthy();
  expect(screen.getByText("No summary yet.")).toBeTruthy();
  const before = renders.cards;
  await emit({ kind: "level", meetingId: "m1", channel: "me", rms: 0.25 });
  expect(screen.getByRole("meter", { name: "Mic level" }).getAttribute("aria-valuenow")).toBe("50");
  expect(screen.getByRole("meter", { name: "Computer level" }).getAttribute("aria-valuenow")).toBe("0");
  expect(renders.cards).toBe(before);
});

test("pause and resume follow the hub answer and stop ends in the read-only detail", async () => {
  const detail = live();
  const at = (state: Meeting["state"]) => ({ ...detail.meeting, state });
  hub.routes.set("POST /m1/pause", () => json(at("paused")));
  hub.routes.set("POST /m1/resume", () => json(at("listening")));
  hub.routes.set("POST /m1/stop", () => json(at("finishing")));
  await mount();
  await emit({ kind: "level", meetingId: "m1", channel: "me", rms: 1 });
  await click("Pause");
  expect(screen.getByText("Paused")).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Mic level" }).getAttribute("aria-valuenow")).toBe("0");
  await click("Resume");
  expect(screen.getByText("Listening")).toBeTruthy();
  await click("Stop");
  expect(screen.getByText("Finishing")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Stop" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("textbox", { name: "Ask a question" }) as HTMLInputElement).disabled).toBe(true);
  await emit({ kind: "meeting", meeting: { ...at("done"), endedAt: detail.meeting.startedAt + 70_000 } });
  expect(screen.getByRole("button", { name: "Export .md" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
});

test("a failed control keeps the meeting and shows the error", async () => {
  live(detailOf({ meeting: meetingOf({ startedAt: Date.now(), error: "Engine restarted." }) }));
  hub.routes.set("POST /m1/stop", () => json({ error: "engine did not answer" }, 500));
  await mount();
  await click("Stop");
  expect(screen.getByText("engine did not answer")).toBeTruthy();
  expect(screen.getByText("Engine restarted.")).toBeTruthy();
  expect(screen.getByText("Listening")).toBeTruthy();
});

test("transcript lines are upserted once and a delay warning follows the latest segment", async () => {
  live();
  await mount();
  const slow = segmentOf({ id: 1, queueMs: 6000, sttMs: 1200 });
  await emit({ kind: "segment", meetingId: "m1", segment: slow }, { kind: "segment", meetingId: "m1", segment: slow });
  expect(screen.getAllByText("Can we ship on Friday?")).toHaveLength(1);
  expect(document.querySelector(".meet__linemeta")?.textContent).toBe("Others 1:05");
  expect(screen.getByText("Transcription is running 7s behind.")).toBeTruthy();
  await emit({ kind: "segment", meetingId: "m1", segment: segmentOf({ id: 2, channel: "me", text: "Yes." }) });
  expect(screen.queryByText(/behind\./)).toBeNull();
  expect(screen.getByText("Me")).toBeTruthy();
});

test("cards show newest first with pinned on top, announce new ones politely and can be filtered", async () => {
  live(detailOf({ meeting: meetingOf({ startedAt: Date.now() }), cards: [cardOf({ id: "a", question: "Old?", createdAt: 1 }), cardOf({ id: "b", question: "Kept?", createdAt: 2, pinned: true })] }));
  await mount();
  const announcer = document.querySelector("[aria-live='polite']") as HTMLElement;
  expect(announcer.textContent).toBe("");
  await emit({ kind: "card", meetingId: "m1", card: cardOf({ id: "c", question: "Fresh?", createdAt: 3, confidence: "check", depth: "deep", sources: ["docs/plan.md", "src/a.ts"] }) });
  expect(questions()).toEqual(["Kept?", "Fresh?", "Old?"]);
  expect(announcer.textContent).toBe("New card: Fresh?");
  expect(within(card("Fresh?")).getByText("Check")).toBeTruthy();
  expect(within(card("Fresh?")).getByText("deep")).toBeTruthy();
  expect(within(card("Fresh?")).getByText("docs/plan.md")).toBeTruthy();
  await emit({ kind: "card", meetingId: "m1", card: cardOf({ id: "d", question: "Four?", createdAt: 4 }) }, { kind: "card", meetingId: "m1", card: cardOf({ id: "e", question: "Five?", createdAt: 5 }) });
  expect(announcer.textContent).toBe("2 new cards");
  await click("Pinned");
  expect(questions()).toEqual(["Kept?"]);
  expect(screen.getByRole("button", { name: "Pinned" }).getAttribute("aria-pressed")).toBe("true");
  await emit({ kind: "card", meetingId: "m1", card: cardOf({ id: "b", question: "Kept?", createdAt: 2, pinned: false, updatedAt: 50 }) });
  expect(screen.getByText("No pinned cards.")).toBeTruthy();
});

test("card actions pin, unpin, deepen and dismiss through the hub", async () => {
  live(detailOf({ meeting: meetingOf({ startedAt: Date.now() }), cards: [cardOf()] }));
  hub.routes.set("PATCH /m1/cards/c1", (body) => json(cardOf({ updatedAt: 20, ...(body as object) })));
  hub.routes.set("POST /m1/cards/c1/deepen", () => json(cardOf({ updatedAt: 30, depth: "deep", status: "pending", answer: "" })));
  await mount();
  const name = "When do we ship?";
  await click("Pin", card(name));
  expect(sent("PATCH", "/m1/cards/c1")[0]?.body).toEqual({ pinned: true });
  expect(within(card(name)).getByRole("button", { name: "Unpin" }).getAttribute("aria-pressed")).toBe("true");
  hub.routes.set("PATCH /m1/cards/c1", (body) => json(cardOf({ updatedAt: 25, ...(body as object) })));
  await click("Unpin", card(name));
  await click("Go deeper", card(name));
  expect(within(card(name)).getByText("Thinking...")).toBeTruthy();
  expect((within(card(name)).getByRole("button", { name: "Go deeper" }) as HTMLButtonElement).disabled).toBe(true);
  await emit({ kind: "card", meetingId: "m1", card: cardOf({ updatedAt: 40, depth: "deep", answer: "On the 12th." }) });
  expect(within(card(name)).getByText("On the 12th.")).toBeTruthy();
  await emit({ kind: "card", meetingId: "m1", card: cardOf({ updatedAt: 1, answer: "stale" }) });
  expect(within(card(name)).queryByText("stale")).toBeNull();
  hub.routes.set("PATCH /m1/cards/c1", (body) => json(cardOf({ updatedAt: 50, ...(body as object) })));
  await click("Dismiss", card(name));
  expect(sent("PATCH", "/m1/cards/c1").at(-1)?.body).toEqual({ dismissed: true });
  expect(questions()).toEqual([]);
  expect(document.activeElement?.textContent).toBe("Cards");
});

test("a failed card says so and a failed action keeps the card with its error", async () => {
  live(detailOf({ meeting: meetingOf({ startedAt: Date.now() }), cards: [cardOf({ status: "failed", answer: "" })] }));
  await mount();
  const name = "When do we ship?";
  expect(within(card(name)).getByText("Could not answer this question.")).toBeTruthy();
  await click("Dismiss", card(name));
  expect(within(card(name)).getByRole("alert").textContent).toBe("not found");
});

test("asking adds a pending card and clears the box, and a failure keeps the question", async () => {
  live();
  hub.routes.set("POST /m1/ask", () => json(cardOf({ id: "q", origin: "manual", question: "What is the budget?", answer: "", status: "pending", depth: "deep" })));
  await mount();
  const box = screen.getByRole("textbox", { name: "Ask a question" }) as HTMLInputElement;
  const ask = screen.getByRole("button", { name: "Ask" }) as HTMLButtonElement;
  await userEvent.type(box, "   ");
  expect(ask.disabled).toBe(true);
  fireEvent.submit(box.closest("form") as HTMLFormElement);
  expect(sent("POST", "/m1/ask")).toHaveLength(0);
  await userEvent.clear(box);
  await userEvent.type(box, "  What is the budget? {Enter}");
  await flush();
  expect(sent("POST", "/m1/ask")[0]?.body).toEqual({ question: "What is the budget?" });
  expect(box.value).toBe("");
  expect(within(card("What is the budget?")).getByText("Thinking...")).toBeTruthy();
  hub.routes.set("POST /m1/ask", () => json({ error: "the meeting is over" }, 409));
  await userEvent.type(box, "Again?{Enter}");
  await flush();
  expect(screen.getByText("the meeting is over")).toBeTruthy();
  expect(box.value).toBe("Again?");
});

test("the transcript follows new lines until the reader scrolls up, and can jump back", async () => {
  live();
  await mount();
  const region = screen.getByRole("region", { name: "Transcript lines" });
  let top = 0;
  let height = 500;
  Object.defineProperty(region, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(region, "clientHeight", { configurable: true, get: () => 100 });
  Object.defineProperty(region, "scrollTop", { configurable: true, get: () => top, set: (value: number) => (top = value) });
  await emit({ kind: "segment", meetingId: "m1", segment: segmentOf({ id: 1 }) });
  expect(top).toBe(500);
  top = 100;
  fireEvent.scroll(region);
  height = 600;
  await emit({ kind: "segment", meetingId: "m1", segment: segmentOf({ id: 2, text: "More." }) });
  expect(top).toBe(100);
  await click("Jump to latest");
  expect(top).toBe(600);
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
});

test("the summary shows what was decided", async () => {
  live();
  await mount();
  await emit({ kind: "summary", meetingId: "m1", summary: { overview: "We planned the release.", decisions: ["Ship Friday"], actions: ["Write notes"], openQuestions: [], updatedAt: 5 } });
  expect(screen.getByText("We planned the release.")).toBeTruthy();
  expect(screen.getByText("Ship Friday")).toBeTruthy();
  expect(screen.getByText("Write notes")).toBeTruthy();
  expect(screen.queryByText("Open questions")).toBeNull();
});

test("a reconnect refetches the meeting and keeps events that arrive while it loads", async () => {
  const detail = live();
  await mount();
  let release: (response: Response) => void = () => undefined;
  hub.routes.set("GET /m1", () => new Promise<Response>((resolve) => (release = resolve)));
  await emit({ kind: "reconnect" });
  await emit({ kind: "segment", meetingId: "m1", segment: segmentOf({ id: 3, text: "Said while loading." }) });
  await act(async () => release(json({ ...detail, segments: [segmentOf({ id: 2, text: "Missed while offline." })] })));
  await flush();
  expect(screen.getByText("Missed while offline.")).toBeTruthy();
  expect(screen.getByText("Said while loading.")).toBeTruthy();
});

test("a reload that fails after data is shown keeps the screen and says why", async () => {
  await mount();
  hub.routes.set("GET /status", () => json({ error: "hub is restarting" }, 503));
  await emit({ kind: "reconnect" });
  await flush();
  expect(screen.getByText("hub is restarting")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Start a meeting" })).toBeTruthy();
});

test("past meetings stay reachable while a meeting is live", async () => {
  live();
  const old = meetingOf({ id: "m0", title: "Last week", state: "failed", startedAt: 1, endedAt: null });
  hub.meetings = [...hub.meetings, old];
  hub.details.set("m0", detailOf({ meeting: old }));
  await mount();
  expect(screen.getByText("Past meetings (1)")).toBeTruthy();
  await userEvent.click(screen.getByText("Past meetings (1)"));
  await click(/Last week/);
  expect(screen.getByRole("heading", { name: "Last week" })).toBeTruthy();
  await click("Back to meetings");
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  expect(shows).toEqual(["m0", null]);
});

test("history opens a read-only detail that can be exported", async () => {
  finished({
    cards: [cardOf({ question: "Read only?" }), cardOf({ id: "c2", question: "Hidden?", dismissed: true })],
    segments: [segmentOf()],
    meeting: meetingOf({ state: "done", startedAt: 1_000, endedAt: 126_000, focus: "billing", warning: "Echo detected." }),
  });
  hub.routes.set("GET /m1/export", () => new Response("# Release planning", { status: 200 }));
  const create = vi.fn(() => "blob:meeting");
  const revoke = vi.fn();
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  await mount();
  const history = screen.getByRole("region", { name: "Meeting history" });
  expect(within(history).getByText("Done")).toBeTruthy();
  expect(within(history).getByText(/2:05/)).toBeTruthy();
  await click(/Release planning/);
  expect(screen.getByText("Focus: billing")).toBeTruthy();
  expect(screen.getByText("Echo detected.")).toBeTruthy();
  expect(questions()).toEqual(["Read only?"]);
  expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Ask a question" })).toBeNull();
  await click("Export .md");
  expect(names).toEqual(["release-planning.md"]);
  expect(create).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith("blob:meeting");
  hub.routes.set("GET /m1/export", () => new Response("", { status: 500 }));
  await click("Export .md");
  expect(screen.getByText("Export failed (500)")).toBeTruthy();
});

test("delete asks first, can be cancelled, reports a refusal and returns to the list", async () => {
  finished();
  hub.routes.set("DELETE /m1", () => json({ error: "the meeting is still active" }, 409));
  await mount("m1");
  await click("Delete");
  expect(screen.getByRole("dialog", { name: "Delete meeting" }).textContent).toContain('Delete "Release planning"');
  expect(screen.getByRole("dialog").textContent).toContain("This removes it from the Hub. Daily database backups may keep a copy for up to 7 days.");
  await click("Cancel");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sent("DELETE", "/m1")).toHaveLength(0);
  await click("Delete");
  await click("Delete", screen.getByRole("dialog"));
  expect(screen.getByText("the meeting is still active")).toBeTruthy();
  hub.routes.set("DELETE /m1", () => new Response(null, { status: 204 }));
  await click("Delete");
  await click("Delete", screen.getByRole("dialog"));
  expect(shows).toEqual([null]);
  expect(screen.getByText("No past meetings yet.")).toBeTruthy();
});

test("an unknown or deleted meeting offers the way back", async () => {
  await mount("nope");
  expect(screen.getByRole("alert").textContent).toBe("not found");
  await click("Back to meetings");
  expect(screen.getByRole("heading", { name: "Start a meeting" })).toBeTruthy();
});

test("a meeting deleted elsewhere says so", async () => {
  finished();
  await mount("m1");
  await emit({ kind: "deleted", meetingId: "m1" });
  expect(screen.getByRole("alert").textContent).toBe("This meeting was deleted.");
});

test("the stream subscription is released with the view", async () => {
  const view = await mount();
  expect(listeners.size).toBe(1);
  view.unmount();
  expect(listeners.size).toBe(0);
});
