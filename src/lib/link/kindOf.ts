// The one place a stored email becomes a kind for the Linker. The sync-time linker and the
// rebuild after an override both call it, so neither can know a rule the other does not.

import { isCategory, isReminderCategory } from "@/lib/categories";
import { assessmentSignal, notAssessmentOf } from "@/lib/assessment/signal";
import { KIND_BY_CATEGORY, type EmailKind } from "./types";

// body is optional: callers that only decide whether to ping pass none, and the assessment rules
// that need it then read the subject alone.
type Row = { category: string; fromEmail: string | null; subject: string | null; body?: string | null };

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
    // Mass mail and nudges that name nothing (C1-C3) touch no Application.
    if (assessmentSignal(input)?.broadcast) return "marketing";
  } else if (ASSESSMENT_CHAIN_KINDS.has(row.category)) {
    const signal = assessmentSignal(input);
    if (signal && !signal.broadcast) return "assessment";
  }
  return KIND_BY_CATEGORY[row.category];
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
