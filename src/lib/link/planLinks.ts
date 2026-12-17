// Runs the Linker over a batch of emails and says what should change, without touching
// a database. The DB adapter (store.ts) applies the plan; keeping the two apart is what
// lets "30 applications in one run" and "same mail twice" be tested without a network.

import { AssessmentBook, type ChainEmail } from "@/lib/assessment/group";
import { assessmentDecision, chainEmailOf, chainSignal, startsAssessment, withRoleHint } from "@/lib/assessment/linking";
import type { AssessmentSignal } from "@/lib/assessment/signal";
import { decideLink } from "./decideLink";
import { nextState } from "./nextState";
import { usableRole, withoutNonNames } from "./normalize";
import { movesProcessForward, type ApplicationState, type Candidate, type EmailFacts, type OpenApplication } from "./types";

export type TrackedApplication = Omit<OpenApplication, "threadIds"> & {
  threadIds: string[];
  via: string | null;
  round: number;
  flags: string[];
  lastActivityAt: Date;
};

// assessment: what the email says about a test (src/lib/assessment/signal.ts), when it is about one.
export type LinkableEmail = EmailFacts & { emailId: number; assessment?: AssessmentSignal | null };

// A staffing agency's job description stored earlier and left unlinked, waiting for its
// Gmail thread to turn into an Application.
export type WaitingJobDescription = { emailId: number; threadId: string; receivedAt: Date };

export type LinkResult = {
  emailId: number;
  outcome: "attached" | "created" | "review" | "ignored";
  // Negative for an application created in this plan; the adapter swaps in the real id.
  applicationId: number | null;
  confidence: number;
  flagged: boolean;
  evidence: string;
  candidates: Candidate[];
};

export type LinkPlan = {
  // Every application after the plan: stored ones (some modified) plus new ones.
  apps: TrackedApplication[];
  results: LinkResult[];
  // Ids of stored applications that changed, and all new ones. Only these are written.
  touched: Set<number>;
};

const stateOf = (a: TrackedApplication): ApplicationState => ({
  stage: a.stage,
  round: a.round,
  status: a.rejected ? "rejected" : "open",
  flags: a.flags,
});

const later = (a: Date, b: Date) => (a.getTime() >= b.getTime() ? a : b);
const earlier = (a: Date, b: Date) => (a.getTime() <= b.getTime() ? a : b);

export function planLinks(
  emails: readonly LinkableEmail[],
  existing: readonly TrackedApplication[],
  waitingJobDescriptions: readonly WaitingJobDescription[] = [],
  // Earlier assessment-chain emails, already linked, so a reminder in this batch can find the
  // invite it follows. Their applicationId is the stored link.
  assessmentHistory: readonly ChainEmail[] = [],
): LinkPlan {
  const apps: TrackedApplication[] = existing.map((a) => ({
    ...a,
    role: usableRole(a.role, a.employer),
    threadIds: [...a.threadIds],
    flags: [...a.flags],
  }));
  const results: LinkResult[] = [];
  const touched = new Set<number>();
  let nextTempId = -1;

  // Every assessment so far, kept up to date as this plan links each step. It reads `apps` live, so
  // an Application created earlier in the plan is already a candidate.
  const book = new AssessmentBook(apps);
  for (const past of [...assessmentHistory].sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.emailId - b.emailId)) book.add(past);

  // Job descriptions by Gmail thread. `resultIndex` is the place of an ignored result in this
  // plan that has to be rewritten; stored ones have none and get a new result instead.
  type HeldJobDescription = Omit<WaitingJobDescription, "threadId"> & { resultIndex?: number };
  const held = new Map<string, HeldJobDescription[]>();
  const hold = (threadId: string, jd: HeldJobDescription) => held.set(threadId, [...(held.get(threadId) ?? []), jd]);
  for (const { threadId, ...jd } of waitingJobDescriptions) hold(threadId, jd);

  // The thread has become an Application, so the job descriptions sent earlier in it belong
  // on its timeline. They never change the stage. The Application now starts when the first
  // one arrived, and last activity stays the newest email, as for any email.
  const adopt = (email: LinkableEmail, app: TrackedApplication) => {
    if (!email.threadId || !movesProcessForward(email)) return;
    for (const jd of held.get(email.threadId) ?? []) {
      const result: LinkResult = {
        emailId: jd.emailId, outcome: "attached", applicationId: app.id, confidence: 1, flagged: false,
        evidence: "job description sent earlier in the same Gmail thread", candidates: [],
      };
      if (jd.resultIndex === undefined) results.push(result);
      else results[jd.resultIndex] = result;
      app.firstSeenAt = earlier(app.firstSeenAt, jd.receivedAt);
      app.lastActivityAt = later(app.lastActivityAt, jd.receivedAt);
    }
    held.delete(email.threadId);
    touched.add(app.id);
  };

  // Time order is part of the contract. Whether a later email counts as a duplicate,
  // a reopen or a new application depends on what had already happened by then.
  const ordered = emails.map((e) => withRoleHint(withoutNonNames(e))).sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.emailId - b.emailId);

  for (const email of ordered) {
    const chain = chainSignal(email);
    const linkerDecision = decideLink(email, apps);
    const decision = chain ? assessmentDecision(email, chain, linkerDecision, book, apps) : linkerDecision;
    const base = { emailId: email.emailId, candidates: [] as Candidate[] };
    // The assessment learns where this step went, whatever the outcome below.
    const learn = (applicationId: number | null) => {
      if (chain) book.add(chainEmailOf(email, chain, applicationId));
    };

    if (decision.action === "ignore") {
      if (email.kind === "staffing" && email.threadId) hold(email.threadId, { emailId: email.emailId, receivedAt: email.receivedAt, resultIndex: results.length });
      results.push({ ...base, outcome: "ignored", applicationId: null, confidence: 0, flagged: false, evidence: decision.evidence });
      learn(null);
      continue;
    }

    if (decision.action === "ask") {
      results.push({ ...base, outcome: "review", applicationId: null, confidence: decision.confidence, flagged: false, evidence: decision.evidence, candidates: decision.candidates });
      learn(null);
      continue;
    }

    if (decision.action === "create") {
      const state = nextState({ stage: "Applied", round: 0, status: "open", flags: [] }, email);
      const created: TrackedApplication = {
        id: nextTempId--,
        employer: email.employer ?? "Unknown",
        role: email.role,
        stage: state.stage,
        rejected: state.status === "rejected",
        appliedAt: email.kind === "applied" ? email.receivedAt : null,
        firstSeenAt: email.receivedAt,
        threadIds: email.threadId ? [email.threadId] : [],
        via: email.via,
        round: state.round,
        flags: state.flags,
        lastActivityAt: email.receivedAt,
      };
      apps.push(created);
      touched.add(created.id);
      results.push({ ...base, outcome: "created", applicationId: created.id, confidence: decision.confidence, flagged: decision.flagged, evidence: decision.evidence });
      learn(created.id);
      adopt(email, created);
      continue;
    }

    const app = apps.find((a) => a.id === decision.applicationId)!;
    // My own reply is evidence that the thread exists, never that the process moved.
    if (!email.fromMe) {
      // A reminder or submission for a test already under way never reopens a rejected Application.
      const state = nextState(stateOf(app), { ...email, reopens: !chain || startsAssessment(chain) });
      app.stage = state.stage;
      app.round = state.round;
      app.rejected = state.status === "rejected";
      app.flags = state.flags;
      if (email.kind === "applied") app.appliedAt = app.appliedAt ? earlier(app.appliedAt, email.receivedAt) : email.receivedAt;
    }
    if (email.threadId && !app.threadIds.includes(email.threadId)) app.threadIds.push(email.threadId);
    if (!app.role && email.role) app.role = email.role;
    if (!app.via && email.via) app.via = email.via;
    app.firstSeenAt = earlier(app.firstSeenAt, email.receivedAt);
    app.lastActivityAt = later(app.lastActivityAt, email.receivedAt);
    touched.add(app.id);
    results.push({ ...base, outcome: "attached", applicationId: app.id, confidence: decision.confidence, flagged: decision.flagged, evidence: decision.evidence });
    learn(app.id);
    adopt(email, app);
  }

  return { apps, results, touched };
}
