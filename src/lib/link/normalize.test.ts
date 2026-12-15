import { afterEach, describe, expect, test } from "vitest";
import { hasUsableEmployer, isNonRole, roleSimilarity, roleTokens, sameEmployer, setOwnerAliases } from "./normalize";

// The Review page uses this to decide whether "New application" would be named after a company.
// It must agree with the Linker, which sends these same strings to Review as "unresolved".
describe("hasUsableEmployer", () => {
  test.each([
    "Alderwood",
    "Dunmore / Everly",
    "Hewlett Packard Enterprise (HPE)",
    "KVG? (brand/organization not explicit in body)",
    "Acme via Greenhouse",
  ])("%j names an employer", (raw) => {
    expect(hasUsableEmployer(raw)).toBe(true);
  });

  test.each([
    null,
    "",
    "iCIMS",
    "LinkedIn",
    "talentpluto",
    "Pluto (YC) via Pluto",
    "[company name]",
    "the role you applied to through Pluto (via Pluto)",
    "ZipRecruiter (alert) – multiple job listings; not a single employer",
    "AI Engineer I (role) not an employer; extract real employer from body is null",
  ])("%j names no employer", (raw) => {
    expect(hasUsableEmployer(raw)).toBe(false);
  });
});

// A verification mail's "role" is a sentence about a code. A job title that holds the same words is a role.
describe("isNonRole: security code", () => {
  test.each([
    "Your security code",
    "Security code for your application to Ironwood Create",
    "security code",
  ])("%j is no role", (role) => {
    expect(isNonRole(role, "Ironwood Create")).toBe(true);
  });

  test.each([
    "Security Code Reviewer",
    "Senior Security Code Auditor",
  ])("%j is a role", (role) => {
    expect(isNonRole(role, "Acme")).toBe(false);
  });
});

// Pipeline cards whose "role" was a line from the email, not a job title (shapes from real rows,
// names invented). A card like this has no role to compare, so a rejection could never match it.
describe("isNonRole: a step in the process, not a job", () => {
  test.each([
    ["Larkspur Global - Application Next Steps", "Larkspur Global Hospitality"],
    ["Interview for Next Round with VP of Engineering", "Orbit"],
    ["interview invitation", "Brightfen"],
    ["Schedule an interview to move forward in the process", "Fernway"],
    ["Technical Assessment", "Quillon"],
    ["Juniper Fellowship Application", "Juniper Fellowship"],
    ["Brightfen Assessment", "Brightfen"],
  ])("%j is no role", (role, employer) => {
    expect(isNonRole(role, employer)).toBe(true);
  });

  // Titles that hold the same words must stay roles.
  test.each([
    ["Application Security Engineer", "Acme"],
    ["Assessment Developer", "Acme"],
    ["Interview Scheduling Coordinator", "Acme"],
    ["Schedule Coordinator", "Acme"],
    ["Next Generation Platform Engineer", "Acme"],
    ["Technical Assessment Engineer", "Acme"],
    ["Juniper Fellowship Application Engineer", "Juniper Fellowship"],
  ])("%j is a role", (role, employer) => {
    expect(isNonRole(role, employer)).toBe(false);
  });
});

describe("roleTokens: the word Interview is not part of a title", () => {
  test("'Jr. AI Engineer Interview' is the same title as 'Junior AI Engineer'", () => {
    expect(roleTokens("Jr. AI Engineer Interview")).toEqual(roleTokens("Junior AI Engineer"));
    expect(roleSimilarity("Junior AI Engineer", "Jr. AI Engineer Interview")).toBe(1);
  });
});

// A requisition code and a department in front of the title are not a different job. One extra segment
// is a team, which does tell openings apart, so that stays a loose match.
describe("roleSimilarity: a title behind a requisition code and a department", () => {
  const behind = "20417 IT - NWHS - Data Platform Architect - AI Engineer";
  const title = "Data Platform Architect - AI Engineer";

  test("the same title with a code and a department in front counts as the same role, both ways round", () => {
    expect(roleSimilarity(behind, title)).toBeGreaterThanOrEqual(0.8);
    expect(roleSimilarity(title, behind)).toBeGreaterThanOrEqual(0.8);
  });

  test("a single team in front is a different opening", () => {
    expect(roleSimilarity("Security - Software Engineer Intern", "Software Engineer Intern")).toBeLessThan(0.8);
  });

  test("a qualifier after the title is a different opening", () => {
    expect(roleSimilarity("Software Engineer Intern - Security", "Software Engineer Intern")).toBeLessThan(0.8);
  });

  test("a code and a department in front of a different title is still a different role", () => {
    expect(roleSimilarity("20417 IT - NWHS - Data Engineer II - AI", title)).toBeLessThan(0.8);
  });

  test("a title too short to be sure of is not matched this way", () => {
    expect(roleSimilarity("20417 IT - NWHS - AI Engineer", "AI Engineer")).toBeLessThan(0.8);
  });

  test("a different term in front stays a hard zero", () => {
    expect(roleSimilarity("R-1 - Fall 2026 - Software Engineer Intern - Core", "Summer 2026 Software Engineer Intern - Core")).toBe(0);
  });
});

// The owner's own aliases live in their database, never in the source. Names here are invented.
describe("roleSimilarity: tags and places on a title do not make it another role", () => {
  test.each([
    ["Intern - Gen AI Research Engineer (Hiring Now!)", "Intern - Gen AI Research Engineer"],
    ["Data Scientist - Remote", "Data Scientist"],
    ["Data Scientist (Remote)", "Data Scientist"],
    ["Software Engineer II (Urgent)", "Software Engineer II"],
    ["Software Engineer II - Urgently Hiring", "Software Engineer II"],
    ["Software Engineer, Platform - Saint Paul, MN, USA", "Software Engineer, Platform"],
    ["Backend Engineer - Austin, TX", "Backend Engineer"],
    ["ML Engineer - Hybrid", "ML Engineer"],
    ["Data Engineer (Remote - US)", "Data Engineer"],
    ["Data Engineer (Remote, USA)", "Data Engineer"],
    ["Engineering Roles", "Engineering"],
  ])("%s is %s", (a, b) => {
    expect(roleSimilarity(a, b)).toBeGreaterThanOrEqual(0.8);
  });

  test.each([
    ["Backend Engineer - Austin, TX", "Backend Engineer - Denver, CO"],
    ["Senior AI Engineer 2026 - US", "Senior AI Engineer 2027 - US"],
    ["Software Engineer Intern (AI / ML) - Summer 2027", "Software Engineer Intern (Core Engineering/Security)"],
    ["Junior Software Engineer - Brightfen Residency", "AI Operations - Brightfen Residency"],
    ["Data Scientist - Engineer, AI", "Data Scientist"],
  ])("%s is not %s", (a, b) => {
    expect(roleSimilarity(a, b)).toBeLessThan(0.8);
  });
});

describe("roleSimilarity: plurals, a cohort on one side, the assessment's name, internships", () => {
  test.each([
    ["2027 Kestrel Fellow", "Kestrel Fellows"],
    ["Kestrel Fellows Coding Assessment (Industry Coding Assessment)", "Kestrel Fellows"],
    ["Data Scientist Coding Assessment", "Data Scientist"],
    ["SWE Intern Summer 2027", "SWE Intern"],
    ["Business Analysts", "Business Analyst"],
    ["New Grads", "New Grads"],
    ["New Grads", "New Grad"],
  ])("%s is %s", (a, b) => {
    expect(roleSimilarity(a, b)).toBeGreaterThanOrEqual(0.8);
  });

  test.each([
    ["Kestrel Fellows MechE Assessment (Mechanical Engineer Assessment)", "Kestrel Fellows"],
    ["SWE Intern Summer 2026", "SWE Intern Summer 2027"],
    ["AI/ML Software Engineer", "Software Engineer (AI/ML) Intern"],
    ["Software Engineer", "Software Engineer Intern"],
    ["2027 Intern - IT - Data Platform Engineer", "Data Platform Engineer"],
    ["Software Development Engineer (Test)", "Software Development Engineer"],
    ["Software Engineer (Test Automation)", "Software Engineer"],
  ])("%s is not %s", (a, b) => {
    expect(roleSimilarity(a, b)).toBeLessThan(0.8);
  });

  test.each([
    ["2027 Summer Intern - AI/ML Engineer, Autonomous Vehicle: Simulation", "2027 Summer Intern – AI/ML Engineer, Autonomous Vehicles: Simulation (PhD)"],
    ["Software Engineer", "Software Engineer (PhD)"],
    ["Machine Learning Engineer", "Machine Learning Engineer, Ph.D."],
  ])("%s and %s are two openings", (a, b) => {
    expect(roleSimilarity(a, b)).toBeLessThan(0.5);
  });

  test("two PhD titles, or two of nothing but stop words, still compare as usual", () => {
    expect(roleSimilarity("Research Scientist (PhD)", "Research Scientist, PhD")).toBeGreaterThanOrEqual(0.8);
    expect(roleSimilarity("New Grad", "Interview")).toBe(0);
  });

  test("a test run's id or a portal name is not a role", () => {
    expect(isNonRole("llm-base-refactoring-test-94dad356-20260913", "Brightfen")).toBe(true);
    expect(isNonRole("Cloudvane Application", "Alderwood")).toBe(true);
    expect(isNonRole("Software Engineer Application", "Alderwood")).toBe(false);
    expect(isNonRole("full-stack-engineer", "Alderwood")).toBe(false);
  });
});

describe("owner aliases: one company spelled two ways in the owner's mail", () => {
  afterEach(() => setOwnerAliases([]));

  test("an alias the owner's database holds makes the two spellings one employer", () => {
    expect(sameEmployer("Tidewater Roads, LLC", "Harbor Camp")).toBe(false);
    setOwnerAliases([{ alias: "Tidewater Roads, LLC", employer: "Harbor Camp" }]);
    expect(sameEmployer("Tidewater Roads, LLC", "Harbor Camp")).toBe(true);
    expect(sameEmployer("TIDEWATER ROADS", "Harbor Camp Inc.")).toBe(true);
  });

  test("a sender's team name can be an alias", () => {
    setOwnerAliases([{ alias: "The VX People Ops Team", employer: "The Vexley Index" }]);
    expect(sameEmployer("The VX People Ops Team", "Vexley Index")).toBe(true);
  });

  test("an alias joins only the two names it names", () => {
    setOwnerAliases([{ alias: "Tidewater Roads, LLC", employer: "Harbor Camp" }]);
    expect(sameEmployer("Tidewater", "Harbor Camp")).toBe(false);
    expect(sameEmployer("Tidewater Roads", "Harbor Camp Credit Union")).toBe(false);
  });

  test("an alias onto a name the built-in list knows resolves through it", () => {
    setOwnerAliases([{ alias: "Fairlight Talent Team", employer: "HPE" }]);
    expect(sameEmployer("Fairlight Talent Team", "Hewlett Packard Enterprise")).toBe(true);
  });

  test("loading a new set replaces the old one", () => {
    setOwnerAliases([{ alias: "Tidewater Roads", employer: "Harbor Camp" }]);
    setOwnerAliases([]);
    expect(sameEmployer("Tidewater Roads", "Harbor Camp")).toBe(false);
  });
});
