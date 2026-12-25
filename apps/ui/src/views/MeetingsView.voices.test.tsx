import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { assetOf, cardOf, detailOf, meetingOf, segmentOf, statusOf } from "../meetings-fixtures";
import type { MeetingDetail, MeetingMessage, MeetingsStatus } from "../meetings-types";
import { MeetingsView } from "./MeetingsView";

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });

const hub = { status: statusOf(), details: new Map<string, MeetingDetail>(), refuse: false, calls: [] as Call[] };

const listeners = new Set<(message: MeetingMessage) => void>();
const subscribe = (listener: (message: MeetingMessage) => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const emit = async (message: MeetingMessage) => {
  await act(async () => {
    for (const listener of listeners) listener(message);
  });
};

const serve = async (url: string, init?: RequestInit): Promise<Response> => {
  const method = init?.method ?? "GET";
  const path = url.split("/delegation/meetings")[1] ?? url;
  const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
  hub.calls.push({ method, path, body });
  if (method !== "GET") return hub.refuse ? json({ error: "person not found" }, 404) : json(hub.status);
  if (path === "/status") return json(hub.status);
  if (path === "") return json({ meetings: [...hub.details.values()].map((detail) => detail.meeting) });
  const detail = hub.details.get(path.slice(1));
  return detail ? json(detail) : json({ error: "not found" }, 404);
};

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const mount = async (param: string | null = "m1") => {
  render(<MeetingsView workspaces={[]} sessions={{}} subscribe={subscribe} enabled param={param} onShow={() => undefined} />);
  await flush();
  await flush();
};

const press = async (target: HTMLElement) => {
  await userEvent.click(target);
  await flush();
};

const meeting = (overrides: Partial<MeetingDetail> = {}, live = true): MeetingDetail => {
  const detail = detailOf({
    meeting: meetingOf(live ? { startedAt: Date.now() - 5_000 } : { state: "done", endedAt: 90_000 }),
    people: [
      { id: 1, name: "Marina" },
      { id: 2, name: null },
      { id: 3, name: "Otto" },
    ],
    segments: [
      segmentOf({ id: 1, personId: 1, startMs: 1_000, text: "Can we ship on Friday?" }),
      segmentOf({ id: 2, personId: 2, startMs: 2_000, text: "The tests are green." }),
      segmentOf({ id: 3, personId: null, startMs: 3_000, text: "Mm." }),
      segmentOf({ id: 4, channel: "me", startMs: 4_000, text: "I think so." }),
    ],
    ...overrides,
  });
  hub.details.set("m1", detail);
  return detail;
};

const speaker = (name: string, clock: string) => screen.getByRole("button", { name: `${name}, who said the line at ${clock}` });
const dialog = () => screen.getByRole("dialog");
const group = (name: string) => within(dialog()).getByRole("group", { name });
const choices = (name: string) => within(group(name)).getAllByRole("button").map((button) => button.textContent);
const sent = () => hub.calls.filter((call) => call.method !== "GET");

beforeEach(() => {
  hub.status = statusOf();
  hub.details = new Map();
  hub.refuse = false;
  hub.calls = [];
  listeners.clear();
  vi.stubGlobal("fetch", vi.fn(serve));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("each remote line says who spoke, in a steady colour and in text", async () => {
  meeting();
  await mount();
  expect(speaker("Marina", "0:01").textContent).toBe("Marina");
  expect(speaker("Marina", "0:01").className).toContain("meet__who--0");
  expect(speaker("Person 2", "0:02").className).toContain("meet__who--1");
  expect(speaker("Others", "0:03").textContent).toBe("Others");
  expect(speaker("Others", "0:03").className).not.toMatch(/meet__who--\d/);
  expect(screen.queryByRole("button", { name: /who said the line at 0:04/ })).toBeNull();
  expect(screen.getByText("Me").tagName).toBe("STRONG");
  expect(screen.queryByText("Voices are not being told apart.")).toBeNull();
});

test("without people the transcript reads as before, and a live meeting without voices says so", async () => {
  const detail = meeting({ people: [], segments: [segmentOf({ id: 1 })] });
  hub.details.set("m1", { ...detail, meeting: { ...detail.meeting, voices: false } });
  await mount();
  expect(screen.getByText("Others").tagName).toBe("STRONG");
  expect(screen.queryByRole("button", { name: /who said the line/ })).toBeNull();
  expect(screen.getByText("Voices are not being told apart.")).toBeTruthy();
});

test("the menu opens from the keyboard, names a person and returns the focus", async () => {
  meeting();
  await mount();
  speaker("Person 2", "0:02").focus();
  await userEvent.keyboard("{Enter}");
  const input = within(dialog()).getByRole("textbox", { name: "Name" });
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute("maxlength")).toBe("60");
  expect(input.getAttribute("placeholder")).toBe("Name for Person 2");
  expect(speaker("Person 2", "0:02").getAttribute("aria-expanded")).toBe("true");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Nobody (Others)" }));
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(input);
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Save name" }));
  await userEvent.click(input);
  await userEvent.keyboard(" Bia {Enter}");
  await flush();
  expect(sent()).toEqual([{ method: "PATCH", path: "/m1/people/2", body: { name: "Bia" } }]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(speaker("Person 2", "0:02"));
});

test("Escape, a second click and a click outside close the menu", async () => {
  meeting();
  await mount();
  await press(speaker("Marina", "0:01"));
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(speaker("Marina", "0:01"));
  await press(speaker("Marina", "0:01"));
  await press(speaker("Marina", "0:01"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await press(speaker("Marina", "0:01"));
  await userEvent.click(dialog());
  expect(screen.queryByRole("dialog")).toBeTruthy();
  await userEvent.click(screen.getByRole("heading", { name: "Transcript" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sent()).toEqual([]);
});

test("Same person as merges into the chosen one", async () => {
  meeting();
  await mount();
  await press(speaker("Person 2", "0:02"));
  expect(choices("Same person as...")).toEqual(["Marina", "Otto"]);
  await press(within(group("Same person as...")).getByRole("button", { name: "Marina" }));
  expect(sent()).toEqual([{ method: "POST", path: "/m1/people/2/merge", body: { into: 1 } }]);
  await emit({
    kind: "people",
    meetingId: "m1",
    people: [
      { id: 1, name: "Marina" },
      { id: 3, name: "Otto" },
    ],
    segments: [{ id: 2, personId: 1 }],
  });
  expect(speaker("Marina", "0:02")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Person 2,/ })).toBeNull();
});

test("one line can be corrected, also an unlabelled one, and a refusal stays in the menu", async () => {
  meeting();
  await mount();
  await press(speaker("Marina", "0:01"));
  expect(choices("This line is from...")).toEqual(["Person 2", "Otto", "Somebody else", "Nobody (Others)"]);
  await press(within(group("This line is from...")).getByRole("button", { name: "Otto" }));
  await press(speaker("Marina", "0:01"));
  await press(within(dialog()).getByRole("button", { name: "Nobody (Others)" }));
  await press(speaker("Others", "0:03"));
  expect(within(dialog()).queryByRole("textbox")).toBeNull();
  expect(within(dialog()).queryByRole("group", { name: "Same person as..." })).toBeNull();
  expect(choices("This line is from...")).toEqual(["Marina", "Person 2", "Otto", "Somebody else"]);
  await press(within(dialog()).getByRole("button", { name: "Person 2" }));
  expect(sent().map((call) => [call.path, call.body])).toEqual([
    ["/m1/segments/1", { personId: 3 }],
    ["/m1/segments/1", { personId: null }],
    ["/m1/segments/3", { personId: 2 }],
  ]);
  hub.refuse = true;
  await press(speaker("Person 2", "0:02"));
  await press(within(group("Same person as...")).getByRole("button", { name: "Otto" }));
  expect(within(dialog()).getByRole("alert").textContent).toContain("Could not merge the two people. Person not found.");
  await press(within(group("This line is from...")).getByRole("button", { name: "Otto" }));
  expect(within(dialog()).getByRole("alert").textContent).toContain("Could not correct the line.");
  await press(within(dialog()).getByRole("button", { name: "Save name" }));
  expect(within(dialog()).getByRole("alert").textContent).toContain("Could not save the name.");
});

test("Somebody else asks the Hub for a new person and says that similar lines move while it is live", async () => {
  meeting();
  await mount();
  await press(speaker("Marina", "0:01"));
  const option = within(group("This line is from...")).getByRole("button", { name: "Somebody else" });
  expect(document.getElementById(option.getAttribute("aria-describedby")!)?.textContent).toBe("Similar lines follow as this person speaks more.");
  await press(option);
  expect(sent()).toEqual([{ method: "PATCH", path: "/m1/segments/1", body: { personId: "new" } }]);
  expect(screen.queryByRole("dialog")).toBeNull();
  await emit({ kind: "people", meetingId: "m1", people: [{ id: 1, name: "Marina" }, { id: 10_000, name: null, number: 4 }], segments: [{ id: 1, personId: 10_000 }] });
  expect(speaker("Person 4", "0:01").textContent).toBe("Person 4");
  await press(speaker("Person 4", "0:01"));
  expect(within(dialog()).getByRole("textbox", { name: "Name" }).getAttribute("placeholder")).toBe("Name for Person 4");
});

test("a late label never changes who the open menu is about", async () => {
  meeting();
  await mount();
  await press(speaker("Person 2", "0:02"));
  await userEvent.type(within(dialog()).getByRole("textbox", { name: "Name" }), "Bia");
  await emit({ kind: "people", meetingId: "m1", people: hub.details.get("m1")!.people, segments: [{ id: 2, personId: 3 }] });
  expect(within(dialog()).getByRole("textbox", { name: "Name" })).toHaveProperty("value", "Bia");
  await press(within(dialog()).getByRole("button", { name: "Save name" }));
  expect(sent()[0]?.path).toBe("/m1/people/2");
  await press(speaker("Otto", "0:02"));
  await emit({ kind: "people", meetingId: "m1", people: [{ id: 1, name: "Marina" }], segments: [] });
  expect(within(dialog()).queryByRole("textbox")).toBeNull();
  expect(choices("This line is from...")).toEqual(["Marina", "Somebody else", "Nobody (Others)"]);
});

test("the transcript stays put while the menu is open", async () => {
  meeting();
  await mount();
  const scroll = screen.getByRole("region", { name: "Transcript lines" });
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 900 });
  await press(speaker("Marina", "0:01"));
  scroll.scrollTop = 10;
  await emit({ kind: "segment", meetingId: "m1", segment: segmentOf({ id: 5, startMs: 5_000 }) });
  expect(scroll.scrollTop).toBe(10);
  fireEvent.keyDown(dialog(), { key: "Escape" });
  await flush();
  expect(scroll.scrollTop).toBe(900);
});

test("a card says who asked, live and afterwards, and follows a rename", async () => {
  meeting({
    cards: [
      cardOf({ id: "a", question: "Ship on Friday?", segmentId: 1 }),
      cardOf({ id: "b", question: "Are tests green?", segmentId: 2 }),
      cardOf({ id: "c", question: "Unknown voice?", segmentId: 3 }),
      cardOf({ id: "d", question: "Typed question?", segmentId: null }),
      cardOf({ id: "e", question: "Prepared one?", origin: "prep", pinned: true, segmentId: null }),
    ],
  });
  await mount();
  const card = (name: string) => screen.getByRole("article", { name });
  expect(within(card("Ship on Friday?")).getByText("Asked by Marina")).toBeTruthy();
  expect(within(card("Are tests green?")).getByText("Asked by Person 2")).toBeTruthy();
  for (const name of ["Unknown voice?", "Typed question?", "Prepared one?"]) expect(within(card(name)).queryByText(/Asked by/)).toBeNull();
  await emit({ kind: "people", meetingId: "m1", people: [{ id: 1, name: "Marta" }], segments: [] });
  expect(within(card("Ship on Friday?")).getByText("Asked by Marta")).toBeTruthy();
});

test("in a finished meeting Somebody else changes that line only and promises nothing more", async () => {
  meeting({}, false);
  await mount();
  await press(speaker("Marina", "0:01"));
  const option = within(dialog()).getByRole("button", { name: "Somebody else" });
  expect(option.getAttribute("aria-describedby")).toBeNull();
  expect(within(dialog()).queryByText("Similar lines follow as this person speaks more.")).toBeNull();
  await press(option);
  expect(sent()).toEqual([{ method: "PATCH", path: "/m1/segments/1", body: { personId: "new" } }]);
});

test("a finished meeting keeps names, the menu and who asked", async () => {
  meeting({ cards: [cardOf({ question: "Ship on Friday?", segmentId: 1 })] }, false);
  await mount();
  expect(screen.getByText("Asked by Marina")).toBeTruthy();
  expect(screen.queryByText("Voices are not being told apart.")).toBeNull();
  await press(speaker("Marina", "0:01"));
  expect(dialog()).toBeTruthy();
});

const voiceAssets = (state: "missing" | "downloading" | "ready" | "invalid", error: string | null = null) => [
  assetOf({ state: "ready" }),
  assetOf({ id: "voice-runtime", name: "Speech runtime", publisher: "Microsoft", url: "https://github.com/microsoft/x.zip", sizeBytes: 90 * 1024 * 1024, optional: true, state, error }),
  assetOf({ id: "voice-model", name: "Voice model", publisher: "3D-Speaker", url: "https://github.com/k2-fsa/x.onnx", sizeBytes: 27 * 1024 * 1024, optional: true, state }),
];

const voices = () => screen.getByRole("heading", { name: "Tell voices apart" }).closest("section") as HTMLElement;

test("the voice files are offered apart, with size and source, and downloaded only on a click", async () => {
  hub.status = statusOf({ assets: voiceAssets("missing") });
  await mount(null);
  expect(screen.getByRole("heading", { name: "Start a meeting" })).toBeTruthy();
  const panel = voices();
  expect(within(panel).getByText(/Voices are compared only during the meeting and nothing about them is saved\./)).toBeTruthy();
  for (const text of ["Microsoft", "3D-Speaker", "90.0 MB", "27.0 MB"]) expect(within(panel).getByText(text)).toBeTruthy();
  expect(within(panel).getAllByText("github.com")).toHaveLength(2);
  expect(sent()).toEqual([]);
  hub.status = statusOf({ assets: voiceAssets("downloading") });
  await press(within(panel).getByRole("button", { name: "Download voice files (117.0 MB)" }));
  expect(sent()).toEqual([{ method: "POST", path: "/assets/install", body: { confirm: true, voices: true } }]);
  await press(within(voices()).getByRole("button", { name: "Cancel download" }));
  expect(sent().at(-1)?.path).toBe("/assets/cancel");
  await emit({ kind: "assets", status: statusOf({ assets: voiceAssets("invalid", "the checksum does not match") }) });
  expect(within(voices()).getByRole("button", { name: "Retry the voice files" })).toBeTruthy();
  await emit({ kind: "assets", status: statusOf({ voicesReady: true, assets: voiceAssets("ready") }) });
  expect(within(voices()).getByText("Ready")).toBeTruthy();
  expect(within(voices()).queryByRole("button")).toBeNull();
});

test("the required setup leaves the voice files out, and one download waits for the other", async () => {
  hub.status = statusOf({ ready: false, assets: [assetOf(), ...voiceAssets("downloading").slice(1)] });
  await mount(null);
  const setup = screen.getByRole("heading", { name: "Set up Meetings" }).closest("section") as HTMLElement;
  expect(within(setup).queryByText("Voice model")).toBeNull();
  expect(within(setup).getByRole("button", { name: "Download and verify" })).toHaveProperty("disabled", true);
  await emit({ kind: "assets", status: statusOf({ ready: false, assets: [assetOf({ state: "downloading" }), ...voiceAssets("missing").slice(1)] }) });
  expect(within(voices()).getByRole("button", { name: /Download voice files/ })).toHaveProperty("disabled", true);
});

test("a refused voice download says why, and an unsupported PC is not offered it", async () => {
  hub.status = statusOf({ assets: voiceAssets("missing") });
  await mount(null);
  hub.refuse = true;
  await press(within(voices()).getByRole("button", { name: /Download voice files/ }));
  expect(within(voices()).getByRole("alert").textContent).toContain("Could not start the download.");
  const unsupported: MeetingsStatus = statusOf({ platformSupported: false, assets: voiceAssets("missing") });
  await emit({ kind: "assets", status: unsupported });
  expect(screen.queryByRole("heading", { name: "Tell voices apart" })).toBeNull();
});
