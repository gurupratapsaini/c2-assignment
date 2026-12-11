import type { DocTeam, Team } from "../domain/types.js";

const TABLE: Readonly<Record<Team, readonly DocTeam[]>> = Object.freeze({
  hr: Object.freeze(["hr", "all"] as DocTeam[]),
  finance: Object.freeze(["finance", "all"] as DocTeam[]),
  general: Object.freeze(["all"] as DocTeam[]),
});

function isKnownTeam(team: string): team is Team {
  return Object.prototype.hasOwnProperty.call(TABLE, team);
}

/** Fail closed: anything not in the table (including "", "HR", "all") gets the empty set. */
export function allowedDocTeams(team: Team | string): ReadonlySet<DocTeam> {
  if (typeof team !== "string" || !isKnownTeam(team)) return Object.freeze(new Set<DocTeam>());
  return Object.freeze(new Set<DocTeam>(TABLE[team]));
}

export function canSee(team: Team | string, docTeam: DocTeam): boolean {
  return allowedDocTeams(team).has(docTeam);
}
