import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveProjectRef, resolveProjectRefs, slugify, SLUG_RE, uniqueSlug } from "../src/operations/project-slug.js";

describe("slugify", () => {
  it("folds accents, lowercases and turns every other run into one hyphen", () => {
    assert.equal(slugify("Acme Retail"), "acme-retail");
    assert.equal(slugify("Ação & Reação!!"), "acao-reacao");
    assert.equal(slugify("  --Café  Crème--  "), "cafe-creme");
    assert.equal(slugify("Q4 2026 / Plan_B"), "q4-2026-plan-b");
  });

  it("falls back to project when nothing usable is left", () => {
    assert.equal(slugify("***"), "project");
    assert.equal(slugify("日本語"), "project");
    assert.equal(slugify(""), "project");
  });

  it("caps the slug at 40 characters without a trailing hyphen and always matches the slug pattern", () => {
    const long = slugify("a".repeat(39) + " b" + " c".repeat(10));
    assert.equal(long, "a".repeat(39));
    assert.equal(slugify("x".repeat(80)).length, 40);
    for (const name of ["Acme Retail", "***", "x".repeat(80), "Ação"]) assert.match(slugify(name), SLUG_RE);
  });
});

describe("uniqueSlug", () => {
  it("returns the base when free and suffixes -2, -3 when taken", () => {
    assert.equal(uniqueSlug("acme", new Set()), "acme");
    assert.equal(uniqueSlug("acme", new Set(["acme"])), "acme-2");
    assert.equal(uniqueSlug("acme", new Set(["acme", "acme-2"])), "acme-3");
  });

  it("keeps the suffixed slug within 40 characters", () => {
    const base = "y".repeat(40);
    const next = uniqueSlug(base, new Set([base]));
    assert.equal(next, `${"y".repeat(38)}-2`);
    assert.match(next, SLUG_RE);
    assert.equal(uniqueSlug(`${"z".repeat(38)}-a`, new Set([`${"z".repeat(38)}-a`])), `${"z".repeat(38)}-2`);
  });
});

describe("resolveProjectRef", () => {
  const projects = [
    { id: "p-1", slug: "acme" },
    { id: "Beta", slug: "beta-site" },
    { id: "acme-2", slug: "other" },
    { id: "gamma", slug: "acme-2" },
  ];

  it("resolves an id exactly, a slug case-insensitively and trimmed, and an id case-insensitively last", () => {
    assert.equal(resolveProjectRef("p-1", projects), "p-1");
    assert.equal(resolveProjectRef("  ACME ", projects), "p-1");
    assert.equal(resolveProjectRef("Beta-Site", projects), "Beta");
    assert.equal(resolveProjectRef("BETA", projects), "Beta");
  });

  it("lets an id win over another project's slug, ignoring case", () => {
    assert.equal(resolveProjectRef("acme-2", projects), "acme-2");
    assert.equal(resolveProjectRef("ACME", [{ id: "b", slug: "acme" }, { id: "Acme", slug: "x" }]), "Acme");
    assert.equal(resolveProjectRef("acme", [{ id: "b", slug: "acme" }, { id: "Acme", slug: "x" }]), "Acme");
  });

  it("keeps an unknown reference untouched", () => {
    assert.equal(resolveProjectRef("  Nope ", projects), "  Nope ");
    assert.deepEqual(resolveProjectRefs(["acme", "nope", "p-1"], projects), ["p-1", "nope", "p-1"]);
  });
});
