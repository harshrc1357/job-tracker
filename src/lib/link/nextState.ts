import type { InterviewEvent } from "@/lib/interview/events";
import type { ApplicationState, EmailKind, Stage } from "./types";
import { STAGES } from "./types";

const STAGE_BY_KIND: Partial<Record<EmailKind, Stage>> = {
  applied: "Applied",
  screening: "Screening",
  assessment: "Assessment",
  interview: "Interview",
  offer: "Offer",
};

// Only these can reopen a rejected application. A late Applied confirmation, a reminder
// or a repeat rejection says nothing new about whether the employer is back in touch.
export const REOPENING_KINDS: readonly EmailKind[] = ["screening", "assessment", "interview", "offer"];

// Interview mail that is about something already under way: a reminder, a completion notice,
// a process outline, his own note. An AI-interview platform keeps sending "complete your
// interview" reminders after the employer has said no, and those must not reopen anything.
const NO_NEWS: readonly InterviewEvent[] = ["reminder", "completed", "outline", "followup", "cancelled", "no_show"];

// Whether this email can reopen a rejected application: it moves the process forward and is
// news, not a nudge about the past.
export const reopens = (email: { kind: EmailKind; interviewEvent?: InterviewEvent | null }) =>
  REOPENING_KINDS.includes(email.kind) && !(email.interviewEvent && NO_NEWS.includes(email.interviewEvent));

const rank = (stage: Stage) => STAGES.indexOf(stage);

export function nextState(
  current: ApplicationState,
  // reopens: false for mail that is about a step already under way, such as a vendor's reminder for a
  // test sent before the rejection. It still moves nothing backwards, and never reopens.
  email: { kind: EmailKind; round: number | null; interviewEvent?: InterviewEvent | null; reopens?: boolean },
): ApplicationState {
  const flags = [...current.flags];

  if (email.kind === "rejection") {
    if (current.status === "rejected") return { ...current, flags };
    if (current.stage === "Offer") flags.push("offer-rescinded");
    return { ...current, status: "rejected", flags };
  }

  let status = current.status;
  if (status === "rejected" && REOPENING_KINDS.includes(email.kind) && email.reopens === false) return { ...current, flags };
  if (status === "rejected" && reopens(email)) {
    status = "open";
    flags.push("reopened");
  }

  const target = STAGE_BY_KIND[email.kind];
  const stage = target && rank(target) > rank(current.stage) ? target : current.stage;

  let round = current.round;
  // A stated number wins. "Next round" with no number is one past the last one seen, and at
  // least 2, since a round 1 happened even if its mail never reached us. The exact count is
  // interviewTimeline's job (src/lib/interview/timeline.ts); the store refreshes it after linking.
  if (email.kind === "interview") {
    const implied = email.interviewEvent === "next_round" ? Math.max(current.round + 1, 2) : 1;
    round = Math.max(current.round, email.round ?? implied);
  }

  return { stage, round, status, flags };
}
