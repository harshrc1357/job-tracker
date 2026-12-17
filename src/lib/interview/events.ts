// What one email says about an interview. The category says which stage an email is about;
// this says what HAPPENED to an interview, which the category cannot: a reminder, a reschedule
// and a cancellation are all filed as Interview (or Reminder, or Rejection), and an AI video
// interview is often filed as Assessment. Counting categories counted emails, not interviews.
//
// Two sources, one vocabulary:
//   - the classifier's LLM call extracts it for new mail (prompt.ts), at no extra cost. That is
//     what copes with wording no rule here has seen;
//   - detectInterviewEvent below reads the stored subject and body. It labels mail stored before
//     the field existed, and is the fallback when the model gives no answer.
// resolveInterviewEvent decides between them. Everything downstream (kindOf, the Linker, the
// interview timeline, the counts) reads only the resolved value stored in interview_event.
//
// Built from a sweep of the owner's real interview mail (interview-link-patterns.md). The
// examples in the comments are paraphrased; no real mail is kept in this public source.

export const INTERVIEW_EVENTS = [
  // An interview is offered: a recruiter's invitation, a scheduling link, an AI/video interview link.
  "invite",
  // A time is fixed: "your interview has been scheduled", a calendar invitation or acceptance.
  "scheduled",
  "rescheduled",
  "cancelled",
  // A nudge about an interview already offered or booked: "coming up", "link expires", "final reminder".
  "reminder",
  // The interview happened: "thank you for completing your interview", "your video interview was submitted".
  "completed",
  // A further round: "next round", "second interview", "final interview", "round 3".
  "next_round",
  // The owner's own mail about an interview: a thank-you note, availability, a confirmation.
  "followup",
  // A rejection that follows an interview: "thank you for interviewing with us".
  "rejected",
  // A description of the interview process with nothing booked yet: "What to expect".
  "outline",
  // The interview was missed: "we missed you at your scheduled interview".
  "no_show",
] as const;

export type InterviewEvent = (typeof INTERVIEW_EVENTS)[number];

export function isInterviewEvent(value: unknown): value is InterviewEvent {
  return typeof value === "string" && (INTERVIEW_EVENTS as readonly string[]).includes(value);
}

// Stored in interview_event for mail that was looked at and is not about an interview, so that
// null keeps one meaning: not looked at yet (stored before the column existed).
export const NO_INTERVIEW = "none";

export const toStoredEvent = (event: InterviewEvent | null): string => event ?? NO_INTERVIEW;

// The interview event of a stored email. A labelled row says it outright; an unlabelled one is
// read by the rules on the spot, so counts are right before any backfill has run.
export function eventOfRow(row: {
  category: string;
  interviewEvent?: string | null;
  subject: string | null;
  body?: string | null;
  fromMe?: boolean;
}): InterviewEvent | null {
  if (isInterviewEvent(row.interviewEvent)) return row.interviewEvent;
  if (row.interviewEvent === NO_INTERVIEW) return null;
  return detectInterviewEvent({ category: row.category, subject: row.subject, body: row.body ?? null, fromMe: row.fromMe ?? false });
}

// Events that mean the application reached the Interview stage. A cancellation, a missed
// interview or a process outline do not by themselves; a rejection is its own kind.
export const STAGE_MOVING_EVENTS: readonly InterviewEvent[] = ["invite", "scheduled", "rescheduled", "reminder", "completed", "next_round", "followup"];

export type DetectInput = {
  category: string;
  subject: string | null;
  // Plain text. HTML bodies are read through their stored text rendering.
  body: string | null;
  fromMe: boolean;
};

// How much of the body is read. Invitations, reminders and rejections state their point
// near the top; the tail is signatures, legal footers and quoted history.
const BODY_CHARS = 4000;

// Quoted history in a reply. What the earlier message said is not what this one says.
const QUOTED_HISTORY = [
  /^on .{5,200}wrote:\s*$/im,
  /^-{2,}\s*original message\s*-{2,}/im,
  /^-{2,}\s*forwarded message\s*-{2,}/im,
  /^begin forwarded message/im,
  /^from: .+\nsent: /im,
];

// Sentences that mention an interview without offering one. Removed before any cue is read,
// so a real invitation that ends in one of these still counts, and an acknowledgement that
// only contains one does not.
const BOILERPLATE: RegExp[] = [
  // "If you are selected for an interview, a recruiter will contact you."
  /\b(if|once|should) (you are |you're |you have been |your (profile|application|qualifications|skills|experience) (is|are) )?(selected|shortlisted|chosen|a (good )?(match|fit)|qualified)\b[^.!?\n]{0,160}/gi,
  /\b(should|if) (your|you)\b[^.!?\n]{0,140}\b(we|someone|a (member|recruiter)|the (team|recruiter|hiring))\b[^.!?\n]{0,40}\b(will|would|may)\b[^.!?\n]{0,40}\b(contact|reach out|be in touch|invite)\b[^.!?\n]{0,120}/gi,
  /\b(selected|qualified|shortlisted|successful) (candidates|applicants)\b[^.!?\n]{0,160}/gi,
  /\bonly (those|candidates|applicants)\b[^.!?\n]{0,160}/gi,
  // "The interview process may take several weeks." in an acknowledgement.
  /\b(our|the) (interview|hiring|recruiting|selection) process (may|will|can|could|typically|usually|generally|includes?)\b[^.!?\n]{0,200}/gi,
  // Accommodation and anti-fraud footers.
  /\baccommodations?\b[^.!?\n]{0,200}/gi,
  /\b(scam|fraud|fraudulent|phishing|impersonat\w*)\b[^.!?\n]{0,200}/gi,
  /\b(never|will not|won't|does not|do not) (ask|request|require|conduct)\b[^.!?\n]{0,200}/gi,
  /[^.!?\n]*\b(does not|doesn't|never|will not|won't|cannot|can't)\b[^.!?\n]*\binterview\w*[^.!?\n]*/gi,
  // His own cover letter echoed back in an application receipt.
  /\bdear hiring (manager|team)\b[\s\S]*/gi,
  /\bi (would|'d) (welcome|love|appreciate|be (glad|happy|grateful))\b[^.!?\n]{0,160}/gi,
  // Preparation resources and tips.
  /\binterview (tips|prep(aration)?|resources|guide|questions)\b[^.!?\n]{0,120}/gi,
  // Rejection at the application stage, which mentions interviews it is NOT offering.
  /\bnot (been )?(selected|chosen|invited|moving forward) (for|to) (an? |the )?(interview|next)\b[^.!?\n]{0,120}/gi,
  /\b(currently |actively )?interviewing (other|additional|more) (candidates|applicants)\b[^.!?\n]{0,120}/gi,
  /\bdecided to (interview|move forward with|pursue|proceed with) (other|another|candidates|applicants)\b[^.!?\n]{0,160}/gi,
  /\b(no|not an?) interview (is|will be)?\b[^.!?\n]{0,80}/gi,
  // The general shape behind most of the above, found on real acknowledgements: a sentence that
  // talks about an interview conditionally or as a future possibility is not an invitation.
  // "We will reach out to schedule an interview if...", "Should you be invited to interview...",
  // "The next step may include a one-way video interview", "The first stage is typically...".
  /[^.!?\n]*\b(if|should|unless|whether|once we|after we)\b[^.!?\n]*\binterview\w*[^.!?\n]*/gi,
  /[^.!?\n]*\binterview\w*[^.!?\n]*\b(if|should|unless|whether)\b[^.!?\n]*/gi,
  /[^.!?\n]*\b(we('ll| will| would)|will (be in touch|reach out|contact)|may|might|can expect|typically|usually|generally|potentially|could)\b[^.!?\n]*\binterview\w*[^.!?\n]*/gi,
  // A bullet or numbered list of process steps, and the heading above one.
  /^[ \t]*([-*•·◦▪]|\d+[.)]|&nbsp;)[^\n]*\binterview\w*[^\n]*$/gim,
  /^[ \t]*(the |our )?interview(ing)? process[ \t:]*$/gim,
  // A job board's upsell button in its own application receipt (Wellfound).
  /^[ \t]*schedule your first interview[ \t]*$/gim,
  // Policies about interviews: guidelines, AI-use notices, recording consent.
  /[^.!?\n]*\binterview\w* (guidelines|policy|policies|faq|integrity|etiquette)\b[^.!?\n]*/gi,
  /[^.!?\n]*\b(prohibit|artificial intelligence|record your conversations)\b[^.!?\n]*/gi,
];

// Outside the Interview category the classifier did not see an interview as the point of the
// mail, so only a direct, present-tense invitation counts. An acknowledgement that describes
// interviews in general does not.
const DIRECT_INVITE: RegExp[] = [
  /^[^\n]*\binterview\b[^\n]*\b(invit\w*|schedul\w*|book|ready|request|confirm\w*|next step|awaits?|link)\b/im,
  /^[^\n]*\b(invit\w*|schedule|book|start|take|complete|begin)\b[^\n]*\binterview\b/im,
  /\b(you('ve| have) been|you are|we('d| would) like to|we('re| are) (pleased|excited|happy|delighted) to|we want to|i('d| would) like to|i want to)\b[^.!?\n]{0,40}\b(invit\w*|schedul\w*|set up|arrange|move you forward|advance you)\b[^.!?\n]{0,60}\binterview\b/i,
  /\b(please|click|use|tap|follow|select)\b[^.!?\n]{0,60}\b(schedule|book|start|take|complete|begin|record)\b[^.!?\n]{0,40}\binterview\b/i,
  /\b(schedule|book|start|take|complete|begin|record) your\b[^.!?\n]{0,40}\binterview\b/i,
  /\binvit(ed|es|ing)? you\b[^.!?\n]{0,40}\binterview\b/i,
];

const INTERVIEW_WORD = /\binterview(s|ed|ing|er)?\b/i;

// Ways of meeting someone that, in a Screening or Interview email, mean the same as an interview.
const MEETING_WORD = /\b(interview|call|chat|conversation|meeting|meet|screen(ing)?|video call|zoom|teams|google meet)\b/i;

// The cues. Each is tested on the cleaned subject + body, in the order resolve() lists them.
const CUE = {
  cancelled: [
    /\binterview\b[^.!?\n]{0,60}\b(has been |was |is )?cancell?ed\b/i,
    /\bcancell?ed\b[^.!?\n]{0,60}\binterview\b/i,
    /^cancell?ed( event)?(:| -)/im,
    /\bcancell?ed (your|the|our) (meeting|call|event|appointment)\b/i,
    /\bcancellation\b[^.!?\n]{0,40}\b(interview|meeting|call)\b/i,
  ],
  noShow: [
    /\bmissed (your|the|our) (scheduled |upcoming )?(interview|call|meeting|appointment)\b/i,
    /\bno[- ]show\b/i,
    /\b(we )?(didn't|did not) see you (at|on|join)\b/i,
    /\b(were|was) (not|unable to) (able to )?(join|attend|make it to)\b[^.!?\n]{0,40}\binterview\b/i,
  ],
  completed: [
    /\bthank(s| you) for (completing|submitting|finishing) (your|the|our)\b[^.!?\n]{0,40}\binterview\b/i,
    /\binterview\b[^.!?\n]{0,40}\b(is|was|has been) (now )?(complete|completed|submitted|received|recorded)\b/i,
    /\b(successfully )?(completed|submitted|finished) (your|the)\b[^.!?\n]{0,30}\binterview\b/i,
    /\binterview (responses|answers|recording)\b[^.!?\n]{0,40}\b(submitted|received)\b/i,
    /\byour (video |ai |one-way |async )?screening\b[^.!?\n]{0,40}\b(successfully )?submitted\b/i,
  ],
  // "Reschedule" alone is the button in every booking confirmation's footer, so it takes a
  // past tense, a stated need, or a conflict.
  rescheduled: [
    /\brescheduled\b/i,
    /\b(has|have|had|needs?|wants?|asked) to reschedule\b(?!\s*\?)/i,
    /\b(now )?has a conflict\b/i,
    /^updated invitation(:| with note)/im,
    /\b(new|updated|changed) (time|date)\b[^.!?\n]{0,40}\b(interview|call|meeting)\b/i,
  ],
  reminder: [
    /\breminder\b/i,
    /\b(is |are )?coming up\b/i,
    /\b(today|tomorrow)\b[^.!?\n]{0,60}\binterview\b/i,
    /\binterview\b[^.!?\n]{0,60}\b(today|tomorrow|in \d+ (hours?|minutes?|days?))\b/i,
    /\bdon'?t forget\b/i,
    /\b(link|invitation|invite) (will )?(expires?|expiring)\b/i,
    /\bawaiting (your )?(completion|response)\b/i,
    /\bhaven'?t (yet )?(started|completed|finished|taken|scheduled)\b[^.!?\n]{0,40}\binterview\b/i,
    /\bstill (interested|time to)\b/i,
    /\bstarts? in \d+\b/i,
  ],
  nextRound: [
    /\b(next|second|2nd|third|3rd|fourth|4th|final|another|additional|follow[- ]up|subsequent) (interview )?round\b/i,
    /\bround (2|3|4|5|two|three|four|five)\b/i,
    /\b(second|2nd|third|3rd|final|next|follow[- ]up|subsequent|additional) interview\b/i,
    /\b(move|moving|advance|advancing|progress|proceed)\w* you (forward )?(to|into) (the )?(next|final|second|third) (round|interview|stage of (the )?interview)/i,
  ],
  scheduled: [
    /\binterview\b[^.!?\n]{0,40}\b(has been |is |was )?(scheduled|confirmed|booked)\b/i,
    /\b(scheduled|confirmed|booked) (your|an|the|for)\b[^.!?\n]{0,40}\b(interview|call|meeting)\b/i,
    /^(accepted|invitation|new event|event confirmed)(:| -)/im,
    /\byour (event|meeting|call|appointment|booking) (has been |is |was )?(scheduled|booked|confirmed)\b/i,
    /\b(look(ing)? forward to (speaking|talking|meeting|chatting) with you) (on|at|this|next|tomorrow)\b/i,
  ],
  outline: [
    /\bwhat to expect\b/i,
    /\binterview process\b[^.!?\n]{0,20}\b(overview|outline|details|explained)\b/i,
    /\b(prepare|preparing|get ready) for your (upcoming )?interview\b/i,
  ],
  invite: [
    /\binvit(e|es|ed|ing|ation)\b[^.!?\n]{0,40}\binterview\b/i,
    /\binterview\b[^.!?\n]{0,20}\b(invitation|invite|request)\b/i,
    /\b(schedule|book|set up|arrange|choose|pick|select)\b[^.!?\n]{0,40}\binterview\b/i,
    /\binterview\b[^.!?\n]{0,40}\b(link|is ready|is available|awaits|waiting for you)\b/i,
    /\b(ai|video|async|asynchronous|one-way|recorded|virtual|phone|technical|paid|onsite|on-site|panel) interview\b/i,
    /\binterview with\b/i,
    /\b(meet|speak|talk|chat) with (our |an? )?ai (recruiter|interviewer)\b/i,
  ],
  // Invitations that never say "interview": only trusted inside mail the classifier already
  // filed as Interview, where the stage is not in doubt.
  meetingInvite: [
    /\b(would|'d) (like|love) to (schedule|set up|arrange|invite|speak|meet|chat|talk|connect)\b/i,
    /\b(share|send|provide) (me |us )?(your|some) availability\b/i,
    /\b(select|pick|choose|book) a (time|slot)\b/i,
    /\b(calendly|cal)\.com\b/i,
    /\bschedule (a|an|your) (time|call|meeting|chat|conversation)\b/i,
  ],
  // A rejection that comes after an interview, read from the wording alone. The Linker and the
  // timeline also call a rejection post-interview when its application already had one.
  rejectedAfter: [
    /\bthank(s| you) for (taking the time to |your time )?(interview|meet|speak|talk|chat)(ing)? with\b/i,
    /\bthank(s| you) for (interviewing|meeting with|speaking with|your time interviewing)\b/i,
    /\b(after|following) (your|the|our) (recent |final )?(interview|conversation|discussion|call|meeting)s?\b/i,
    /\b(invested|participat\w*) in (the|our) interview\b/i,
    /\b(concluded|completed|finished) (our|the|all) interviews?\b/i,
    /\binterview feedback\b/i,
    /\bfollowing up on your\b[^.!?\n]{0,40}\binterview\b/i,
    /\btime you (spent|took) (interviewing|with (us|our team|the team))\b/i,
    /\b(enjoyed|appreciated) (meeting|speaking|talking|getting to know) (with )?you\b/i,
  ],
  // An application receipt filed as Interview: says the application arrived and offers nothing.
  receiptOnly: [
    /\b(thank(s| you) for (applying|your application|your interest|submitting)|we('ve| have) received your application|application (has been |was )?(received|submitted)|confirmation of your application)\b/i,
    /\brecibimos tu postulaci/i,
  ],
} as const;

const any = (patterns: readonly RegExp[], text: string) => patterns.some((p) => p.test(text));

// A reminder cue and the word interview in the same subject, or in the same sentence of the body.
// In an acknowledgement only the subject is trusted: its body's "reminder" is about something else.
function remindsOfInterview(subject: string, text: string, category: string): boolean {
  if (any(CUE.reminder, subject) && INTERVIEW_WORD.test(subject)) return true;
  if (category !== "Reminder" && category !== "Assessment") return false;
  if (any(CUE.nextRound, text)) return false;
  return text.split(/[.!?\n]+/).some((sentence) => INTERVIEW_WORD.test(sentence) && any(CUE.reminder, sentence));
}

function withoutHistory(body: string): string {
  let cut = body.length;
  for (const p of QUOTED_HISTORY) {
    const m = p.exec(body);
    if (m && m.index < cut) cut = m.index;
  }
  return body.slice(0, cut);
}

// Subject and body with quoted history and boilerplate sentences removed.
export function interviewText(subject: string | null, body: string | null): string {
  let text = `${subject ?? ""}\n${withoutHistory((body ?? "").slice(0, BODY_CHARS))}`;
  for (const p of BOILERPLATE) text = text.replace(p, " ");
  return text;
}

// Categories that can carry an interview event, and how much evidence each needs.
//   Interview  — the stage is settled; the cues only say which event.
//   Screening, Reminder, Assessment, Applied, Staffing — need the word "interview" itself.
//   Rejection  — only a cancellation, or a rejection after an interview.
//   Offer, Verification — never: an offer is past interviewing, a code is not news.
export function detectInterviewEvent(input: DetectInput): InterviewEvent | null {
  const { category } = input;
  if (category === "Offer" || category === "Verification") return null;

  const text = interviewText(input.subject, input.body);
  const subject = input.subject ?? "";
  const saysInterview = INTERVIEW_WORD.test(text);

  if (input.fromMe) {
    // His own mail is evidence of a conversation, never of a new interview. It only matters
    // when it is about one.
    return saysInterview || category === "Interview" ? "followup" : null;
  }

  if (category === "Rejection") {
    if (any(CUE.cancelled, text)) return "cancelled";
    return any(CUE.rejectedAfter, text) ? "rejected" : null;
  }

  const isInterviewMail = category === "Interview";
  // Outside the Interview category, mail must name an interview to be about one. A "call" in a
  // Screening email is a recruiter screen, which has its own stage.
  if (!isInterviewMail && !saysInterview) return null;

  if (any(CUE.cancelled, text)) return "cancelled";
  if (any(CUE.noShow, text)) return "no_show";
  if (any(CUE.completed, text)) return "completed";
  if (any(CUE.rescheduled, text)) return "rescheduled";
  // A reminder is about something already offered. Tested before the invite cues because
  // reminders repeat the invitation's own wording ("Reminder: schedule your interview"). In an
  // acknowledgement the body's "reminder" is about something else, so there the subject decides.
  // Outside the Interview category it must also be a reminder about an interview, not about a
  // coding test that happens to share the mail with the word.
  if (isInterviewMail ? any(CUE.reminder, subject) || (any(CUE.reminder, text) && !any(CUE.nextRound, text)) : remindsOfInterview(subject, text, category)) return "reminder";
  if (any(CUE.nextRound, text)) return "next_round";
  if (any(CUE.scheduled, text)) return "scheduled";
  if (!isInterviewMail) {
    // The first line of DIRECT_INVITE reads the subject only.
    return any(DIRECT_INVITE.slice(0, 2), subject) || any(DIRECT_INVITE.slice(2), text) ? "invite" : null;
  }
  // Filed as Interview, but the subject is an application receipt and nothing in it invites him:
  // the classifier read a description of the process as the process.
  if (any(CUE.receiptOnly, subject) && !any(DIRECT_INVITE.slice(0, 2), subject) && !any(DIRECT_INVITE.slice(2), text)) return null;
  if (any(CUE.invite, text)) return "invite";
  if (any(CUE.outline, text)) return "outline";

  {
    if (any(CUE.meetingInvite, text) || MEETING_WORD.test(subject)) return "invite";
    // Filed as Interview but only acknowledges the application.
    if (any(CUE.receiptOnly, text)) return null;
    return "invite";
  }
}

// The value stored in interview_event.
//   llm: what the classifier extracted. undefined when it was not asked (mail stored before the
//        field existed, or a backfill that makes no LLM call); null when it answered "none".
//   detected: detectInterviewEvent on the same email.
// The model reads the whole body and is the one that copes with new wording, so a valid answer
// from it wins. An explicit "none" stands, except for mail filed as Interview, where the stage
// itself says an interview is involved and the rules decide which event. With no answer at
// all, the rules decide.
export function resolveInterviewEvent(category: string, llm: InterviewEvent | null | undefined, detected: InterviewEvent | null): InterviewEvent | null {
  if (category === "Offer" || category === "Verification") return null;
  if (isInterviewEvent(llm)) {
    // A rejection can only be a post-interview rejection or a cancellation. A model that calls
    // a rejection an invite has misread it, and the category wins.
    if (category === "Rejection" && llm !== "rejected" && llm !== "cancelled") return detected;
    return llm;
  }
  if (llm === null && category !== "Interview") return null;
  return detected;
}
