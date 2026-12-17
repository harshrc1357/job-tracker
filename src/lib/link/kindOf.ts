// The one place a stored email becomes a kind for the Linker. The sync-time linker and the
// rebuild after an override both call it, so neither can know a rule the other does not.

import { isCategory, isReminderCategory } from "@/lib/categories";
import { assessmentSignal, notAssessmentOf, vendorOfSender } from "@/lib/assessment/signal";
import { STAGE_MOVING_EVENTS, eventOfRow } from "@/lib/interview/events";
import { KIND_BY_CATEGORY, type EmailKind } from "./types";

// interviewEvent and body are optional: callers that only decide whether to ping do not have
// them, and an unlabelled row is then read from its subject alone (the interview rules and the
// assessment rules both).
type Row = { category: string; fromEmail: string | null; subject: string | null; interviewEvent?: string | null; body?: string | null };

// Mail that lists openings or asks for feedback says nothing about an application of the
// owner. The classifier sometimes calls it Applied or Screening, and the mail then made
// Applications (real rows: Glenmoor, GLX, Kirkwood, Lowell, HYLOX from ZipRecruiter alerts).
// Each rule names the sender it is safe for: "is hiring" in a recruiter's own mail is not an alert.
const ALERT_RULES: { sender: RegExp; subject?: RegExp }[] = [
  { sender: /^alerts@([a-z0-9-]+\.)*ziprecruiter\.com$/ },
  { sender: /@([a-z0-9-]+\.)*ziprecruiter\.com$/, subject: /\b(opening for you|may want to hire you|is hiring now|has an open position)\b/i },
  { sender: /@([a-z0-9-]+\.)*wellfound\.com$/, subject: /^new jobs?:/i },
  { sender: /@([a-z0-9-]+\.)*linkedin\.com$/, subject: /\bis hiring (for|a|an)\b/i },
];

// A request to rate the hiring process, from any sender.
// "Tell us about your experience with Python" is a recruiter's question, so this one needs the hiring process named.
const SURVEY_SUBJECT = [
  /\blove to hear about your .{0,40}experience\b/i,
  /\bhow was your .{0,40}experience\b/i,
  /\brate your .{0,40}experience\b/i,
  /\btell us about your (\w+ ){0,2}(application|interview|hiring|recruiting|candidate) experience\b/i,
];

const addressOf = (from: string | null) => (from?.match(/<([^<>]+)>/)?.[1] ?? from ?? "").trim().toLowerCase();

function isJobAlertOrSurvey({ fromEmail, subject }: Row): boolean {
  const sender = addressOf(fromEmail);
  const text = subject ?? "";
  if (SURVEY_SUBJECT.some((p) => p.test(text))) return true;
  return ALERT_RULES.some((rule) => rule.sender.test(sender) && (!rule.subject || rule.subject.test(text)));
}

// Categories whose mail is re-read as a step of an assessment when a test platform sent it or it
// names the test (docs/assessment-link-patterns.md D7). Verification is not: a login code is linked
// to nothing, whoever sent it. Rejection and Offer keep their own meaning.
const ASSESSMENT_CHAIN_KINDS = new Set(["Reminder", "Applied", "Interview"]);

export function kindOf(row: Row): EmailKind {
  if (!isCategory(row.category)) return "marketing";
  if (isJobAlertOrSurvey(row)) return "marketing";
  const input = { category: row.category, subject: row.subject, body: row.body ?? null, fromEmail: row.fromEmail };
  if (row.category === "Assessment") {
    // Filed as Assessment but not about a test (C4, C5): an application receipt or a form nudge.
    const not = notAssessmentOf(input);
    if (not) return not.notAssessment;
    // Mass mail and nudges that name nothing (C1-C3) touch no Application, whatever interview they offer.
    if (assessmentSignal(input)?.broadcast) return "marketing";
  }
  // Mail a test platform sent is a step of an assessment, even when it is a one-way video or AI
  // interview: that follows a test as the next assessment (docs/assessment-system.md).
  if ((row.category === "Assessment" || ASSESSMENT_CHAIN_KINDS.has(row.category)) && vendorOfSender(row.fromEmail)) {
    const signal = assessmentSignal(input);
    if (signal && !signal.broadcast) return "assessment";
  }
  // Otherwise the interview event outranks the category (an AI interview an employer sends, filed
  // as Assessment, is an interview).
  const interview = interviewKind(row);
  if (interview && interview !== "applied") return interview;
  // Test-platform mail filed elsewhere is a step of an assessment (D7). That includes mail filed as
  // Interview that the interview rules read only as a receipt.
  if (ASSESSMENT_CHAIN_KINDS.has(row.category)) {
    const signal = assessmentSignal(input);
    if (signal && !signal.broadcast) return "assessment";
  }
  return interview ?? KIND_BY_CATEGORY[row.category];
}

// The interview event outranks the category it was filed under, for these cases only:
//  - an AI or video interview filed as Assessment, an interview reminder filed as Reminder, or
//    an invitation inside an Applied acknowledgement still means the Interview stage was reached;
//  - a cancellation filed as Rejection closes nothing: the employer called off a meeting, not the
//    application, so it is a reminder-like note that moves no stage.
// It never turns an Offer, a Verification, or a Staffing job description into anything else.
function interviewKind(row: Row): EmailKind | null {
  if (row.category === "Offer" || row.category === "Verification" || row.category === "Staffing/recruiter") return null;
  const event = eventOfRow(row);
  // Filed as Interview, yet the rules found only an application receipt in it.
  if (!event) return row.category === "Interview" ? "applied" : null;
  if (event === "cancelled" || event === "no_show") return "reminder";
  if (event === "rejected") return "rejection";
  if (row.category === "Rejection") return null;
  return STAGE_MOVING_EVENTS.includes(event) ? "interview" : null;
}

// Whether this mail may interrupt the owner: a Telegram message on arrival, or a "due soon" reminder.
// A job alert the classifier filed as Screening says nothing about an application of theirs.
export function canPing(row: Row): boolean {
  if (!isReminderCategory(row.category)) return false;
  const kind = kindOf(row);
  if (kind === "marketing") return false;
  // Filed as Assessment, but a receipt or a form nudge (C4, C5): there is no test to be reminded of.
  return row.category !== "Assessment" || kind === "assessment";
}
