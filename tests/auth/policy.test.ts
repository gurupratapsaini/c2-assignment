import { describe, expect, it } from "vitest";
import { allowedDocTeams, canSee } from "../../src/config/policy.js";

describe("AccessPolicy", () => {
  it("P1: hr sees hr and all", () => {
    expect([...allowedDocTeams("hr")].sort()).toEqual(["all", "hr"]);
  });
  it("P2: finance sees finance and all", () => {
    expect([...allowedDocTeams("finance")].sort()).toEqual(["all", "finance"]);
  });
  it("P3: general sees only all", () => {
    expect([...allowedDocTeams("general")]).toEqual(["all"]);
  });
  it("P4: unknown teams get nothing (fail closed)", () => {
    for (const t of ["HR", "all", "", "admin", "constructor", "__proto__"]) {
      expect(allowedDocTeams(t).size).toBe(0);
    }
  });
  it("P5: canSee", () => {
    expect(canSee("finance", "hr")).toBe(false);
    expect(canSee("finance", "all")).toBe(true);
    expect(canSee("hr", "hr")).toBe(true);
  });
  it("returns copies that cannot change the table", () => {
    const s = allowedDocTeams("general") as Set<string>;
    s.add("hr");
    expect(allowedDocTeams("general").has("hr")).toBe(false);
  });
});
