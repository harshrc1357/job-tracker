import { REOPENING_KINDS } from "./nextState";
import { employerKeys, roleSimilarity, sameEmployer } from "./normalize";
import { PROGRESS_KINDS, type Candidate, type Decision, type EmailFacts, type OpenApplication } from "./types";

// A role match this close counts as the same role.
const STRONG = 0.8;
// Below this a role is treated as a different role entirely.
const WEAK = 0.5;
// Two candidates closer than this are a rival; we ask instead of guessing.
const RIVAL_GAP = 0.15;
// A fresh Applied email for the same employer + role inside this window is a duplicate
// confirmation of the same application, not a new one.
const REAPPLY_WINDOW_DAYS = 90;
const DAY_MS = 86_400_000;
// Clocks and delivery delays differ by hours. A follow-up this much older than an Application's
// first email can still belong to it.
const START_SLACK_DAYS = 1;

const THREAD_OWNED = "Gmail thread already belongs to this application";

const ownersOfThread = (email: EmailFacts, apps: readonly OpenApplication[]) =>
  email.threadId ? apps.filter((a) => a.threadIds.includes(email.threadId!)) : [];

function strongConfidence(sim: number): number {
  return Math.min(0.99, 0.9 + ((sim - STRONG) / (1 - STRONG)) * 0.09);
}

function weakConfidence(sim: number): number {
  return Math.min(0.89, 0.7 + ((sim - WEAK) / (STRONG - WEAK)) * 0.19);
}

function attach(applicationId: number, confidence: number, evidence: string, opts: { flagged?: boolean; reopen?: boolean } = {}): Decision {
  return { action: "attach", applicationId, confidence, flagged: opts.flagged ?? false, reopen: opts.reopen ?? false, evidence };
}

function ask(confidence: number, candidates: Candidate[], evidence: string): Decision {
  return { action: "ask", confidence, candidates, evidence };
}

// Split bias: every uncertain branch below creates or asks. None guesses a merge.
export function decideLink(email: EmailFacts, apps: readonly OpenApplication[]): Decision {
  if (email.kind === "verification" || email.kind === "marketing") {
    return { action: "ignore", evidence: `${email.kind} mail never touches an application` };
  }

  const decision = decideNonTrivial(email, apps);

  // My own reply is evidence about an application that already exists. It must never
  // create one or put a question in the Review queue.
  if (email.fromMe && decision.action !== "attach") {
    return { action: "ignore", evidence: "own reply with no application to attach to" };
  }
  return decision;
}

// A staffing agency's job description is a lead, not a step in a process. It never creates,
// asks or guesses: the only Application it can join is the one its Gmail thread already belongs
// to. Joining the Application a later Screening/Assessment/Interview email creates is planLinks' job.
function decideStaffing(email: EmailFacts, apps: readonly OpenApplication[]): Decision {
  const owners = ownersOfThread(email, apps);
  if (owners.length === 1) return attach(owners[0].id, 1, THREAD_OWNED);
  return { action: "ignore", evidence: owners.length > 1 ? "job description in a thread several applications claim; left alone" : "job description from a staffing agency; kept in the Inbox only" };
}

function decideNonTrivial(email: EmailFacts, apps: readonly OpenApplication[]): Decision {
  if (email.kind === "staffing") return decideStaffing(email, apps);

  const byThread = ownersOfThread(email, apps);
  if (byThread.length > 1) {
    return ask(0.3, byThread.map((a) => ({ applicationId: a.id, score: 1 })), "thread is claimed by several applications");
  }
  if (byThread.length === 1) {
    const [owner] = byThread;
    const elsewhere = roleNamedElsewhere(email, owner, apps);
    if (elsewhere) return elsewhere;
    // Only mail that moves a process forward reopens a rejected application. A duplicate
    // Applied confirmation, a reminder or a second rejection say nothing new.
    const reopen = owner.rejected && REOPENING_KINDS.includes(email.kind);
    return attach(owner.id, 1, reopen ? "thread belongs to a rejected application; new mail reopens it" : THREAD_OWNED, { flagged: reopen, reopen });
  }

  // ATS names are carriers, never employers (GLOSSARY: Via).
  if (employerKeys(email.employer).length === 0) return ask(0.3, [], "employer could not be resolved");

  const atEmployer = apps.filter((a) => sameEmployer(a.employer, email.employer));
  if (email.kind === "applied") return decideApplied(email, atEmployer);

  // Mail cannot belong to an Application that had not started yet: that one is a second try.
  const startedByThen = atEmployer.filter((a) => a.firstSeenAt.getTime() <= email.receivedAt.getTime() + START_SLACK_DAYS * DAY_MS);
  const decision = decideFollowUp(email, startedByThen);
  if (decision.action === "ask" && startedByThen.length === 0 && atEmployer.length > 0) {
    return ask(decision.confidence, [], "every application at this employer started after this email");
  }
  return decision;
}

// A recruiter can raise your other role at the same employer in the thread of the first one.
// When the email clearly names that other role, and not the thread's, it follows the role: a
// rejection for one role must not close the other. Too close to call between them: ask.
function roleNamedElsewhere(email: EmailFacts, owner: OpenApplication, apps: readonly OpenApplication[]): Decision | null {
  // An Applied confirmation is a new application, whatever thread it lands in: decideApplied's
  // reapplication rules decide it, never a jump onto an old card.
  if (email.kind === "applied") return null;
  if (!email.role || !owner.role || roleSimilarity(email.role, owner.role) >= WEAK) return null;
  // Mail cannot belong to an Application that had not started yet.
  const startedBy = email.receivedAt.getTime() + START_SLACK_DAYS * DAY_MS;
  const others = apps.filter((a) => a.id !== owner.id && sameEmployer(a.employer, owner.employer) && a.firstSeenAt.getTime() <= startedBy);
  const [best, second] = scoreRoles(email.role, others);
  if (!best || best.score < STRONG) return null;
  if (second && best.score - second.score < RIVAL_GAP) return ask(0.5, [best, second], "names another role at this employer than its thread's, and two match it");
  const target = others.find((a) => a.id === best.applicationId)!;
  const reopen = target.rejected && REOPENING_KINDS.includes(email.kind);
  return attach(target.id, 0.85, "names another of your roles at this employer than its thread's; follows the role", { flagged: true, reopen });
}

// Interview mail that names no role, or one too vague to choose by, still has one more clue: an
// interview is under way at only one of your applications at this employer. Reminders, reschedules,
// completion notices and post-interview rejections from a shared AI/video platform are like this.
// Never used to create, and never when more than one application is interviewing.
function theOneInterviewing(email: EmailFacts, candidates: readonly OpenApplication[]): OpenApplication | null {
  const event = email.interviewEvent;
  // A fresh invitation could as well be the first interview for another role: split bias, ask.
  if (!event || event === "followup" || event === "invite" || event === "outline") return null;
  const interviewing = candidates.filter((a) => a.stage === "Interview" || a.stage === "Offer");
  return interviewing.length === 1 ? interviewing[0] : null;
}

const INTERVIEWING = "names no role it can be told apart by; the only application at this employer with an interview under way";

function scoreRoles(role: string | null, candidates: readonly OpenApplication[]): Candidate[] {
  return candidates
    .map((a) => ({ applicationId: a.id, score: roleSimilarity(role, a.role) }))
    .filter((c) => c.score >= WEAK)
    .sort((x, y) => y.score - x.score);
}

function decideApplied(email: EmailFacts, atEmployer: readonly OpenApplication[]): Decision {
  if (!email.role) {
    return { action: "create", confidence: 0.72, flagged: true, evidence: "Applied email names no role; kept separate rather than merged" };
  }
  const withinWindow = atEmployer.filter((a) => {
    const anchor = a.appliedAt ?? a.firstSeenAt;
    return Math.abs(email.receivedAt.getTime() - anchor.getTime()) <= REAPPLY_WINDOW_DAYS * DAY_MS;
  });
  const [best] = scoreRoles(email.role, withinWindow).filter((c) => c.score >= STRONG);
  if (!best) return { action: "create", confidence: 0.95, flagged: false, evidence: "no application for this employer and role in the last 90 days" };

  const match = withinWindow.find((a) => a.id === best.applicationId)!;
  if (match.rejected) {
    return { action: "create", confidence: 0.8, flagged: true, evidence: "reapplied after a rejection; treated as a new application" };
  }
  return attach(match.id, 0.95, "duplicate confirmation inside the 90-day window");
}

function decideFollowUp(email: EmailFacts, atEmployer: readonly OpenApplication[]): Decision {
  const open = atEmployer.filter((a) => !a.rejected);

  if (email.role) {
    const scored = scoreRoles(email.role, open);
    const [best, second] = scored;
    if (best && (!second || best.score - second.score >= RIVAL_GAP)) {
      if (best.score >= STRONG) return attach(best.applicationId, strongConfidence(best.score), "employer and role match");
      // A rejection closes the application, so a loose role match is not enough to act on, unless
      // it follows an interview and that one loose match is the application being interviewed for.
      if (email.kind === "rejection") {
        const interviewing = theOneInterviewing(email, open);
        if (email.interviewEvent === "rejected" && interviewing?.id === best.applicationId) {
          return attach(best.applicationId, 0.8, "rejection after an interview; the loose role match is the one application interviewing", { flagged: true });
        }
        return ask(0.55, scored, "rejection matches the role only loosely; not closing anything");
      }
      return attach(best.applicationId, weakConfidence(best.score), "employer matches, role is a weaker match", { flagged: true });
    }
    if (best && second) {
      const interviewing = theOneInterviewing(email, open);
      if (interviewing && scored.some((c) => c.applicationId === interviewing.id)) return attach(interviewing.id, 0.8, INTERVIEWING, { flagged: true });
      return ask(0.55, scored, "two roles at this employer are too close to call");
    }

    // Nothing open matches. A rejected application with the same role is still the owner.
    const [closed] = scoreRoles(email.role, atEmployer.filter((a) => a.rejected)).filter((c) => c.score >= STRONG);
    if (closed) {
      return email.kind === "rejection"
        ? attach(closed.applicationId, strongConfidence(closed.score), "already-rejected application; repeat rejection")
        : REOPENING_KINDS.includes(email.kind)
        ? attach(closed.applicationId, 0.75, "mail for a previously rejected application; reopens it", { flagged: true, reopen: true })
        : attach(closed.applicationId, 0.75, "mail for a previously rejected application", { flagged: true });
    }
    // An open Application that names no role has nothing to disagree with. Cold outreach is
    // never about an Application, so it does not take part.
    const roleless = email.kind === "outreach" ? [] : open.filter((a) => !a.role);
    if (roleless.length === 1) {
      return attach(roleless[0].id, 0.75, "the only open application at this employer names no role; this email's role fills it in", { flagged: true });
    }
    if (PROGRESS_KINDS.includes(email.kind)) {
      return { action: "create", confidence: 0.75, flagged: true, evidence: "progress mail for a role with no application; Applied email likely missing" };
    }
    if (roleless.length > 1) {
      return ask(0.45, roleless.map((a) => ({ applicationId: a.id, score: 0 })), "several open applications at this employer name no role");
    }
    // Say which part is missing: the Review screen shows this line to the owner.
    return ask(0.4, [], atEmployer.length === 0 ? "no application at this employer" : "no application at this employer matches the role named in this email");
  }

  // No role named. Never pick between several, and never let outreach attach by guess.
  if (email.kind === "outreach") return ask(0.4, open.map((a) => ({ applicationId: a.id, score: 0 })), "outreach naming no role");
  if (open.length === 1) return attach(open[0].id, 0.8, "no role in the email; only one open application at this employer", { flagged: true });
  if (open.length > 1) {
    const interviewing = theOneInterviewing(email, open);
    if (interviewing) return attach(interviewing.id, 0.8, INTERVIEWING, { flagged: true });
    return ask(0.4, open.map((a) => ({ applicationId: a.id, score: 0 })), "no role in the email and several open applications at this employer");
  }
  return PROGRESS_KINDS.includes(email.kind)
    ? { action: "create", confidence: 0.72, flagged: true, evidence: "progress mail with no role and no application at this employer" }
    : ask(0.4, [], "no application at this employer");
}
