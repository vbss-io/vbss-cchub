import { describe, expect, test } from "vitest";
import {
  agentAt,
  chainsAt,
  dashboardAt,
  flowAt,
  gapsAt,
  investigationAt,
  MANAGE_AREAS,
  normalizePlace,
  placeLabel,
  reportsAt,
  samePlace,
  sectionOf,
  SECTIONS,
  needsAt,
  projectAt,
  reportAt,
  SETUP_TABS,
  showArea,
  showHomeView,
  showSection,
  showSetup,
  sourcesAt,
  START,
} from "./operations-nav";

describe("operations navigation", () => {
  test("there are four sections, Dashboard first, three Manage areas and six Setup sections", () => {
    expect(SECTIONS.map((section) => section.label)).toEqual(["Dashboard", "Needs you", "Reports", "Manage"]);
    expect(MANAGE_AREAS.map((area) => area.label)).toEqual(["Projects", "Flow", "Setup"]);
    expect(SETUP_TABS.map((tab) => tab.label)).toEqual(["Sources", "Agents", "Chains", "Activity", "Data gaps", "Settings"]);
    expect(START.area).toBe("dashboard");
  });

  test("every place belongs to one section and the old Home redirects to the Dashboard", () => {
    expect(sectionOf(START)).toBe("dashboard");
    expect(sectionOf(needsAt(START))).toBe("needs");
    expect(sectionOf(reportsAt(START))).toBe("reports");
    expect(sectionOf(reportAt(START, "r1"))).toBe("reports");
    expect(sectionOf(projectAt(START, "p1"))).toBe("manage");
    expect(sectionOf(flowAt(START))).toBe("manage");
    expect(sectionOf(sourcesAt(START, null))).toBe("manage");
    const old = showArea({ ...START, area: "projects" }, "home");
    expect(old).toMatchObject({ area: "home", home: "main" });
    expect(normalizePlace(old)).toMatchObject({ area: "dashboard", reportId: null });
    expect(sectionOf(old)).toBe("dashboard");
    expect(normalizePlace(needsAt(START))).toEqual(needsAt(START));
    expect(normalizePlace(reportAt(START, "r1"))).toEqual(reportAt(START, "r1"));
  });

  test("picking a section lands on its place and Manage keeps the area already open", () => {
    expect(showSection(needsAt(START), "dashboard")).toMatchObject({ area: "dashboard", reportId: null });
    expect(showSection(START, "needs")).toMatchObject({ area: "home", home: "needs" });
    expect(showSection(START, "reports")).toMatchObject({ area: "home", home: "history", reportId: null });
    expect(showSection(START, "manage")).toMatchObject({ area: "projects" });
    expect(showSection(flowAt(START), "manage")).toMatchObject({ area: "flow" });
    expect(dashboardAt(START, "alpha")).toMatchObject({ area: "dashboard", dashboardPage: "alpha" });
    expect(dashboardAt({ ...START, dashboardPage: "beta" }).dashboardPage).toBe("beta");
  });

  test("showing Home resets its view and report, other areas keep their state", () => {
    const deep = { ...START, area: "setup" as const, home: "history" as const, reportId: "r1" };
    expect(showArea(deep, "home")).toMatchObject({ area: "home", home: "main", reportId: null });
    expect(showArea(deep, "projects")).toMatchObject({ area: "projects", home: "history", reportId: "r1" });
  });

  test("a Setup section replaces the source filter", () => {
    const filtered = sourcesAt(START, "attention");
    expect(showSetup(filtered, "agents")).toMatchObject({ setup: "agents", sourceFilter: null });
  });

  test("a Home view closes the open report", () => {
    expect(showHomeView({ ...START, reportId: "r1" }, "needs")).toMatchObject({ home: "needs", reportId: null });
  });

  test("each cross link lands in the right area and section", () => {
    expect(reportAt(START, "r1")).toMatchObject({ area: "home", reportId: "r1" });
    expect(reportAt({ ...START, reportId: "r1" }, null).reportId).toBeNull();
    expect(agentAt(START, "a1")).toMatchObject({ area: "setup", setup: "agents", agentId: "a1" });
    expect(projectAt(START, "p1")).toMatchObject({ area: "projects", projectId: "p1" });
    expect(investigationAt(START, "inv1")).toMatchObject({ area: "setup", setup: "activity", investigationId: "inv1" });
    expect(sourcesAt(START, "waiting")).toMatchObject({ area: "setup", setup: "sources", sourceFilter: "waiting" });
    expect(sourcesAt(START, null).sourceFilter).toBeNull();
    expect(gapsAt(START)).toMatchObject({ area: "setup", setup: "gaps" });
    expect(chainsAt(START, "c1")).toMatchObject({ area: "setup", setup: "chains", chainId: "c1" });
    expect(chainsAt({ ...START, chainId: "c1" }, null).chainId).toBeNull();
    expect(flowAt(START)).toMatchObject({ area: "flow" });
    expect(needsAt({ ...START, reportId: "r1" })).toMatchObject({ area: "home", home: "needs", reportId: null });
  });

  test("places are compared by value", () => {
    expect(samePlace(START, { ...START })).toBe(true);
    expect(samePlace(START, reportAt(START, "r1"))).toBe(false);
  });

  test("a place is named for the Back control", () => {
    expect(placeLabel(START)).toBe("Dashboard");
    expect(placeLabel(needsAt(START))).toBe("Needs you");
    expect(placeLabel(showHomeView({ ...START, area: "home" }, "history"))).toBe("Reports");
    expect(placeLabel(showHomeView({ ...START, area: "home" }, "main"))).toBe("Dashboard");
    expect(placeLabel(reportAt(START, "r1"))).toBe("report");
    expect(placeLabel(showArea(START, "projects"))).toBe("Projects");
    expect(placeLabel(projectAt(START, "p1"))).toBe("project");
    expect(placeLabel(sourcesAt(START, null))).toBe("Sources");
    expect(placeLabel(showSetup(sourcesAt(START, null), "activity"))).toBe("Activity");
    expect(placeLabel(showSetup(sourcesAt(START, null), "gaps"))).toBe("Data gaps");
    expect(placeLabel(showSetup(sourcesAt(START, null), "settings"))).toBe("Settings");
    expect(placeLabel(agentAt(START, "a1"))).toBe("agent");
    expect(placeLabel(agentAt(START, null))).toBe("Agents");
    expect(placeLabel(investigationAt(START, "inv1"))).toBe("investigation");
    expect(placeLabel(flowAt(START))).toBe("Flow");
    expect(placeLabel(chainsAt(START, null))).toBe("Chains");
    expect(placeLabel(chainsAt(START, "c1"))).toBe("chain");
  });

  test("a place is named after the item when the lookup knows it, cut at 40 characters", () => {
    const names = {
      report: (id: string) => (id === "r1" ? "Weekly cost review" : id === "long" ? "x".repeat(60) : id === "blank" ? "   " : null),
      project: (id: string) => (id === "p1" ? "Atlas" : null),
      agent: (id: string) => (id === "a1" ? "Cost watcher" : null),
      chain: (id: string) => (id === "c1" ? "Weekly review" : null),
    };
    expect(placeLabel(reportAt(START, "r1"), names)).toBe("Weekly cost review");
    expect(placeLabel(reportAt(START, "long"), names)).toBe(`${"x".repeat(39)}…`);
    expect(placeLabel(projectAt(START, "p1"), names)).toBe("Atlas");
    expect(placeLabel(agentAt(START, "a1"), names)).toBe("Cost watcher");
    expect(placeLabel(chainsAt(START, "c1"), names)).toBe("Weekly review");
    expect(placeLabel(chainsAt(START, "c9"), names)).toBe("chain");
  });

  test("an unknown or blank name falls back to the generic word", () => {
    const names = { report: () => "   ", project: () => null };
    expect(placeLabel(reportAt(START, "r1"), names)).toBe("report");
    expect(placeLabel(projectAt(START, "p9"), names)).toBe("project");
    expect(placeLabel(agentAt(START, "a9"), names)).toBe("agent");
    expect(placeLabel(reportAt(START, "r1"), {})).toBe("report");
  });

  test("places that are not an item keep their section name whatever the lookup says", () => {
    const names = { report: () => "Ignored", project: () => "Ignored", agent: () => "Ignored" };
    expect(placeLabel(START, names)).toBe("Dashboard");
    expect(placeLabel(showArea(START, "projects"), names)).toBe("Projects");
    expect(placeLabel(agentAt(START, null), names)).toBe("Agents");
  });
});
