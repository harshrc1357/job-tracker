// The Linker on assessment chains, end to end through planLinks. Scenario ids point at
// docs/assessment-link-patterns.md.

import { describe, expect, test } from "vitest";
import { planLinks, type LinkableEmail, type TrackedApplication } from "@/lib/link/planLinks";
import { kindOf } from "@/lib/link/kindOf";
import type { ChainEmail } from "./group";
import type { AssessmentSignal } from "./signal";

const day = (n: number, h = 12) => new Date(Date.UTC(2026, 8, 1 + n, h));

const signal = (over: Partial<AssessmentSignal> = {}): AssessmentSignal => ({
  event: "invite", vendor: null, testName: null, roleHint: null, reqIds: [], tokens: [], baseSubject: "", broadcast: false, ...over,
});

let nextId = 1000;
const mail = (over: Partial<LinkableEmail> & { assessment?: AssessmentSignal } = {}): LinkableEmail => ({
  emailId: nextId++,
  threadId: null,
  employer: "Alderwood",
  role: null,
  via: null,
  kind: "assessment",
  fromMe: false,
  receivedAt: day(0),
  round: null,
  assessment: signal(),
  ...over,
});

const app = (over: Partial<TrackedApplication> = {}): TrackedApplication => ({
  id: 1, employer: "Alderwood", role: "Data Engineer", stage: "Applied", rejected: false, appliedAt: day(0, 8), firstSeenAt: day(0, 8),
  threadIds: [], via: null, round: 0, flags: [], lastActivityAt: day(0, 8), ...over,
});

const history = (over: Partial<ChainEmail> = {}): ChainEmail => ({
  emailId: nextId++, threadId: "t-invite", receivedAt: day(0, 9), fromMe: false, employer: "Alderwood", role: null, applicationId: 1, signal: signal(), ...over,
});

const only = (plan: ReturnType<typeof planLinks>) => plan.results[plan.results.length - 1];

describe("follow-ups find their invite", () => {
  test("a role-less vendor reminder in a new thread joins the test that vendor sent (B6)", () => {
    const apps = [app({ id: 1, role: "Data Engineer" }), app({ id: 2, role: "Product Designer" })];
    const plan = planLinks(
      [mail({ employer: null, threadId: "t-new", receivedAt: day(3), assessment: signal({ event: "reminder", vendor: "Hireflix" }) })],
      apps,
      [],
      [history({ applicationId: 2, signal: signal({ vendor: "Hireflix" }) })],
    );
    expect(only(plan)).toMatchObject({ outcome: "attached", applicationId: 2, flagged: true });
    expect(only(plan).evidence).toMatch(/same test platform/);
  });

  test("the test link picks the right one of two roles at one employer (B4)", () => {
    const apps = [app({ id: 1, role: "Data Engineer" }), app({ id: 2, role: "Product Designer" })];
    const plan = planLinks(
      [mail({ threadId: "t-new", receivedAt: day(3), assessment: signal({ event: "expiring", tokens: ["interview.alderwood.com/abc12345"] }) })],
      apps,
      [],
      [history({ applicationId: 2, signal: signal({ tokens: ["interview.alderwood.com/abc12345"] }) })],
    );
    expect(only(plan)).toMatchObject({ outcome: "attached", applicationId: 2, flagged: false });
  });

  test("an invite and its reminder in one batch: the reminder follows the invite", () => {
    const plan = planLinks(
      [
        mail({ threadId: "t1", role: "Data Engineer", receivedAt: day(1), assessment: signal({ vendor: "Criteria" }) }),
        mail({ employer: null, threadId: "t2", receivedAt: day(2), assessment: signal({ event: "reminder", vendor: "Criteria" }) }),
      ],
      [app({ id: 1, role: "Data Engineer" }), app({ id: 2, role: "Product Designer" })],
    );
    expect(plan.results.map((r) => r.applicationId)).toEqual([1, 1]);
  });

  test("the role named in the body is used when extraction found none (B3)", () => {
    const plan = planLinks(
      [mail({ receivedAt: day(1), assessment: signal({ roleHint: "Product Designer" }) })],
      [app({ id: 1, role: "Data Engineer" }), app({ id: 2, role: "Product Designer" })],
    );
    expect(only(plan)).toMatchObject({ outcome: "attached", applicationId: 2 });
  });
});

describe("guards", () => {
  test("a reminder whose invite is unknown goes to Review, never creates an Application", () => {
    const plan = planLinks([mail({ employer: "Foxmoor", role: "Analyst", assessment: signal({ event: "reminder" }) })], []);
    expect(only(plan).outcome).toBe("review");
    expect(plan.apps).toHaveLength(0);
  });

  test("an invite naming a role creates the Application whose Applied mail never came", () => {
    const plan = planLinks([mail({ employer: "Foxmoor", assessment: signal({ roleHint: "Analyst" }) })], []);
    expect(only(plan).outcome).toBe("created");
    expect(plan.apps[0]).toMatchObject({ role: "Analyst", stage: "Assessment" });
  });

  test("an invite naming no role does not create one", () => {
    const plan = planLinks([mail({ employer: "Foxmoor" })], []);
    expect(only(plan).outcome).toBe("review");
  });

  test("a vendor reminder after the rejection joins the Application but does not reopen it", () => {
    const rejected = app({ id: 1, rejected: true, stage: "Assessment", threadIds: ["t-invite"] });
    const plan = planLinks([mail({ threadId: "t-invite", receivedAt: day(5), assessment: signal({ event: "reminder" }) })], [rejected]);
    expect(only(plan)).toMatchObject({ outcome: "attached", applicationId: 1 });
    expect(plan.apps[0]).toMatchObject({ rejected: true });
    expect(plan.apps[0].flags).not.toContain("reopened");
  });

  test("a new invite after a rejection still reopens (A16)", () => {
    const rejected = app({ id: 1, rejected: true, threadIds: ["t-invite"] });
    const plan = planLinks([mail({ threadId: "t-invite", receivedAt: day(5) })], [rejected]);
    expect(plan.apps[0]).toMatchObject({ rejected: false, stage: "Assessment" });
  });
});

describe("kindOf re-reads the chain (D7) and the do-not-link mail (C)", () => {
  test("a test platform's submission filed as Applied is an assessment step", () => {
    expect(kindOf({ category: "Applied", fromEmail: "HackerRank <support@hackerrankforwork.com>", subject: "Thanks for taking the Data Engineer Challenge", body: "" })).toBe("assessment");
  });

  test("a one-way video interview is an interview, even from a test platform", () => {
    expect(kindOf({ category: "Applied", fromEmail: "Hireflix <no-reply@hireflix.com>", subject: "Thank you for submitting your video interview", body: "" })).toBe("interview");
    expect(kindOf({ category: "Assessment", fromEmail: "Hireflix <no-reply@hireflix.com>", subject: "Alderwood invites you to a video interview", body: "" })).toBe("interview");
  });

  test("an employer's expiry mail filed as Reminder is an assessment step", () => {
    expect(kindOf({ category: "Reminder", fromEmail: "x@email.alderwood.com", subject: "Your Alderwood Assessments Have Expired", body: "" })).toBe("assessment");
  });

  test("an Applied receipt for a test-titled job stays Applied", () => {
    expect(kindOf({ category: "Applied", fromEmail: "jobs@alderwood.com", subject: "Thank you for your application to AI Test Engineer", body: "" })).toBe("applied");
  });

  test("an application receipt filed as Assessment is Applied (C4)", () => {
    expect(kindOf({ category: "Assessment", fromEmail: "jobs@alderwood.com", subject: "Thank you for applying!", body: "We will review your profile." })).toBe("applied");
  });

  test("a generic micro1 nudge filed as Assessment touches nothing (C1)", () => {
    expect(kindOf({ category: "Assessment", fromEmail: "micro1 <team@micro1.ai>", subject: "micro1 interview invite", body: "Start your interview now." })).toBe("marketing");
  });
});
