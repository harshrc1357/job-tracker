// What the Linker does differently for a step of an assessment. Pure, no I/O.
//
// decideLink knows Applications; it does not know that a role-less "Reminder: your assessment
// expires tomorrow" from a test platform belongs to the invite that platform sent last week. The
// AssessmentBook does. This puts the two together, in three rules:
//
// 1. The conversation decides first (B1): an email whose thread already belongs to an Application
//    stays there.
// 2. Otherwise an email that joins an assessment follows that assessment to its Application. A
//    certain join (test link, requisition id, thread) overrides a weaker guess of decideLink; a
//    weaker join (same vendor, employer only) only fills in where decideLink had nothing.
// 3. Guards from section B: a reminder, expiry, submission or result never creates an Application
//    and never reopens a rejected one; an invite creates one only when it names a role.

import { REOPENING_KINDS } from "@/lib/link/nextState";
import type { Decision, EmailFacts } from "@/lib/link/types";
import { CERTAIN_RULES, type AssessmentBook, type ChainEmail, type PlacementRule } from "./group";
import { STARTING_EVENTS, type AssessmentSignal } from "./signal";

const RULE_TEXT: Record<PlacementRule, string> = {
  thread: "same Gmail thread as an earlier email of this assessment",
  token: "same test link or event id as an earlier email of this assessment",
  requisition: "same requisition id as an earlier email of this assessment",
  "same-subject": "repeats the subject of an earlier email of this assessment",
  role: "same employer and role as an earlier email of this assessment",
  application: "the assessment's Application",
  "vendor-nearest": "the latest open test from the same test platform",
  "employer-only": "the only open assessment at this employer",
  new: "starts an assessment",
  "new-invite-missing": "starts an assessment whose invite never arrived",
  broadcast: "mass mail",
  orphan: "names no employer, role or test link",
};

export type ChainFacts = EmailFacts & { emailId: number; assessment?: AssessmentSignal | null };

// The assessment signal of an email the Linker should treat as a step of an assessment.
export function chainSignal(email: ChainFacts): AssessmentSignal | null {
  return email.kind === "assessment" && email.assessment && !email.assessment.broadcast ? email.assessment : null;
}

export const startsAssessment = (signal: AssessmentSignal) => STARTING_EVENTS.includes(signal.event);

// The role the Linker should read: the extracted one, else the one the subject or body names (B3).
export function withRoleHint<T extends ChainFacts>(email: T): T {
  const signal = chainSignal(email);
  return signal && !email.role && signal.roleHint ? { ...email, role: signal.roleHint } : email;
}

export function chainEmailOf(email: ChainFacts, signal: AssessmentSignal, applicationId: number | null): ChainEmail {
  return {
    emailId: email.emailId,
    threadId: email.threadId,
    receivedAt: email.receivedAt,
    fromMe: email.fromMe,
    employer: email.employer,
    role: email.role,
    applicationId,
    signal,
  };
}

export function assessmentDecision(
  email: ChainFacts,
  signal: AssessmentSignal,
  decision: Decision,
  book: AssessmentBook,
  apps: readonly { id: number; rejected: boolean }[],
): Decision {
  const starting = startsAssessment(signal) && !email.fromMe;

  // Rule 1. Only a new test reopens a rejected Application, never a late reminder for an old one.
  if (decision.action === "attach" && decision.confidence >= 1) {
    if (decision.reopen && !starting) {
      return { ...decision, reopen: false, flagged: false, evidence: "thread belongs to a rejected application; a follow-up of its assessment does not reopen it" };
    }
    return decision;
  }

  const peek = book.peek(chainEmailOf(email, signal, null));
  const target = peek.applicationId !== null ? apps.find((a) => a.id === peek.applicationId) : undefined;
  const certain = CERTAIN_RULES.includes(peek.rule);

  // Rule 2.
  if (target) {
    if (decision.action === "attach" && decision.applicationId === target.id) return decision;
    // decideLink matched employer and role itself; a weak assessment join does not overrule that.
    if (decision.action === "attach" && !certain) return decision;
    const reopen = target.rejected && starting && REOPENING_KINDS.includes(email.kind);
    return {
      action: "attach",
      applicationId: target.id,
      confidence: certain ? 0.92 : 0.78,
      flagged: !certain || reopen,
      reopen,
      evidence: `assessment: ${RULE_TEXT[peek.rule]}`,
    };
  }

  // Rule 3.
  if (decision.action === "create") {
    if (!starting) {
      return { action: "ask", confidence: 0.4, candidates: [], evidence: `assessment ${signal.event} with no earlier invite linked to an application; not creating one` };
    }
    if (!email.role) {
      return { action: "ask", confidence: 0.45, candidates: [], evidence: "assessment invite names no role and no application at this employer; not creating one" };
    }
  }
  if (decision.action === "attach" && decision.reopen && !starting) {
    return { ...decision, reopen: false, evidence: `${decision.evidence}; a follow-up of an assessment does not reopen it` };
  }
  return decision;
}
