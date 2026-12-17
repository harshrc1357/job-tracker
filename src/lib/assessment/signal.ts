// What an email says about an assessment, read from its sender, subject and body. Pure, no I/O.
//
// The classifier decides the category. This decides, for mail in the assessment chain, WHICH step
// of the chain it is (invite, reminder, submission...) and pulls out the things that tie it to one
// test and one role: the vendor, the test name, a role named in the body, requisition ids and the
// test's own link or event id. Every rule here comes from docs/assessment-link-patterns.md; the
// ids in comments (A7, B4, C1...) point at it.
//
// Rules are written against the SHAPE of the mail (a "Reminder:" prefix, a vendor's domain, "has
// been submitted"), never against one employer, so a new employer using the same vendor or the
// same wording is read the same way.

import { usableRole } from "@/lib/link/normalize";

export const ASSESSMENT_EVENTS = [
  "invite", // A1-A4: asked to take a test now
  "prep", // A5: what to expect, a heads-up that the vendor will write
  "access", // A6: login link, access code, event id
  "reminder", // A7, A8: nudge about a test already sent
  "expiring", // A9: deadline close
  "expired", // A9: deadline passed; can be reactivated, so not a rejection
  "submitted", // A10
  "result", // A11: score or feedback report; ends the chain, not a rejection
  "next_stage", // A12: one-way video or AI interview that follows the test
  "correction", // A13: replaces the test sent earlier
  "cancelled", // A14
] as const;
export type AssessmentEvent = (typeof ASSESSMENT_EVENTS)[number];

// Events that start an assessment. Every other event is about one that already exists, so it may
// join one but never creates an Application or a new assessment by itself (guards in section B).
export const STARTING_EVENTS: readonly AssessmentEvent[] = ["invite", "next_stage", "prep"];

export type AssessmentSignal = {
  event: AssessmentEvent;
  vendor: string | null;
  testName: string | null;
  // A job title the subject or body names, for mail whose extracted role is empty (A2, B3).
  roleHint: string | null;
  // Requisition ids (B2), upper-cased.
  reqIds: string[];
  // The test's own link or event id (B4). Ties a reminder or submission to its invite.
  tokens: string[];
  // Subject with Re:/Fwd:/Reminder: prefixes removed, lower case (B1 when thread id is missing, A7).
  baseSubject: string;
  // Mass mail or a nudge naming nothing (C1-C3, C6): never counted, never linked.
  broadcast: boolean;
};

// What the mail is, when it is in the Assessment category but is not about a test (C4, C5).
export type NotAssessment = { notAssessment: "applied" | "reminder"; reason: string };

export type SignalInput = {
  category: string;
  subject: string | null;
  body: string | null;
  fromEmail: string | null;
};

// Test platforms. They carry the test, never employ the candidate, so they are never the employer.
// Keyed by domain; a subdomain matches too. Hiring marketplaces that also employ (micro1, Turing,
// Terac) are listed so their mail is read as assessment mail, and marked as possible employers.
export const VENDORS: readonly { domain: string; name: string; canEmploy?: boolean }[] = [
  { domain: "hackerrank.com", name: "HackerRank" },
  { domain: "hackerrankforwork.com", name: "HackerRank" },
  { domain: "hackerearth.com", name: "HackerEarth" },
  { domain: "codesignal.com", name: "CodeSignal" },
  { domain: "codility.com", name: "Codility" },
  { domain: "coderbyte.com", name: "Coderbyte" },
  { domain: "coderpad.io", name: "CoderPad" },
  { domain: "qualified.io", name: "Qualified" },
  { domain: "testdome.com", name: "TestDome" },
  { domain: "testgorilla.com", name: "TestGorilla" },
  { domain: "devskiller.com", name: "DevSkiller" },
  { domain: "imocha.io", name: "iMocha" },
  { domain: "mettl.com", name: "Mercer Mettl" },
  { domain: "vervoe.com", name: "Vervoe" },
  { domain: "glider.ai", name: "Glider" },
  { domain: "adaface.com", name: "Adaface" },
  { domain: "woven.dev", name: "Woven" },
  { domain: "karat.com", name: "Karat" },
  { domain: "karat.io", name: "Karat" },
  { domain: "criteriacorp.com", name: "Criteria" },
  { domain: "shl.com", name: "SHL" },
  { domain: "modernhire.com", name: "Modern Hire" },
  { domain: "hirevue.com", name: "HireVue" },
  { domain: "hireflix.com", name: "Hireflix" },
  { domain: "spark-hire.com", name: "Spark Hire" },
  { domain: "sparkhire.com", name: "Spark Hire" },
  { domain: "willo.video", name: "Willo" },
  { domain: "predictiveindex.com", name: "Predictive Index" },
  { domain: "pymetrics.com", name: "pymetrics" },
  { domain: "pymetrics.ai", name: "pymetrics" },
  { domain: "harver.com", name: "Harver" },
  { domain: "alvalabs.io", name: "Alva Labs" },
  { domain: "crosschq.com", name: "Crosschq" },
  { domain: "cultureindex.com", name: "Culture Index" },
  { domain: "micro1.ai", name: "micro1", canEmploy: true },
  { domain: "turing.com", name: "Turing", canEmploy: true },
  { domain: "terac.com", name: "Terac", canEmploy: true },
];

const VENDOR_NAMES = new Set(VENDORS.filter((v) => !v.canEmploy).map((v) => v.name.toLowerCase()));

// A test platform's name, which must never stand as the employer (B8; E: "Predictive Index" stored as employer).
export function isTestVendorName(raw: string | null): boolean {
  if (!raw) return false;
  const name = raw.trim().toLowerCase().replace(/\s+(inc|llc|ltd)\.?$/, "");
  return VENDOR_NAMES.has(name);
}

const addressOf = (from: string | null) => (from?.match(/<([^<>]+)>/)?.[1] ?? from ?? "").trim().toLowerCase();

const hostMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export function vendorOfSender(fromEmail: string | null): string | null {
  const host = addressOf(fromEmail).split("@")[1] ?? "";
  return VENDORS.find((v) => hostMatches(host, v.domain))?.name ?? null;
}

// The vendor named in a link of the body, for invites an ATS or the employer relays.
function vendorInBody(body: string): string | null {
  for (const url of body.match(URL_RE) ?? []) {
    const host = hostOf(url);
    const v = host && VENDORS.find((x) => hostMatches(host, x.domain));
    if (v) return v.name;
  }
  return null;
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// Reply, forward and reminder prefixes, stripped repeatedly ("Re: Reminder: Fwd: ...").
const PREFIX = /^\s*(re|fwd?|fw|aw|reminder( about)?|friendly reminder|gentle reminder|final reminder|action required|urgent|last chance)\s*[:\-–|]\s*/i;

export function baseSubjectOf(subject: string | null): string {
  let s = (subject ?? "").trim();
  for (let i = 0; i < 5; i++) {
    const next = s.replace(PREFIX, "");
    if (next === s) break;
    s = next;
  }
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

// Words for a test. "Interview" alone is not here: that is the Interview category's job.
const TEST = String.raw`(assessments?|tests?|challenges?|questionnaires?|screening questions|evaluations?|exercises?|take-?home|hackerrank|codesignal|codility)`;

type Rule = { event: AssessmentEvent; subject?: RegExp; body?: RegExp };

// First match wins, so the most specific step comes first: a reminder that the test "expires in
// 24 hours" is an expiry warning, and "Reminder: thank you for completing" is a submission.
export const EVENT_RULES: readonly Rule[] = [
  { event: "cancelled", subject: /\b(cancell?ed|withdrawn|rescinded)\b/i },
  { event: "correction", subject: /\bcorrect(ion|ed)\b/i, body: /\b(sent|shared) (you )?the wrong (link|assessment|test)\b/i },
  {
    event: "submitted",
    subject: new RegExp(
      String.raw`\b(has been (successfully )?(submitted|completed|received)|thanks? (you )?for (taking|completing|submitting|finishing)|submission (confirmation|confirmed|received)|you('ve| have) (successfully )?completed|(assessment|test|screening|challenge|interview) (is )?(completed?|submitted)\b|completed?: |we('ve| have) received your (submission|responses?|answers))`,
      "i",
    ),
  },
  { event: "expired", subject: /\b(has|have|had) expired\b|\bexpired\b/i },
  {
    event: "expiring",
    subject: /\b(expires?|expiring|closes?|due) (in|within|soon|tomorrow|today)\b|\b\d+ (hours?|days?) (left|remaining)\b|\bdeadline (approaching|tomorrow|today)\b/i,
  },
  {
    event: "reminder",
    subject: /\breminder\b|\bfollow(ing)?[- ]?up\b(?! questions)|\bstill interested\b|\b(not|haven'?t) (yet )?(completed|started|finished)\b|\bextend(ed|ing)? (the |your )?deadline\b|\bpending (assessment|test)\b|\bdon'?t forget\b|\blast chance\b/i,
  },
  {
    event: "result",
    subject: /\b(feedback report|candidate report|(assessment|test) (feedback|results?|score)|your (results|score)( are| is)? (ready|available))\b/i,
  },
  { event: "access", subject: /\bevent id\b|\blog ?in (link|details|credentials)\b|\baccess (code|link|details)\b|\byour credentials\b/i },
  { event: "prep", subject: /\bwhat to expect\b|\bgetting started\b|\bprepare for\b|\bpreparation\b|\bpractice (test|assessment)\b/i },
  {
    event: "next_stage",
    subject: /\b(video interview|one[- ]way interview|async(hronous)? interview|recorded interview|ai[- ]?(led |powered )?interview|ai recruiter)\b/i,
  },
  // Body-only fallbacks for subjects that say nothing ("Your next step with X", "Update").
  { event: "submitted", body: /\b(your (assessment|test|submission|responses?) (has|have) been (successfully )?(submitted|received|completed))\b|\bthank(s| you) for (taking|completing|submitting) (the |your |our )/i },
  { event: "expiring", body: /\b(link|assessment|test|invitation) (will )?expires? (in|within|on|after) \d/i },
  { event: "next_stage", body: /\b(record (a|your) (short )?video|(one[- ]way|async(hronous)?|recorded) (video )?interview|ai[- ]?(led )?interview)\b/i },
];

// An instruction to take a test now (C4: "thank you for applying" that only previews a test is
// not one). Read from the body.
const TAKE_TEST_NOW = new RegExp(
  String.raw`\b(complete|take|start|begin|finish|access|launch|click)\b[^.\n]{0,60}\b${TEST}|\b${TEST}\b[^.\n]{0,40}\b(link|below|here|by|within|deadline|due)\b|\binvit(ed|ation|es you)\b[^.\n]{0,60}\b${TEST}`,
  "i",
);

// A behavioural or skills survey is a test of the candidate, unlike a survey about the hiring process
// ("we use this survey to evaluate compatibility", "helps us understand your natural skills").
const BEHAVIORAL_SURVEY = /\b(survey|questionnaire|profile)\b[^.\n]{0,80}\b(skills|compatib\w*|personality|behaviou?r\w*|aptitude|work style|cognitive)\b|\b(personality|behaviou?ral|aptitude|cognitive|work style) (survey|questionnaire|profile|test)\b/i;

const ASSESSMENT_SUBJECT = new RegExp(
  String.raw`\b${TEST}\b|\bpre-?screen(ing)?\b|\bnext step\b|\binvit(e|ed|ation)s?\b|\btasks? await\b`,
  "i",
);

// A nudge to finish the application form or tax/EEO paperwork (C5). Not a test.
const FORM_NUDGE = /\b(complete|finish|continue) your application\b|\bapplication (is )?incomplete\b|\bincomplete application\b|\b(wotc|work opportunity tax|tax credit|eeo|self[- ]identification|voluntary disclosure|diversity (form|survey|questionnaire))\b/i;
const PAPERWORK = /\b(wotc|work opportunity tax|tax credit|eeo|self[- ]identification|voluntary disclosure|diversity (form|survey|questionnaire))\b/i;
// A test of skills, which paperwork never is.
const SKILLS_TEST = /\b(assessments?|coding|challenges?|hackerrank|codesignal|codility|take-?home|skills? test|aptitude|cognitive)\b/i;
const THANKS_FOR_APPLYING = /\bthank(s| you) for (applying|your application|your interest)\b|\bapplication (received|submitted|confirmation)\b/i;

// Template text nobody filled in (C3), and mass hiring mail (C2).
const PLACEHOLDER = /#\s*(first\s*)?name\s*#|\{\{\s*\w+\s*\}\}|\[(first ?name|candidate name|name)\]|%recipient\.\w+%/i;
// Pay in the subject ("$240 - $280/hr", "$140,000-$180,000/year Opportunity") is how gig and
// talent-marketplace blasts sell themselves; an employer's own test invite never carries it.
const PAY_IN_SUBJECT = /\$\s?\d[\d,.]*\s*(k\b|\/\s*(hour|hr|h|year|yr)\b|per hour\b|[-–]\s*\$)/i;
const MARKETING_SUBJECT = /^hiring:|\bcreate your [\w ]{2,30} account\b|\bnew (coding )?projects are (open|live)\b|\bjoin [\w ]{2,30} projects\b|\bcaught our attention\b|\bevaluating your .{0,20}career opportunities\b/i;
const BLAST = /\b(join our (talent|expert|freelance) (pool|network|community)|earn (up to )?\$\d|paid (ai )?(training|tasks?|projects?) (for|with) experts|now hiring (experts|freelancers|contributors)|weekly newsletter|you('re| are) receiving this (newsletter|because you signed up))\b/i;

// micro1 and similar AI-interview marketplaces send nudges that name no role, no employer and no
// link of the test (C1). They say an assessment exists, never which one.
const GENERIC_NUDGE = /^(micro1 interview invite|ai interview with micro1|start (your )?micro1 interview|(your )?ai interview is complete|complete your (ai )?interview|reminder: your interview)$/i;

// "Complete your assessment for <Role>", "Screening Questions for <Role>", "joining us as a <Role>". B3.
const ROLE_IN_SUBJECT: readonly RegExp[] = [
  /\b(?:assessment|test|questions|challenge|screening|evaluation) for (?:the |our |your )?(.{3,90}?)(?: (?:position|role|opening|opportunity))?(?: at .{2,60})?$/i,
  /\bapplication update for (?:the )?(.{3,90}?)(?: (?:position|role))?$/i,
  /\byour (?:screening|assessment|submission) for (?:the )?(.{3,90}?) has been\b/i,
  /\byour (.{3,80}?) application is moving forward\b/i,
  /\binterview for (?:the )?(.{3,90}?)(?: (?:position|role))?$/i,
];
const ROLE_IN_BODY: readonly RegExp[] = [
  /\bjoining us as (?:an? |our )?([A-Z][^.,;:\n()]{2,80}?)(?=[.,;:\n(]| at | with | on )/,
  /\b(?:for|to) the ([A-Z][^.,;:\n()]{2,80}?) (?:position|role|opening)\b/,
  /\bposition (?:of )?([A-Z][^.,;:\n()]{2,80}?) at\b/,
  /\bapplication (?:for|to) (?:the )?([A-Z][^.,;:\n()]{2,80}?) (?:at|with|position|role)\b/,
  /\b(?:interview|assessment) for (?:the )?([A-Z][^.,;:\n()]{2,80}?) (?:position|role)\b/,
];

// "<Co> invited you to take <Test>", "Thanks for taking the <Test>", "Assessment completed: <Test>".
const TEST_NAME: readonly RegExp[] = [
  /\binvited you to (?:take|complete) (?:the |a |an )?(.{3,80}?)(?: for .*)?$/i,
  /\bthanks? (?:you )?for taking (?:the |our )?(.{3,80})$/i,
  /\b(?:assessment|test) completed:\s*(.{3,80})$/i,
  /\byour (.{3,60}?(?:assessment|test|challenge))\b/i,
];

// "JR-12345", "R0123456", "REQ-7788", "Job ID: 123456", "Requisition 5521". B2.
const REQ_ID: readonly RegExp[] = [
  /\b(JR[-_ ]?\d{3,})\b/gi,
  /\b(REQ[-_ ]?\d{3,})\b/gi,
  /\b(R\d{5,})\b/g,
  /\b(?:job|requisition|req|posting)\s*(?:id|#|number|no\.?)?\s*[:#]?\s*(\d{4,})\b/gi,
];

// Event and session ids printed in the mail ("Event ID: LPA-8F2K"). B4.
const EVENT_ID = /\b(?:event|session|invitation|test)\s*(?:id|code)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,})\b/gi;

// A path segment that identifies one test or one invitation: long, and with digits in it. Shared
// links ("/login", "/support") have neither, and tracking links are unique per email, so they can
// never wrongly join two emails; they simply never match.
const ID_SEGMENT = /^(?=.*\d)[a-z0-9_-]{8,}$/i;

function tokensOf(body: string): string[] {
  const out = new Set<string>();
  for (const url of body.match(URL_RE) ?? []) {
    const host = hostOf(url);
    if (!host) continue;
    const vendor = VENDORS.some((v) => hostMatches(host, v.domain));
    const testPath = /\/(test|tests|assessment|assessments|invite|invitation|interview|challenge|candidate|take)\b/i.test(url);
    if (!vendor && !testPath) continue;
    let path: string;
    try {
      path = new URL(url).pathname;
    } catch {
      continue;
    }
    for (const seg of path.split("/")) if (ID_SEGMENT.test(seg)) out.add(`${host}/${seg.toLowerCase()}`);
  }
  for (const m of body.matchAll(EVENT_ID)) out.add(`event:${m[1].toUpperCase()}`);
  return [...out];
}

function reqIdsOf(text: string): string[] {
  const out = new Set<string>();
  for (const re of REQ_ID) for (const m of text.matchAll(re)) out.add(m[1].toUpperCase().replace(/[-_ ]/g, ""));
  return [...out];
}

function firstGroup(text: string, patterns: readonly RegExp[]): string | null {
  for (const p of patterns) {
    const m = text.match(p);
    if (m?.[1]) return m[1].trim().replace(/\s+/g, " ").replace(/[.!]+$/, "");
  }
  return null;
}

// Text above a quoted or forwarded block. The quote is history (A15) and its links and ids belong
// to the earlier mail, which is already read on its own.
export function ownPart(body: string): string {
  const cut = body.search(/^-{5,}\s*forwarded message|^begin forwarded message|^on .{4,120}wrote:\s*$|^from: .+\nsent: /im);
  return cut > 0 ? body.slice(0, cut) : body;
}

// Categories whose mail can belong to an assessment chain (D7). Rejection is the chain's end and is
// linked as a rejection; Offer and Staffing never are.
const CHAIN_CATEGORIES = new Set(["Assessment", "Reminder", "Verification", "Applied", "Screening", "Interview"]);

// Whether this email is part of an assessment chain at all. Mail in the Assessment category always
// is (unless notAssessment says otherwise); mail in another category only with a strong sign: a
// test platform's sender or link, or a subject that names a test.
function inChain(input: SignalInput, subject: string): boolean {
  if (input.category === "Assessment") return true;
  if (!CHAIN_CATEGORIES.has(input.category)) return false;
  if (vendorOfSender(input.fromEmail)) return true;
  // An employer's own expiry or reminder mail filed as Reminder ("Your Assessments Expire in 24
  // hours"). Only a word for the test itself counts: job titles carry "Test" and "Evaluation" too
  // ("AI Test Engineer", "Evaluation Specialist"), and those are application receipts.
  return input.category === "Reminder" && NAMED_TEST.test(subject) && !FORM_NUDGE.test(subject);
}

const NAMED_TEST = /\b(assessments?|coding (test|challenge)|online test|take-?home|hackerrank|codesignal|codility|questionnaire)\b/i;

// Mail filed as Assessment that is not about a test (C4, C5), and what it is instead.
export function notAssessmentOf(input: SignalInput): NotAssessment | null {
  if (input.category !== "Assessment") return null;
  const subject = input.subject ?? "";
  const body = ownPart(input.body ?? "");
  const vendor = vendorOfSender(input.fromEmail) ?? vendorInBody(body);
  if (vendor) return null;
  const takeNow = TAKE_TEST_NOW.test(subject) || TAKE_TEST_NOW.test(body) || BEHAVIORAL_SURVEY.test(body);
  // Tax and equal-opportunity forms are questionnaires, but about paperwork, not skills.
  if (PAPERWORK.test(`${subject}\n${body}`) && !SKILLS_TEST.test(`${subject}\n${body}`)) {
    return { notAssessment: "reminder", reason: "tax or equal-opportunity paperwork, not a test" };
  }
  if (FORM_NUDGE.test(subject) && !/\btake assessment\b|\bassessment link\b/i.test(body)) {
    return { notAssessment: "reminder", reason: "a nudge to finish the application form or its paperwork, not a test" };
  }
  if (!takeNow && FORM_NUDGE.test(body) && !ASSESSMENT_SUBJECT.test(subject)) {
    return { notAssessment: "reminder", reason: "a nudge to finish the application form or its paperwork, not a test" };
  }
  if (THANKS_FOR_APPLYING.test(subject) && !takeNow) {
    return { notAssessment: "applied", reason: "an application receipt that only previews a later test" };
  }
  return null;
}

export function assessmentSignal(input: SignalInput): AssessmentSignal | null {
  const subject = (input.subject ?? "").trim();
  const fullBody = input.body ?? "";
  const body = ownPart(fullBody);
  const vendor = vendorOfSender(input.fromEmail) ?? vendorInBody(body);

  if (!inChain(input, subject)) return null;
  if (notAssessmentOf(input)) return null;

  let event: AssessmentEvent | null = null;
  for (const rule of EVENT_RULES) {
    if (rule.subject?.test(subject) || rule.body?.test(body)) {
      event = rule.event;
      break;
    }
  }
  // Nothing more specific: mail in the chain that asks for a test is an invite. Mail from another
  // category that matched no step is left to its category.
  if (!event) {
    if (input.category === "Assessment" || TAKE_TEST_NOW.test(subject) || TAKE_TEST_NOW.test(body)) event = "invite";
    else return null;
  }
  // A Verification mail is a code or a link, whatever its subject (A6).
  if (input.category === "Verification") event = "access";

  const roleRaw = firstGroup(subject, ROLE_IN_SUBJECT) ?? firstGroup(body.slice(0, 3000), ROLE_IN_BODY);
  const roleHint = roleRaw && !isTestVendorName(roleRaw) ? usableRole(roleRaw, null) : null;
  const testName = firstGroup(subject, TEST_NAME);
  const baseSubject = baseSubjectOf(subject);
  const tokens = tokensOf(body);

  const broadcast =
    PLACEHOLDER.test(subject) ||
    PLACEHOLDER.test(body.slice(0, 600)) ||
    BLAST.test(subject) ||
    PAY_IN_SUBJECT.test(subject) ||
    MARKETING_SUBJECT.test(subject) ||
    BLAST.test(body.slice(0, 1500)) ||
    (GENERIC_NUDGE.test(baseSubject) && !roleHint && tokens.length === 0);

  return {
    event,
    vendor,
    testName,
    roleHint,
    reqIds: reqIdsOf(`${subject}\n${body}`),
    tokens,
    baseSubject,
    broadcast,
  };
}
