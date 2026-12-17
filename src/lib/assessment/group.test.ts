import { describe, expect, it } from "vitest";
import { countAssessments, groupAssessments, type AppForAssessment, type ChainEmail } from "./group";
import type { AssessmentSignal } from "./signal";

const day = (d: number, h = 9) => new Date(Date.UTC(2026, 9, d, h));

let nextId = 1;
function mail(over: Partial<Omit<ChainEmail, "signal">> & { signal?: Partial<AssessmentSignal> } = {}): ChainEmail {
  const { signal, ...rest } = over;
  return {
    emailId: nextId++,
    threadId: null,
    receivedAt: day(1),
    fromMe: false,
    employer: "Brightfen",
    role: null,
    applicationId: null,
    ...rest,
    signal: { event: "invite", vendor: null, testName: null, roleHint: null, reqIds: [], tokens: [], baseSubject: "", broadcast: false, ...signal },
  };
}

const app = (id: number, role: string | null, over: Partial<AppForAssessment> = {}): AppForAssessment => ({
  id, employer: "Brightfen", role, rejected: false, firstSeenAt: day(1, 8), ...over,
});

describe("one test, many emails", () => {
  it("invite, reminder, expiry warning and submission in one thread are one assessment (D1)", () => {
    const { assessments, placements } = groupAssessments([
      mail({ threadId: "t1", role: "Data Engineer", receivedAt: day(1) }),
      mail({ threadId: "t1", receivedAt: day(3), signal: { event: "reminder" } }),
      mail({ threadId: "t1", receivedAt: day(4), signal: { event: "expiring" } }),
      mail({ threadId: "t1", receivedAt: day(5), signal: { event: "submitted" } }),
    ]);
    expect(assessments).toHaveLength(1);
    expect(assessments[0].status).toBe("submitted");
    expect(placements.map((p) => p.rule)).toEqual(["new", "thread", "thread", "thread"]);
  });

  it("joins a reminder sent in a new thread by its test link (B4)", () => {
    const { assessments, placements } = groupAssessments([
      mail({ threadId: "t1", signal: { tokens: ["interview.brightfen.com/abc12345"] } }),
      mail({ threadId: "t2", employer: null, receivedAt: day(3), signal: { event: "reminder", tokens: ["interview.brightfen.com/abc12345"] } }),
    ]);
    expect(assessments).toHaveLength(1);
    expect(placements[1].rule).toBe("token");
  });

  it("joins a reminder that repeats the invite's subject when the thread id is missing (A7)", () => {
    const { assessments } = groupAssessments([
      mail({ signal: { baseSubject: "complete your assessment for data engineer" } }),
      mail({ receivedAt: day(2), signal: { event: "reminder", baseSubject: "complete your assessment for data engineer" } }),
    ]);
    expect(assessments).toHaveLength(1);
  });

  it("ties a role-less vendor submission to the nearest open test from that vendor (B6)", () => {
    const { assessments, placements } = groupAssessments([
      mail({ threadId: "t1", role: "Analyst", signal: { vendor: "Hireflix" } }),
      mail({ threadId: "t9", employer: null, receivedAt: day(2), signal: { event: "submitted", vendor: "Hireflix" } }),
    ]);
    expect(assessments).toHaveLength(1);
    expect(placements[1].rule).toBe("vendor-nearest");
    expect(assessments[0].status).toBe("submitted");
  });

  it("counts the same send twice once (A17)", () => {
    const { assessments } = groupAssessments([
      mail({ threadId: "t1", receivedAt: day(1, 9) }),
      mail({ threadId: "t1", receivedAt: day(1, 9) }),
    ]);
    expect(assessments).toHaveLength(1);
  });

  it("an expired test that gets a reminder is open again (A9)", () => {
    const { assessments } = groupAssessments([
      mail({ threadId: "t1" }),
      mail({ threadId: "t1", receivedAt: day(5), signal: { event: "expired" } }),
      mail({ threadId: "t1", receivedAt: day(6), signal: { event: "reminder" } }),
    ]);
    expect(assessments[0].status).toBe("pending");
  });

  it("a late reminder does not undo a submission", () => {
    const { assessments } = groupAssessments([
      mail({ threadId: "t1" }),
      mail({ threadId: "t1", receivedAt: day(2), signal: { event: "submitted" } }),
      mail({ threadId: "t1", receivedAt: day(3), signal: { event: "reminder" } }),
    ]);
    expect(assessments[0].status).toBe("submitted");
  });

  it("my own reply joins its thread but changes nothing (A15)", () => {
    const { assessments } = groupAssessments([
      mail({ threadId: "t1" }),
      mail({ threadId: "t1", fromMe: true, receivedAt: day(2), signal: { event: "submitted" } }),
    ]);
    expect(assessments).toHaveLength(1);
    expect(assessments[0].status).toBe("pending");
  });
});

describe("separate tests stay separate", () => {
  it("two roles' invites in one thread are two assessments (D6)", () => {
    const { assessments } = groupAssessments([
      mail({ threadId: "t1", role: "Data Engineer" }),
      mail({ threadId: "t1", role: "Product Designer", receivedAt: day(1, 10) }),
    ]);
    expect(assessments).toHaveLength(2);
  });

  it("a video interview after a submitted test is the next assessment (A12)", () => {
    const { assessments } = groupAssessments([
      mail({ threadId: "t1" }),
      mail({ threadId: "t1", receivedAt: day(3), signal: { event: "submitted" } }),
      mail({ threadId: "t1", receivedAt: day(6), signal: { event: "next_stage" } }),
    ]);
    expect(assessments).toHaveLength(2);
  });

  it("the same role at two employers is two assessments", () => {
    const { assessments } = groupAssessments([
      mail({ role: "Data Engineer", employer: "Brightfen" }),
      mail({ role: "Data Engineer", employer: "Alderwood", receivedAt: day(2) }),
    ]);
    expect(assessments).toHaveLength(2);
  });
});

describe("emails that never make an assessment", () => {
  it("a broadcast is not counted (C1-C3)", () => {
    const { assessments, placements } = groupAssessments([mail({ employer: null, signal: { broadcast: true } })]);
    expect(assessments).toHaveLength(0);
    expect(placements[0].rule).toBe("broadcast");
  });

  it("a reminder naming no employer, role or link is left for Review", () => {
    const { assessments, placements } = groupAssessments([mail({ employer: null, signal: { event: "reminder", vendor: "micro1" } })]);
    expect(assessments).toHaveLength(0);
    expect(placements[0].rule).toBe("orphan");
  });

  it("a reminder whose invite never arrived still counts when it says whose test it is", () => {
    const { assessments, placements } = groupAssessments([mail({ role: "Data Engineer", signal: { event: "reminder" } })]);
    expect(assessments).toHaveLength(1);
    expect(assessments[0].inviteMissing).toBe(true);
    expect(placements[0].rule).toBe("new-invite-missing");
  });
});

describe("which Application", () => {
  it("takes the Application by role at the employer", () => {
    const { assessments } = groupAssessments([mail({ role: "Data Engineer" })], [app(10, "Data Engineer"), app(11, "Product Designer")]);
    expect(assessments[0].applicationId).toBe(10);
  });

  it("takes the Application whose Applied mail came with the invite (B5)", () => {
    const apps = [app(10, "Data Engineer", { firstSeenAt: day(1, 8) }), app(11, "Product Designer", { firstSeenAt: day(1, 3) })];
    const { assessments } = groupAssessments([mail({ receivedAt: day(1, 9) })], apps);
    expect(assessments[0].applicationId).toBe(10);
  });

  it("leaves it unknown between two open Applications with no clue", () => {
    const apps = [app(10, "Data Engineer", { firstSeenAt: day(1, 1) }), app(11, "Product Designer", { firstSeenAt: day(1, 2) })];
    const { assessments } = groupAssessments([mail({ receivedAt: day(3) })], apps);
    expect(assessments[0].applicationId).toBeNull();
  });

  it("a later email that is linked fills in the assessment's Application", () => {
    const { assessments } = groupAssessments([mail({ threadId: "t1" }), mail({ threadId: "t1", applicationId: 7, receivedAt: day(2), signal: { event: "reminder" } })]);
    expect(assessments[0].applicationId).toBe(7);
  });
});

describe("counts", () => {
  it("counts tests, not emails", () => {
    const { assessments } = groupAssessments([
      mail({ threadId: "t1", applicationId: 1 }),
      mail({ threadId: "t1", applicationId: 1, receivedAt: day(2), signal: { event: "reminder" } }),
      mail({ threadId: "t1", applicationId: 1, receivedAt: day(3), signal: { event: "submitted" } }),
      mail({ threadId: "t2", applicationId: 2, role: "Analyst", employer: "Alderwood" }),
      mail({ threadId: "t3", applicationId: 3, role: "Designer", employer: "Foxmoor", signal: { event: "invite" } }),
      mail({ threadId: "t3", applicationId: 3, receivedAt: day(9), signal: { event: "expired" } }),
    ]);
    expect(countAssessments(assessments, new Set([2]))).toEqual({ total: 3, pending: 0, submitted: 1, expired: 1, cancelled: 0, unlinked: 0, emails: 6 });
  });
});
