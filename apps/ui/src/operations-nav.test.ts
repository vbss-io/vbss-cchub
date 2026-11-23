import { describe, expect, test } from "vitest";
import {
  agentAt,
  AREAS,
  gapsAt,
  hasOwnBack,
  investigationAt,
  needsAt,
  projectAt,
  reportAt,
  SETUP_TABS,
  showArea,
  showHomeView,
  showSetup,
  sourcesAt,
  START,
} from "./operations-nav";

describe("operations navigation", () => {
  test("there are three areas, Home first, and five Setup sections", () => {
    expect(AREAS.map((area) => area.label)).toEqual(["Home", "Projects", "Setup"]);
    expect(SETUP_TABS.map((tab) => tab.label)).toEqual(["Sources", "Agents", "Activity", "Data gaps", "Settings"]);
    expect(START.area).toBe("home");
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
    expect(needsAt({ ...START, reportId: "r1" })).toMatchObject({ area: "home", home: "needs", reportId: null });
  });

  test("only the Home sub views and a report bring their own Back", () => {
    expect(hasOwnBack(START)).toBe(false);
    expect(hasOwnBack(needsAt(START))).toBe(true);
    expect(hasOwnBack(showHomeView(START, "history"))).toBe(true);
    expect(hasOwnBack(reportAt(START, "r1"))).toBe(true);
    expect(hasOwnBack({ ...projectAt(START, "p1"), home: "needs" })).toBe(false);
  });
});
