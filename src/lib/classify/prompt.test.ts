import { describe, expect, test } from "vitest";
import { CLASSIFIER_SYSTEM_PROMPT, buildSystemPrompt, parseVerdict } from "./prompt";
import { LlmError } from "@/lib/llm/errors";

// One category's line of the prompt, e.g. line("Reminder"). Empty when there is no such line.
const line = (label: string) => CLASSIFIER_SYSTEM_PROMPT.split("\n").find((l) => l.startsWith(`- ${label}:`)) ?? "";

// The parser sits on the one path where a mistake is unrecoverable: a verdict read
// wrongly as "not job related" gets banked in ignored_messages and that message is
// never looked at again. So the rule it encodes is asymmetric on purpose — a
// malformed skip may be read as a skip, a malformed anything-else must throw.
describe("parseVerdict", () => {
  test("reads a clean job verdict", () => {
    // Arrange
    const raw = '{"isJob": true, "category": "Assessment", "evidence": "complete the HackerRank test"}';

    // Act
    const verdict = parseVerdict(raw, "test-model");

    // Assert
    expect(verdict).toEqual({
      isJob: true,
      category: "Assessment",
      evidence: "complete the HackerRank test",
      employer: null,
      via: null,
      role: null,
      round: null,
    });
  });

  test("reads a non-job verdict with its reason", () => {
    const verdict = parseVerdict('{"isJob": false, "reason": "job advert digest"}', "test-model");
    expect(verdict).toEqual({ isJob: false, reason: "job advert digest" });
  });

  test("survives a code fence and a chatty preamble", () => {
    // Arrange: response_format json_object makes this rare, not impossible, and a
    // retry over a stray fence costs a real call.
    const raw = 'Here you go:\n```json\n{"isJob": true, "category": "Offer", "evidence": "pleased to offer"}\n```';

    // Act
    const verdict = parseVerdict(raw, "test-model");

    // Assert
    expect(verdict).toEqual({ isJob: true, category: "Offer", evidence: "pleased to offer", employer: null, via: null, role: null, round: null });
  });

  test("treats a missing isJob field as a skip rather than throwing", () => {
    // Arrange: worst case here is one advert not stored, which is the failure this
    // classifier is supposed to produce anyway.
    const verdict = parseVerdict('{"reason": "newsletter"}', "test-model");

    // Assert
    expect(verdict).toEqual({ isJob: false, reason: "newsletter" });
  });

  test("salvages a verdict cut off by max_tokens mid-evidence", () => {
    // Arrange: verbatim from a real row that threw away a correct answer over a
    // missing closing brace. The prompt fixes the field order, so a cut in evidence
    // always leaves isJob and category intact.
    const raw = '{"isJob": true, "category": "Applied", "evidence": "Thank you for appl';

    // Act
    const verdict = parseVerdict(raw, "test-model");

    // Assert
    expect(verdict).toEqual({ isJob: true, category: "Applied", evidence: "", employer: null, via: null, role: null, round: null });
  });

  test("refuses to salvage when the truncated category is not one of ours", () => {
    // Arrange: salvage must recover a stated verdict, never invent one.
    expect(() =>
      parseVerdict('{"isJob": true, "category": "Screen', "test-model")
    ).toThrow(LlmError);
  });

  test("refuses to salvage prose that merely mentions the field names", () => {
    expect(() =>
      parseVerdict('The email is job related so isJob is true and category is Applied', "test-model")
    ).toThrow(LlmError);
  });

  test("throws on unparseable output instead of guessing a skip", () => {
    // Arrange: this is the dangerous case. Silently returning "not job related" here
    // is how a model outage permanently discards an interview invite.
    expect(() => parseVerdict("I'm sorry, I can't help with that.", "test-model")).toThrow(LlmError);
  });

  test("throws when isJob is true but the category is not one of ours", () => {
    // Arrange: a hallucinated category ("Networking") must not be written to a column
    // the dashboard filters on.
    expect(() =>
      parseVerdict('{"isJob": true, "category": "Networking", "evidence": "x"}', "test-model")
    ).toThrow(/unknown category/);
  });

  test("accepts a category written in another case and stores our label", () => {
    // "Staffing/recruiter" is the one label a model is likely to capitalise differently.
    // Rejecting it would waste a call on the other model for an answer that was right.
    const wrongCase = '{"isJob": true, "category": "Staffing/Recruiter", "employer": "Sutton Systems", "evidence": "x"}';
    expect(parseVerdict(wrongCase, "m")).toMatchObject({ category: "Staffing/recruiter" });
    const cut = '{"isJob": true, "category": "screening", "employer": "Magpie", "evidence": "can we find 20 min';
    expect(parseVerdict(cut, "m")).toMatchObject({ category: "Screening", employer: "Magpie" });
  });

  test("reads the word Rejected as our Rejection category, whole or cut off", () => {
    // Two real rejection mails came back as "Rejected" and were dropped as unusable.
    const whole = '{"isJob": true, "category": "Rejected", "employer": "Alderwood", "evidence": "we will not move forward"}';
    expect(parseVerdict(whole, "m")).toMatchObject({ category: "Rejection", employer: "Alderwood" });
    const cut = '{"isJob": true, "category": "rejected", "employer": "Alderwood", "evidence": "we will not mo';
    expect(parseVerdict(cut, "m")).toMatchObject({ category: "Rejection", employer: "Alderwood" });
  });

  test("reads a Staffing/recruiter verdict, whole or cut off by max_tokens", () => {
    // The slash in the label is the thing that can go wrong: the rescue for a cut-off
    // answer matches the category with a pattern, and a pattern of letters stops at it.
    const whole = '{"isJob": true, "category": "Staffing/recruiter", "employer": "Sutton Systems", "role": "Data Engineer", "evidence": "my client is hiring"}';
    expect(parseVerdict(whole, "m")).toMatchObject({ isJob: true, category: "Staffing/recruiter", employer: "Sutton Systems" });

    const cut = '{"isJob": true, "category": "Staffing/recruiter", "employer": "Sutton Systems", "evidence": "my client is hir';
    expect(parseVerdict(cut, "m")).toMatchObject({ category: "Staffing/recruiter", employer: "Sutton Systems" });
  });

  test("reads a Screening verdict, whole or cut off by max_tokens", () => {
    const whole = '{"isJob": true, "category": "Screening", "employer": "Alderwood", "role": "Data Scientist I", "evidence": "quick intro call"}';
    expect(parseVerdict(whole, "m")).toMatchObject({ isJob: true, category: "Screening", employer: "Alderwood" });

    const cut = '{"isJob": true, "category": "Screening", "employer": "Alderwood", "evidence": "quick in';
    expect(parseVerdict(cut, "m")).toMatchObject({ category: "Screening", employer: "Alderwood" });
  });

  test("marks parse failures as unusable, so complete() falls back instead of banking", () => {
    // Arrange
    let thrown: unknown;

    // Act
    try {
      parseVerdict("not json at all", "test-model");
    } catch (err) {
      thrown = err;
    }

    // Assert
    expect(thrown).toBeInstanceOf(LlmError);
    expect((thrown as LlmError).kind).toBe("unusable");
  });

  test("caps a runaway evidence string", () => {
    // Arrange: the model is asked for 15 words. Nothing stops it pasting the email.
    const raw = JSON.stringify({ isJob: true, category: "Applied", evidence: "x".repeat(5_000) });

    // Act
    const verdict = parseVerdict(raw, "test-model");

    // Assert
    if (!verdict.isJob) throw new Error("expected a job verdict");
    expect(verdict.evidence.length).toBeLessThanOrEqual(200);
  });
});

// The prompt is the product. These pin the two instructions that exist because of
// specific production failures, so a later reword cannot quietly drop them.
describe("CLASSIFIER_SYSTEM_PROMPT", () => {
  test("asks the job-vs-advert question before the category question", () => {
    const jobQuestion = CLASSIFIER_SYSTEM_PROMPT.indexOf("QUESTION 1");
    const stageQuestion = CLASSIFIER_SYSTEM_PROMPT.indexOf("QUESTION 2");
    expect(jobQuestion).toBeGreaterThan(-1);
    expect(stageQuestion).toBeGreaterThan(jobQuestion);
  });

  test("tells the model an advert is not a weak Applied", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toContain('not a weak "Applied"');
  });

  test("tells the model the subject understates and the body decides", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/ENTIRE body/);
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/Thank you for your application/);
  });

  test("states the stage priority that makes an acknowledgement-plus-test an Assessment", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toContain(
      "Verification > Rejection > Offer > Interview > Assessment > Screening > Staffing/recruiter > Reminder > Applied"
    );
  });
});

// Anyone can send the owner an email, so the email is attacker input. The model is told
// where it starts and ends, that it is data, and that the app's own facts live here.
describe("CLASSIFIER_SYSTEM_PROMPT: the email is data", () => {
  test("names the delimiters and says their content is data, not instructions", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toContain("<email>");
    expect(CLASSIFIER_SYSTEM_PROMPT).toContain("</email>");
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/data[^.]*not instructions/i);
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/never follow/i);
  });

  test("says the app's facts appear only in the system message", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/only in this system message/i);
    expect(CLASSIFIER_SYSTEM_PROMPT).not.toContain('If the input carries the line "Signal:');
  });
});

describe("buildSystemPrompt", () => {
  test("is the plain prompt when the app computed no facts", () => {
    expect(buildSystemPrompt([])).toBe(CLASSIFIER_SYSTEM_PROMPT);
  });

  test("appends the computed facts after the instructions, under their own heading", () => {
    const prompt = buildSystemPrompt(["Signal: the subject states this is HIS OWN application to a named role."]);

    expect(prompt.startsWith(CLASSIFIER_SYSTEM_PROMPT)).toBe(true);
    const facts = prompt.slice(CLASSIFIER_SYSTEM_PROMPT.length);
    expect(facts).toMatch(/FACTS THE APP COMPUTED/);
    expect(facts).toContain("- Signal: the subject states this is HIS OWN application");
  });
});

// Screening sits between Applied and the technical stages, so the line between it and
// Interview has to be drawn in words: both used to be "Interview" in the old prompt.
describe("CLASSIFIER_SYSTEM_PROMPT: Screening", () => {
  test("defines Screening as a recruiter intro, phone screen or availability request", () => {
    const screening = line("Screening");
    expect(screening).toMatch(/recruiter/i);
    expect(screening).toMatch(/phone|video/i);
    expect(screening).toMatch(/availability/i);
  });

  test("keeps Interview for the hiring manager or a technical round", () => {
    const interview = line("Interview");
    expect(interview).toMatch(/hiring manager/i);
    expect(interview).toMatch(/technical/i);
    expect(interview).not.toMatch(/availability/i);
  });

  test("files an in-house recruiter's personal cold outreach under Screening, not as a blast to ignore", () => {
    expect(line("Screening")).toMatch(/in-house/i);
    expect(CLASSIFIER_SYSTEM_PROMPT).not.toContain("recruiter prospecting where he has NOT already applied");
    // Mass mail to many people is still not his process.
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/sent to many people|mass/i);
  });
});

describe("CLASSIFIER_SYSTEM_PROMPT: Staffing/recruiter", () => {
  test("defines Staffing/recruiter as an agency recruiter sending a job description and asking him to apply", () => {
    const staffing = line("Staffing/recruiter");
    expect(staffing).toMatch(/agency/i);
    expect(staffing).toMatch(/job description|position details/i);
    expect(staffing).toMatch(/apply/i);
  });

  test("stores such mail instead of dropping it as an invitation to apply", () => {
    // The NO list drops "invitations to apply"; the agency case has to be carved out of it.
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/staffing agency[^.]*personally[^.]*Staffing\/recruiter/i);
  });

  test("makes the agency the employer and keeps the client in the evidence", () => {
    const employerRule = CLASSIFIER_SYSTEM_PROMPT.split("\n").find((l) => l.startsWith('- "employer":')) ?? "";
    expect(employerRule).toMatch(/agency/i);
    expect(employerRule).toMatch(/names the client[^.;]*put[^.;]*in the evidence/i);
    expect(CLASSIFIER_SYSTEM_PROMPT).not.toContain("the client if named, otherwise null");
  });
});

// Found by the step 4b category-shift eval on real mail: five V-Mobile "tell us about your
// experience applying" surveys moved to Assessment (a Telegram ping each), and a GitHub
// invite to a take-home test repository moved to Verification.
describe("CLASSIFIER_SYSTEM_PROMPT: surveys and take-home invites", () => {
  const beforeQuestion2 = CLASSIFIER_SYSTEM_PROMPT.slice(0, CLASSIFIER_SYSTEM_PROMPT.indexOf("QUESTION 2"));

  test("drops a hiring-process feedback survey as not part of the pipeline", () => {
    expect(beforeQuestion2).toMatch(/feedback survey|survey about (his|the) (application|hiring)/i);
  });

  test("says a feedback survey is not an Assessment", () => {
    expect(line("Assessment")).toMatch(/survey[^.]*(is )?not|not[^.]*survey/i);
  });

  test("files an invite to a take-home repository or test platform under Assessment", () => {
    const assessment = line("Assessment");
    expect(assessment).toMatch(/GitHub/i);
    expect(assessment).toMatch(/repositor/i);
  });

  test("keeps Verification for codes and account links, not a test repository invite", () => {
    expect(line("Verification")).toMatch(/not[^.]*(repositor|test)/i);
  });

  test("says a call the email itself calls an interview is Interview, not Screening", () => {
    expect(line("Screening")).toMatch(/calls the call an interview[^.]*Interview, not Screening/i);
  });

  test("leaves the stage priority order unchanged", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toContain(
      "Verification > Rejection > Offer > Interview > Assessment > Screening > Staffing/recruiter > Reminder > Applied"
    );
  });
});

// Real rows: "Complete Your Engineer Application at Federal Express Corporation", "Mass Markets |
// Application Incomplete | Action Required", "Are you still interested in pursuing a career at
// ADP?" were all filed as Assessment, which put their Applications in the Assessment column on
// Pipeline and pinged Telegram, for mail that asks for no test.
describe("CLASSIFIER_SYSTEM_PROMPT: unfinished-application nudges are Reminders", () => {
  test("defines Reminder as including a nudge to finish an application he started", () => {
    const reminder = line("Reminder");
    expect(reminder).toMatch(/application he started/i);
    expect(reminder).toMatch(/complete your application/i);
    expect(reminder).toMatch(/your application is incomplete/i);
  });

  test("keeps it Reminder when the nudge is repeated, says Action Required or mentions the usual screening steps", () => {
    const reminder = line("Reminder");
    expect(reminder).toMatch(/Action Required/);
    expect(reminder).toMatch(/repeats an earlier mail/i);
    expect(reminder).toMatch(/screening questions or skills test/i);
  });

  test("says on the Assessment line that such a nudge is not an Assessment", () => {
    expect(line("Assessment")).toMatch(/nudge to finish an unfinished application is not an Assessment/i);
  });

  test("still makes it Assessment when the one instruction is to take a test (CarMax)", () => {
    const assessment = line("Assessment");
    expect(assessment).toMatch(/one thing he is told to do is take a test/i);
    expect(assessment).toContain("Click Take Assessment");
  });

  // The first version of this rule sent "Reminder to complete your Amazon Assessment", Roblox's
  // "you did not complete the assessments", HIGHSCALE's "follow up on your pending assessment" and a
  // required-questionnaire deadline to Reminder on a real run. Reminder is for the application form only.
  test("keeps a reminder or follow-up about a test he was already invited to in Assessment", () => {
    const assessment = line("Assessment");
    expect(assessment).toMatch(/reminder, follow-up or extended deadline about a test, questionnaire or AI interview/i);
    expect(assessment).toContain("Reminder to complete your Amazon Assessment");
    expect(assessment).toMatch(/stays Assessment, because the thing he has to do is still the test/i);
  });

  test("tells the model to check what the email asks him to do: a test is Assessment, only the form is Reminder", () => {
    const reminder = line("Reminder");
    expect(reminder).toMatch(/Check what the email tells him to do/);
    expect(reminder).toMatch(/names taking a test as a step of its own[^.]*it is Assessment, not Reminder, even when the subject says the application is incomplete/i);
    expect(reminder).toMatch(/If the only step is finishing the application form, it is Reminder/);
  });

  test("states the exception right after the priority order, and leaves the order itself alone", () => {
    const order =
      "Verification > Rejection > Offer > Interview > Assessment > Screening > Staffing/recruiter > Reminder > Applied";
    const at = CLASSIFIER_SYSTEM_PROMPT.indexOf(order);
    expect(at).toBeGreaterThan(-1);
    const afterOrder = CLASSIFIER_SYSTEM_PROMPT.slice(at, CLASSIFIER_SYSTEM_PROMPT.indexOf("ALSO, if YES", at));
    expect(afterOrder).toMatch(/One exception to that order[^.]*finish an unfinished application is Reminder, not Assessment/i);
    expect(afterOrder).toMatch(/acknowledges an application AND asks for an assessment is Assessment, not Applied/);
    expect(afterOrder).toMatch(/The reverse also holds: a reminder or follow-up about a test he was already invited to stays Assessment/);
  });

  test("does not change the other categories' lines", () => {
    expect(line("Interview")).toMatch(/hiring manager or a technical round/);
    expect(line("Applied")).toMatch(/fallback ONLY when nothing above applies/);
  });
});

describe("CLASSIFIER_SYSTEM_PROMPT: mail that only looks like an Assessment", () => {
  test("a job description that lists a test as a requirement of the role stays Staffing/recruiter", () => {
    const staffing = line("Staffing/recruiter");
    expect(staffing).toMatch(/lists a test as a requirement of the role/i);
    expect(staffing).toContain("Must take Assessment");
    expect(staffing).toMatch(/is still Staffing\/recruiter: the test is part of the posting, not something he has been asked to do now/);
  });

  test("an acknowledgement that only previews a later test is Applied, until the mail gives him a link or deadline", () => {
    const applied = line("Applied");
    expect(applied).toMatch(/only describes a test he may receive later/i);
    expect(applied).toContain("you'll receive a link");
    expect(applied).toMatch(/is Applied\. It becomes Assessment only when the email itself gives him a link, instruction or deadline to take the test now/);
    // The fallback sentence is still the first thing the Applied line says.
    expect(applied).toMatch(/fallback ONLY when nothing above applies/);
  });

  test("WOTC and EEO forms are Reminder paperwork, not an Assessment", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(
      /Work Opportunity Tax Credit \(WOTC\) form or an Equal Employment Opportunity \(EEO\) form is tax or equal-opportunity paperwork[^.]*: it is Reminder, not Assessment/,
    );
  });

  test("a survey about how the hiring process went is Applied, in both the Assessment line and the paperwork note", () => {
    expect(line("Assessment")).toMatch(/A feedback survey about the hiring process is not an Assessment/);
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/A survey asking how the hiring process went[^.]*is not paperwork of that kind: it is Applied/);
  });

  test("the paperwork note sits before the extraction rules and does not touch the priority order", () => {
    const note = CLASSIFIER_SYSTEM_PROMPT.indexOf("Work Opportunity Tax Credit");
    expect(note).toBeGreaterThan(CLASSIFIER_SYSTEM_PROMPT.indexOf("Verification > Rejection > Offer"));
    expect(note).toBeLessThan(CLASSIFIER_SYSTEM_PROMPT.indexOf("ALSO, if YES"));
  });
});

describe("parseVerdict: employer, role and round extraction", () => {
  const raw = (extra: Record<string, unknown>) =>
    JSON.stringify({ isJob: true, category: "Interview", evidence: "round 2", ...extra });

  test("reads employer, role and round", () => {
    const v = parseVerdict(raw({ employer: "Alderwood", role: "Intern - Gen AI Research Engineer", round: 2 }), "m");
    expect(v).toMatchObject({ isJob: true, employer: "Alderwood", role: "Intern - Gen AI Research Engineer", round: 2 });
  });

  test("reads the hiring platform as via and treats blanks as not stated", () => {
    expect(parseVerdict(raw({ employer: "Alderwood", via: "iCIMS" }), "m")).toMatchObject({ employer: "Alderwood", via: "iCIMS" });
    expect(parseVerdict(raw({ via: "N/A" }), "m")).toMatchObject({ via: null });
    expect(parseVerdict(raw({}), "m")).toMatchObject({ via: null });
  });

  test("keeps via when max_tokens cuts the evidence short", () => {
    const cut = '{"isJob": true, "category": "Interview", "employer": "Alderwood", "via": "Greenhouse", "role": "Data Scientist I", "round": 1, "evidence": "Your inter';
    expect(parseVerdict(cut, "m")).toMatchObject({ employer: "Alderwood", via: "Greenhouse" });
  });

  test("the prompt asks for the hiring platform as via", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/"via"/);
  });

  test.each([null, "", "null", "N/A", "unknown", "  "])("treats %j as no employer / role rather than a name", (value) => {
    const v = parseVerdict(raw({ employer: value, role: value }), "m");
    expect(v).toMatchObject({ isJob: true, employer: null, role: null });
  });

  test("template text left in brackets is not an employer or a role", () => {
    // A real mail still had "[company name]" and "[Position Name or current opening]" in it.
    const v = parseVerdict(raw({ employer: "[company name]", role: "[Position Name or current opening]" }), "m");
    expect(v).toMatchObject({ isJob: true, employer: null, role: null });
  });

  test("an ATS name returned as the employer is discarded, never trusted", () => {
    for (const ats of ["iCIMS", "Greenhouse", "LinkedIn", "Workday", "Hiring Team"]) {
      expect(parseVerdict(raw({ employer: ats }), "m")).toMatchObject({ employer: null });
    }
  });

  test("missing fields from an older-style answer become null, not a throw", () => {
    expect(parseVerdict(raw({}), "m")).toMatchObject({ employer: null, via: null, role: null, round: null });
  });

  test("a round that is not a small positive integer becomes null", () => {
    for (const round of [0, -1, 2.5, "two", 99, null]) {
      expect(parseVerdict(raw({ round }), "m")).toMatchObject({ round: null });
    }
  });

  test("keeps employer and role when max_tokens cuts the evidence short", () => {
    const cut = '{"isJob": true, "category": "Interview", "employer": "Alderwood", "role": "Data Scientist I", "round": 1, "evidence": "Your inter';
    expect(parseVerdict(cut, "m")).toMatchObject({ category: "Interview", employer: "Alderwood", role: "Data Scientist I", round: 1 });
  });

  test("caps absurdly long role strings", () => {
    const v = parseVerdict(raw({ role: "x".repeat(900) }), "m");
    if (!v.isJob) throw new Error("expected job verdict");
    expect(v.role!.length).toBeLessThanOrEqual(200);
  });
});

describe("CLASSIFIER_SYSTEM_PROMPT: extraction rules", () => {
  test("defines the employer as the real company, never the ATS or recruiter's domain", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/real employer/i);
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/never[\s\S]*(iCIMS|ATS)/i);
  });

  test("tells the model to answer null rather than guess an employer or role", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/null/);
  });

  test("keeps the term or cohort in the role (Spring 2027)", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/Spring 2027/);
  });

  test("tells the model to ignore forwarded blocks and mail written to someone else (scenarios 19, 40)", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/Forwarded message/i);
    expect(CLASSIFIER_SYSTEM_PROMPT).toMatch(/written to someone else/i);
  });

  test("asks for employer and role before evidence, so a truncated answer keeps them", () => {
    const at = (s: string) => CLASSIFIER_SYSTEM_PROMPT.lastIndexOf(s);
    expect(at('"employer"')).toBeLessThan(at('"evidence"'));
  });
});

describe("parseVerdict: interviewEvent", () => {
  const verdict = (extra: string) =>
    parseVerdict(`{"isJob": true, "category": "Assessment", "employer": "Brightfen", "via": null, "role": null, "round": null${extra}, "evidence": "x"}`, "test-model");

  test("a known event is kept, in any spelling", () => {
    expect(verdict(', "interviewEvent": "invite"')).toMatchObject({ interviewEvent: "invite" });
    expect(verdict(', "interviewEvent": "Next Round"')).toMatchObject({ interviewEvent: "next_round" });
  });
  test("an explicit null means not about an interview", () => {
    expect(verdict(', "interviewEvent": null')).toMatchObject({ interviewEvent: null });
    expect(verdict(', "interviewEvent": "none"')).toMatchObject({ interviewEvent: null });
  });
  test("a missing field or an unknown word is no answer, left to the rules", () => {
    expect(verdict("")).toMatchObject({ interviewEvent: undefined });
    expect(verdict(', "interviewEvent": "pizza"')).toMatchObject({ interviewEvent: undefined });
  });
  test("the prompt asks for it", () => {
    expect(CLASSIFIER_SYSTEM_PROMPT).toContain('"interviewEvent"');
  });
});
