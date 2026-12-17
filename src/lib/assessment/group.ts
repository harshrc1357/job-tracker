// Turns assessment-chain emails into assessments: one per test the owner was asked to take, with
// every invite, reminder, expiry and submission about that test on it. Pure, no I/O.
//
// An assessment is DERIVED. Nothing about it is stored that the emails do not say, so rebuilding
// from the emails always gives the same answer, a rule fixed later corrects old mail as well as
// new, and the count can never drift from the inbox.
//
// The rules that put an email on an assessment follow docs/assessment-link-patterns.md section B,
// strongest first. Each placement records the rule that made it, which is what the Linker shows as
// evidence and what the owner sees when a link looks wrong.

import { roleSimilarity, sameEmployer } from "@/lib/link/normalize";
import { STARTING_EVENTS, type AssessmentEvent, type AssessmentSignal } from "./signal";

const DAY_MS = 86_400_000;
const STRONG_ROLE = 0.8;
const WEAK_ROLE = 0.5;
// A reminder, expiry or submission arrives within this long of its invite (A7-A10).
const FOLLOW_UP_DAYS = 45;
// The same send twice (A17), or an invite resent after a hiccup.
const DUPLICATE_MS = 15 * 60_000;
// An Applied confirmation and its test invite sent together (B5). HPE takes up to 40 minutes.
const SIBLING_MS = 2 * 60 * 60_000;

export type ChainEmail = {
  emailId: number;
  threadId: string | null;
  receivedAt: Date;
  fromMe: boolean;
  // What the classifier read. The vendor is never the employer (normalised before this).
  employer: string | null;
  role: string | null;
  // The Application the Linker attached the email to, if it has.
  applicationId: number | null;
  signal: AssessmentSignal;
};

// The little of an Application the rules need.
export type AppForAssessment = { id: number; employer: string; role: string | null; rejected: boolean; firstSeenAt: Date };

export type AssessmentStatus =
  | "pending" // invited, not done yet
  | "expired" // deadline passed; may still be reopened by the vendor
  | "submitted" // taken, waiting for the outcome
  | "completed" // a result or feedback report came back
  | "cancelled";

export type PlacementRule =
  | "thread" // B1
  | "token" // B4
  | "requisition" // B2
  | "same-subject" // B1 for mail with no thread id, and A7 reminders that reuse the subject
  | "role" // B3
  | "application" // the email is already linked to the assessment's Application
  | "vendor-nearest" // B6
  | "employer-only" // B7
  | "new" // starts an assessment
  | "new-invite-missing" // a follow-up whose invite never reached the inbox, with enough to name it
  | "broadcast" // C1-C3: never counted
  | "orphan"; // a follow-up that names nothing: left to Review

// The rules that identify one test beyond doubt. Weaker ones flag the link for a glance.
export const CERTAIN_RULES: readonly PlacementRule[] = ["thread", "token", "requisition", "application"];

export type AssessmentEventRecord = { emailId: number; event: AssessmentEvent; at: Date; rule: PlacementRule };

export type Assessment = {
  key: string;
  applicationId: number | null;
  employer: string | null;
  role: string | null;
  vendor: string | null;
  testName: string | null;
  status: AssessmentStatus;
  startedAt: Date;
  submittedAt: Date | null;
  lastEventAt: Date;
  // True when no invite of it reached the inbox; it was started by a reminder or a submission.
  inviteMissing: boolean;
  events: AssessmentEventRecord[];
  threadIds: Set<string>;
  tokens: Set<string>;
  reqIds: Set<string>;
  baseSubjects: Set<string>;
};

export type Placement = {
  emailId: number;
  assessmentKey: string | null;
  // The Application the email belongs to through its assessment. null when not known.
  applicationId: number | null;
  rule: PlacementRule;
};

const TERMINAL: readonly AssessmentStatus[] = ["submitted", "completed", "cancelled"];
const isOpen = (a: Assessment) => !TERMINAL.includes(a.status);
const within = (a: Date, b: Date, ms: number) => Math.abs(a.getTime() - b.getTime()) <= ms;
const overlaps = (set: Set<string>, values: readonly string[]) => values.some((v) => set.has(v));
// A subject too short or generic to stand for one test on its own ("Reminder", "Update").
const usableSubject = (s: string) => s.length >= 16 && !/^(update|reminder|next steps?|action required|important)$/i.test(s);

function roleOf(e: ChainEmail): string | null {
  return e.role ?? e.signal.roleHint;
}

// The status an event leaves an assessment in. A submission is not undone by a late reminder: the
// vendor's reminder job often runs after the candidate has already finished.
function nextStatus(current: AssessmentStatus, event: AssessmentEvent): AssessmentStatus {
  switch (event) {
    case "submitted":
      return current === "completed" ? current : "submitted";
    case "result":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "expired":
      return TERMINAL.includes(current) ? current : "expired";
    // An expired test that gets a reminder or a new link was reopened by the vendor.
    case "reminder":
    case "expiring":
    case "access":
    case "correction":
    case "invite":
      return TERMINAL.includes(current) ? current : "pending";
    default:
      return current;
  }
}

export class AssessmentBook {
  private list: Assessment[] = [];
  private placements: Placement[] = [];

  constructor(private apps: readonly AppForAssessment[] = []) {}

  assessments(): Assessment[] {
    return this.list;
  }

  placementsSoFar(): Placement[] {
    return this.placements;
  }

  // Where an email would go, without recording it. The Linker asks this before it decides.
  peek(email: ChainEmail): { assessment: Assessment | null; rule: PlacementRule; applicationId: number | null } {
    const s = email.signal;
    if (s.broadcast) return { assessment: null, rule: "broadcast", applicationId: null };
    const found = this.find(email);
    if (found) {
      const applicationId = email.applicationId ?? found.assessment.applicationId ?? this.applicationFor(email);
      return { assessment: found.assessment, rule: found.rule, applicationId };
    }
    return { assessment: null, rule: this.canStart(email) ? (STARTING_EVENTS.includes(s.event) ? "new" : "new-invite-missing") : "orphan", applicationId: email.applicationId ?? this.applicationFor(email) };
  }

  // Records the email on its assessment, starting one when it should. Emails must come in time order.
  add(email: ChainEmail): Placement {
    const { assessment, rule, applicationId } = this.peek(email);
    let target = assessment;
    if (!target && (rule === "new" || rule === "new-invite-missing")) target = this.start(email, rule === "new-invite-missing");
    if (!target) {
      const placement = { emailId: email.emailId, assessmentKey: null, applicationId: rule === "broadcast" ? null : applicationId, rule };
      this.placements.push(placement);
      return placement;
    }
    this.record(target, email, rule, applicationId);
    const placement = { emailId: email.emailId, assessmentKey: target.key, applicationId: target.applicationId, rule };
    this.placements.push(placement);
    return placement;
  }

  private start(email: ChainEmail, inviteMissing: boolean): Assessment {
    const a: Assessment = {
      key: `a${email.emailId}`,
      applicationId: null,
      employer: email.employer,
      role: roleOf(email),
      vendor: email.signal.vendor,
      testName: email.signal.testName,
      status: "pending",
      startedAt: email.receivedAt,
      submittedAt: null,
      lastEventAt: email.receivedAt,
      inviteMissing,
      events: [],
      threadIds: new Set(),
      tokens: new Set(),
      reqIds: new Set(),
      baseSubjects: new Set(),
    };
    this.list.push(a);
    return a;
  }

  private record(a: Assessment, email: ChainEmail, rule: PlacementRule, applicationId: number | null) {
    const s = email.signal;
    a.events.push({ emailId: email.emailId, event: s.event, at: email.receivedAt, rule });
    if (email.threadId) a.threadIds.add(email.threadId);
    for (const t of s.tokens) a.tokens.add(t);
    for (const r of s.reqIds) a.reqIds.add(r);
    if (usableSubject(s.baseSubject)) a.baseSubjects.add(s.baseSubject);
    a.applicationId ??= applicationId;
    a.employer ??= email.employer;
    a.role ??= roleOf(email);
    a.vendor ??= s.vendor;
    if (s.event === "correction" && s.testName) a.testName = s.testName;
    else a.testName ??= s.testName;
    a.lastEventAt = email.receivedAt;
    // My own reply ("I have completed it", "can I get an extension") says nothing the vendor agreed to.
    if (!email.fromMe) {
      a.status = nextStatus(a.status, s.event);
      if (s.event === "submitted" && !a.submittedAt) a.submittedAt = email.receivedAt;
    }
  }

  // Whether an email that joins nothing may start an assessment of its own.
  private canStart(email: ChainEmail): boolean {
    if (email.fromMe) return false;
    const s = email.signal;
    const named = email.applicationId !== null || !!roleOf(email) || !!email.employer || s.tokens.length > 0;
    if (STARTING_EVENTS.includes(s.event)) return named;
    // A reminder or a submission for a test whose invite never arrived is still a real test, but
    // only when it says whose: a bare "complete your assessment" from a vendor names nothing.
    if (s.event === "access") return false;
    return email.applicationId !== null || (!!email.employer && (!!roleOf(email) || s.tokens.length > 0 || s.reqIds.length > 0));
  }

  private find(email: ChainEmail): { assessment: Assessment; rule: PlacementRule } | null {
    const s = email.signal;
    const role = roleOf(email);
    const recent = (a: Assessment) => within(a.lastEventAt, email.receivedAt, FOLLOW_UP_DAYS * DAY_MS);
    const starting = STARTING_EVENTS.includes(s.event) && !email.fromMe;
    // A new invite on an assessment that is already over is the next test, not this one (D2, A12),
    // unless it is the same send again.
    const acceptsStart = (a: Assessment) =>
      !starting || isOpen(a) || a.events.some((e) => within(e.at, email.receivedAt, DUPLICATE_MS) && STARTING_EVENTS.includes(e.event));
    const roleFits = (a: Assessment) => !role || !a.role || roleSimilarity(role, a.role) >= WEAK_ROLE;
    const employerFits = (a: Assessment) => !email.employer || !a.employer || sameEmployer(email.employer, a.employer);
    const pick = (cands: Assessment[]) => cands.sort((x, y) => y.lastEventAt.getTime() - x.lastEventAt.getTime())[0];

    // B1. One thread is one conversation, but one thread can carry two roles' invites (D6).
    if (email.threadId) {
      const inThread = this.list.filter((a) => a.threadIds.has(email.threadId!) && roleFits(a) && acceptsStart(a));
      const best = role ? inThread.find((a) => a.role && roleSimilarity(role, a.role) >= STRONG_ROLE) ?? pick(inThread) : pick(inThread);
      if (best) return { assessment: best, rule: "thread" };
    }
    // B4. The test's own link or event id.
    if (s.tokens.length > 0) {
      const byToken = this.list.filter((a) => overlaps(a.tokens, s.tokens) && acceptsStart(a));
      if (byToken.length > 0) return { assessment: pick(byToken), rule: "token" };
    }
    // B2. Requisition id, at the same employer.
    if (s.reqIds.length > 0) {
      const byReq = this.list.filter((a) => overlaps(a.reqIds, s.reqIds) && employerFits(a) && acceptsStart(a));
      if (byReq.length > 0) return { assessment: pick(byReq), rule: "requisition" };
    }
    // B1 without a thread id, and A7 reminders that repeat the invite's subject.
    if (usableSubject(s.baseSubject)) {
      const bySubject = this.list.filter(
        (a) => a.baseSubjects.has(s.baseSubject) && recent(a) && employerFits(a) && roleFits(a) && (!s.vendor || !a.vendor || s.vendor === a.vendor) && acceptsStart(a),
      );
      if (bySubject.length > 0) return { assessment: pick(bySubject), rule: "same-subject" };
    }
    // B3. Same employer and the same role.
    if (role && email.employer) {
      const byRole = this.list.filter(
        (a) => a.role && a.employer && sameEmployer(a.employer, email.employer) && roleSimilarity(role, a.role) >= STRONG_ROLE && recent(a) && acceptsStart(a),
      );
      if (byRole.length > 0) return { assessment: pick(byRole), rule: "role" };
    }
    // Already linked to an Application that has one open assessment.
    if (email.applicationId !== null) {
      const ofApp = this.list.filter((a) => a.applicationId === email.applicationId && recent(a) && (starting ? isOpen(a) && !this.differentTest(a, email) : true));
      const open = ofApp.filter(isOpen);
      if (open.length === 1) return { assessment: open[0], rule: "application" };
      if (!starting && ofApp.length > 0) return { assessment: pick(ofApp), rule: "application" };
    }
    if (starting) return null;
    // B6. A role-less reminder or submission from a vendor: the nearest earlier open test from it.
    if (s.vendor) {
      const fromVendor = this.list.filter((a) => a.vendor === s.vendor && recent(a) && employerFits(a) && roleFits(a));
      // A result follows a submission; anything else follows a test still open.
      const open = fromVendor.filter((a) => (s.event === "result" ? a.status === "submitted" || isOpen(a) : isOpen(a)));
      if (open.length > 0) return { assessment: pick(open), rule: "vendor-nearest" };
    }
    // B7. Only the employer is known, and it has exactly one assessment still open.
    if (email.employer) {
      const atEmployer = this.list.filter((a) => a.employer && sameEmployer(a.employer, email.employer) && recent(a) && roleFits(a));
      const open = atEmployer.filter(isOpen);
      if (open.length === 1) return { assessment: open[0], rule: "employer-only" };
      if (open.length === 0 && atEmployer.length === 1 && s.event !== "invite") return { assessment: atEmployer[0], rule: "employer-only" };
    }
    return null;
  }

  // A second invite for the same Application that names another test is a second test (D2).
  private differentTest(a: Assessment, email: ChainEmail): boolean {
    const t = email.signal.testName;
    return !!t && !!a.testName && t.toLowerCase() !== a.testName.toLowerCase();
  }

  // The Application an email belongs to when the Linker has not said: the open one at its employer
  // whose role matches, or the one whose Applied mail came with the invite (B5), or the only one.
  applicationFor(email: ChainEmail): number | null {
    if (email.applicationId !== null) return email.applicationId;
    if (!email.employer) return null;
    const started = (a: AppForAssessment) => a.firstSeenAt.getTime() <= email.receivedAt.getTime() + DAY_MS;
    const atEmployer = this.apps.filter((a) => sameEmployer(a.employer, email.employer) && started(a));
    const role = roleOf(email);
    if (role) {
      const scored = atEmployer.map((a) => ({ a, sim: roleSimilarity(role, a.role) })).filter((x) => x.sim >= STRONG_ROLE).sort((x, y) => y.sim - x.sim);
      if (scored.length === 1 || (scored.length > 1 && scored[0].sim - scored[1].sim >= 0.15)) return scored[0].a.id;
      if (scored.length > 1) return null;
    }
    const open = atEmployer.filter((a) => !a.rejected);
    const siblings = open.filter((a) => a.firstSeenAt.getTime() <= email.receivedAt.getTime() && email.receivedAt.getTime() - a.firstSeenAt.getTime() <= SIBLING_MS);
    if (siblings.length === 1) return siblings[0].id;
    if (!role && open.length === 1) return open[0].id;
    return null;
  }
}

// Every assessment the emails describe, and where each email went. Emails in any order.
export function groupAssessments(emails: readonly ChainEmail[], apps: readonly AppForAssessment[] = []): { assessments: Assessment[]; placements: Placement[] } {
  const book = new AssessmentBook(apps);
  const ordered = [...emails].sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.emailId - b.emailId);
  for (const e of ordered) book.add(e);
  return { assessments: book.assessments(), placements: book.placementsSoFar() };
}

export type AssessmentCounts = {
  // Distinct tests, each counted once however many emails it has. The number on the Inbox card.
  total: number;
  pending: number;
  submitted: number;
  expired: number;
  cancelled: number;
  // Tests the emails could not tie to an Application yet.
  unlinked: number;
  // Emails behind the tests, for the card's second line.
  emails: number;
};

// An open test whose Application was rejected is over too; it is not waiting on the owner.
export function countAssessments(list: readonly Assessment[], rejectedApps: ReadonlySet<number> = new Set()): AssessmentCounts {
  const c: AssessmentCounts = { total: list.length, pending: 0, submitted: 0, expired: 0, cancelled: 0, unlinked: 0, emails: 0 };
  for (const a of list) {
    c.emails += a.events.length;
    if (a.applicationId === null) c.unlinked++;
    if (a.status === "submitted" || a.status === "completed") c.submitted++;
    else if (a.status === "cancelled") c.cancelled++;
    else if (a.status === "expired") c.expired++;
    else if (a.applicationId === null || !rejectedApps.has(a.applicationId)) c.pending++;
  }
  return c;
}
