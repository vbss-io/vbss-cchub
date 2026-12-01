import { describe, expect, test } from "vitest";
import {
  ACTIVITY_KIND_LABEL,
  ACTIVITY_KINDS,
  consultOptions,
  INVESTIGATION_STATUS_LABEL,
  INVESTIGATION_STATUS_TONE,
  isQueued,
  linkedReportIds,
  linkedRunIds,
  MESSAGE_KIND_LABEL,
  pastProposals,
  pendingProposals,
  PROPOSAL_STATUS_LABEL,
  PROPOSAL_STATUS_TONE,
  PERMISSION_EXPLANATION,
  PERMISSION_LABEL,
  PERMISSION_LEVELS,
  PROPOSAL_APPROVAL_WARNING,
  promptPreview,
  SEVERITY_LABEL,
  SEVERITY_TONE,
  shortId,
  statusLabel,
  statusTone,
  talkedRows,
  unreadNotifications,
} from "./operations-collab";
import { agent, notification, NOW, proposal } from "./test-support/operations-fixtures";

describe("activity labels", () => {
  test("every kind has a label", () => {
    expect(ACTIVITY_KINDS.map((kind) => ACTIVITY_KIND_LABEL[kind])).toEqual(["Run", "Collection", "Message", "Decision", "Notification", "Proposal", "Chain"]);
  });

  test("a waiting status reads as queued and the others are capitalised with spaces", () => {
    expect(statusLabel("waiting")).toBe("Queued");
    expect(statusLabel("ok")).toBe("New data");
    expect(statusLabel("unchanged")).toBe("No change");
    expect(statusLabel("completed")).toBe("Completed");
    expect(statusLabel("decision-request")).toBe("Decision request");
  });

  test("statuses map to a tone and anything unknown is muted", () => {
    expect(statusTone("completed")).toBe("go");
    expect(statusTone("pending")).toBe("pend");
    expect(statusTone("failed")).toBe("hold");
    expect(statusTone("unread")).toBe("hold");
    expect(statusTone("read")).toBe("muted");
    expect(statusTone("something-new")).toBe("muted");
    expect(statusTone(null)).toBe("muted");
  });

  test("investigation, message, proposal and severity vocabularies are complete", () => {
    expect(Object.values(INVESTIGATION_STATUS_LABEL)).toEqual(["Open", "Answered", "Partial", "Closed"]);
    expect(INVESTIGATION_STATUS_TONE.partial).toBe("hold");
    expect(MESSAGE_KIND_LABEL["decision-request"]).toBe("Decision request");
    expect(Object.keys(MESSAGE_KIND_LABEL)).toHaveLength(6);
    expect(Object.values(PROPOSAL_STATUS_LABEL)).toEqual(["Pending", "Approved", "Rejected"]);
    expect(PROPOSAL_STATUS_TONE.approved).toBe("go");
    expect(Object.values(SEVERITY_LABEL)).toEqual(["Info", "Warning", "Critical"]);
    expect(SEVERITY_TONE.critical).toBe("hold");
  });
});

describe("permissions wording", () => {
  test("the two levels are explained in plain words", () => {
    expect(PERMISSION_LEVELS).toEqual(["read", "hub-actions"]);
    expect(PERMISSION_LABEL).toEqual({ read: "Read only", "hub-actions": "Hub actions" });
    expect(PERMISSION_EXPLANATION["hub-actions"]).toContain("create decisions, notify you, open investigations and propose delegations that you approve");
    expect(PERMISSION_EXPLANATION.read).toContain("cannot change anything");
  });

  test("the approval warning names the workspace", () => {
    expect(PROPOSAL_APPROVAL_WARNING("main")).toContain('delegated task in the workspace "main"');
  });
});

describe("consult options", () => {
  const agents = [agent({ id: "a1", name: "One" }), agent({ id: "a2", name: "Two" }), agent({ id: "a3", name: "Three", state: "archived" })];

  test("never offers the agent itself or archived agents", () => {
    expect(consultOptions(agents, "a1", [])).toEqual([{ id: "a2", label: "Two" }]);
  });

  test("keeps an archived agent that is already selected, marked as archived", () => {
    expect(consultOptions(agents, "a1", ["a3"])).toEqual([
      { id: "a2", label: "Two" },
      { id: "a3", label: "Three (archived)" },
    ]);
  });

  test("a new agent has no self to exclude", () => {
    expect(consultOptions(agents, null, []).map((option) => option.id)).toEqual(["a1", "a2"]);
  });

  test("an agent that came without its state is offered", () => {
    const partial = [{ id: "a9", name: "Partial" }] as unknown as typeof agents;
    expect(consultOptions(partial, "a1", [])).toEqual([{ id: "a9", label: "Partial" }]);
  });
});

describe("talked with and links", () => {
  test("rows are ordered by how much was said, then by id, and a missing list is empty", () => {
    expect(
      talkedRows([
        { agentId: "b", asked: 1, answered: 0 },
        { agentId: "a", asked: 1, answered: 0 },
        { agentId: "c", asked: 2, answered: 3 },
      ]).map((row) => row.agentId),
    ).toEqual(["c", "a", "b"]);
    expect(talkedRows(undefined)).toEqual([]);
  });

  test("linked runs keep the root first and drop duplicates and gaps", () => {
    expect(linkedRunIds("r1", [{ runId: "r2" }, { runId: null }, { runId: "r1" }, { runId: "r2" }])).toEqual(["r1", "r2"]);
    expect(linkedRunIds(null, [{ runId: "r3" }])).toEqual(["r3"]);
  });

  test("linked reports come from the message refs without duplicates", () => {
    expect(linkedReportIds([{ refs: { reportId: "rep1" } }, { refs: {} }, { refs: { reportId: null } }, { refs: { reportId: "rep1" } }, { refs: { reportId: "rep2" } }])).toEqual(["rep1", "rep2"]);
  });

  test("an id is shortened to eight characters", () => {
    expect(shortId("0123456789abcdef")).toBe("01234567");
    expect(shortId("abc")).toBe("abc");
  });
});

describe("proposals, notifications and run queueing", () => {
  test("past proposals are the decided ones, the most recently decided first", () => {
    const past = pastProposals([
      proposal({ id: "pending" }),
      proposal({ id: "old", status: "approved", decidedAt: NOW - 500, createdAt: NOW - 900 }),
      proposal({ id: "new", status: "rejected", decidedAt: NOW - 100, createdAt: NOW - 800 }),
      proposal({ id: "undated", status: "rejected", decidedAt: null, createdAt: NOW - 300 }),
    ]);
    expect(past.map((item) => item.id)).toEqual(["new", "undated", "old"]);
  });

  test("pending proposals and unread notifications are filtered", () => {
    expect(pendingProposals([proposal({ id: "a" }), proposal({ id: "b", status: "rejected" })]).map((item) => item.id)).toEqual(["a"]);
    expect(unreadNotifications([notification({ id: "a" }), notification({ id: "b", readAt: NOW })]).map((item) => item.id)).toEqual(["a"]);
    const fact = (id: string, createdAt: number, extra: Record<string, unknown> = {}) => notification({ id, createdAt, projectId: "p1", pinKey: "pin-1", ...extra });
    expect(unreadNotifications([fact("old", 1), fact("new", 5), fact("other", 3, { pinKey: "pin-2" }), fact("plain", 2, { pinKey: null }), fact("plain2", 4, { pinKey: null }), fact("read", 9, { readAt: NOW })]).map((item) => item.id)).toEqual(["new", "plain2", "other", "plain"]);
  });

  test("a run is queued when the hub says so or its status is waiting", () => {
    expect(isQueued(true, "analyzing")).toBe(true);
    expect(isQueued(undefined, "waiting")).toBe(true);
    expect(isQueued(false, "analyzing")).toBe(false);
    expect(isQueued(undefined, "analyzing")).toBe(false);
  });

  test("a prompt preview flattens whitespace and clips with an ellipsis", () => {
    expect(promptPreview("one\n\n  two   three")).toBe("one two three");
    expect(promptPreview("x".repeat(200))).toBe(`${"x".repeat(159)}…`);
    expect(promptPreview("abcdef", 4)).toBe("abc…");
  });
});
