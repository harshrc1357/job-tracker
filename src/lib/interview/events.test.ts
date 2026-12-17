// Each case is a shape found in the owner's real interview mail (interview-link-patterns.md),
// rewritten with fictional employers. The point of most of them is what does NOT count.
import { describe, expect, test } from "vitest";
import { NO_INTERVIEW, detectInterviewEvent, eventOfRow, resolveInterviewEvent } from "./events";

const detect = (category: string, subject: string, body = "", fromMe = false) => detectInterviewEvent({ category, subject, body, fromMe });

describe("detectInterviewEvent: mail filed as Interview", () => {
  test.each([
    ["Schedule your Alderwood interview for Data Scientist I", "Please use the link below to pick a time.", "invite"],
    ["Interview Invitation from Brightfen", "We would like to invite you to an interview.", "invite"],
    ["Call with Foxmoor!", "Would love to set up a time to chat. Pick a slot here: cal.com/foxmoor", "invite"],
    ["Harsh, your Alderwood interview has been scheduled!", "We are pleased to confirm your interview. A conference link is provided below. Need to reschedule?", "scheduled"],
    ["Accepted: AI Intern Interview @ Mon Aug 24, 2026 12pm", "", "scheduled"],
    ["Your Alderwood interview for Data Scientist I has been rescheduled", "", "rescheduled"],
    ["Re: Next steps", "You are scheduled to interview with Dana on Monday, however Dana now has a conflict.", "rescheduled"],
    ["Reminder: Your Alderwood interview is coming up", "", "reminder"],
    ["Action required: Final reminder for your interview at Brightfen", "", "reminder"],
    ["AI interview is complete", "Thank you for completing your interview with our AI recruiter.", "completed"],
    ["Re: Brightfen: Next Interview Round", "We'd like you to meet the team for the next round.", "next_round"],
    ["Brightfen canceled your interview", "", "cancelled"],
  ])("%s → %s", (subject, body, expected) => {
    expect(detect("Interview", subject, body)).toBe(expected);
  });

  test("an application receipt the classifier filed as Interview is not an interview", () => {
    expect(detect("Interview", "Thank you for applying to Brightfen", "Our process includes an interview with the hiring team. We offer an audio-only interview recording option.")).toBeNull();
  });

  test("but a receipt that does invite him counts", () => {
    expect(detect("Interview", "Your application to Foxmoor was accepted!", "Schedule an interview to move forward in the process.")).toBe("invite");
  });

  test("his own reply in an interview thread is a follow-up, never a new interview", () => {
    expect(detect("Interview", "Re: Alderwood - Interview Request", "Tuesday at 2pm works for me.", true)).toBe("followup");
    expect(detect("Applied", "Re: your application", "Thanks!", true)).toBeNull();
  });
});

describe("detectInterviewEvent: interviews filed elsewhere", () => {
  test.each([
    ["Assessment", "AI-Led Interview Invitation from Kestrel", "", "invite"],
    ["Assessment", "Harsh - Foxmoor invites you to a video interview - Next steps", "", "invite"],
    ["Assessment", "Reminder: Complete your interview for Kestrel", "", "reminder"],
    ["Applied", "Harsh, thank you for submitting your video interview", "", "completed"],
    ["Reminder", "Reminder: Start your video interview with Ember Labs", "", "reminder"],
    ["Rejection", "Following up on your Brightfen interview", "Thank you for interviewing with us. We will not be moving forward.", "rejected"],
    ["Rejection", "Kestrel canceled your interview", "", "cancelled"],
  ])("%s: %s → %s", (category, subject, body, expected) => {
    expect(detect(category, subject, body)).toBe(expected);
  });
});

describe("detectInterviewEvent: mentions that are not interviews", () => {
  test.each([
    ["Thank you for applying to Brightfen", "Our team will review your application and contact you to arrange an interview if the role is a good match."],
    ["Thank you for your application", "If we select you for an interview, a recruiter will reach out and schedule a call."],
    ["Thank you for applying!", "We use a virtual scheduling assistant. The next step may include a one-way video interview through HireVue."],
    ["Your application at Foxmoor", "Interview Process\n- Initial interview with a recruiter\n- Technical interview\n- Final interview with the director"],
    ["Application to Foxmoor successfully submitted", "You applied today\n\n Schedule your first interview \n\nView my application"],
    ["Thank you for applying", "If you are invited to interview, please note that we prohibit candidates from using AI tools."],
    ["Your application", "Dear Hiring Manager, I would welcome the opportunity to interview for this role."],
  ])("Applied: %s", (subject, body) => {
    expect(detect("Applied", subject, body)).toBeNull();
  });

  test("a rejection at the application stage is not a rejection after an interview", () => {
    expect(detect("Rejection", "Your application to Brightfen", "You have not been selected for an interview. We are interviewing other candidates.")).toBeNull();
  });

  test("a coding-test reminder that mentions interviews in a disclaimer", () => {
    expect(detect("Assessment", "Reminder: SWE Intern Coding Test invite", "This platform does not schedule or evaluate any hiring tests or conduct interviews for any company.")).toBeNull();
  });

  test("offers and codes never carry an interview event", () => {
    expect(detect("Offer", "Offer letter after your final interview", "")).toBeNull();
    expect(detect("Verification", "Your interview portal code", "")).toBeNull();
  });
});

describe("resolveInterviewEvent", () => {
  test("the model's answer wins over the rules", () => {
    expect(resolveInterviewEvent("Assessment", "invite", null)).toBe("invite");
  });
  test("an explicit 'none' from the model stands, except for mail filed as Interview", () => {
    expect(resolveInterviewEvent("Applied", null, "invite")).toBeNull();
    expect(resolveInterviewEvent("Interview", null, "reminder")).toBe("reminder");
  });
  test("no answer at all leaves it to the rules", () => {
    expect(resolveInterviewEvent("Applied", undefined, "completed")).toBe("completed");
  });
  test("a rejection the model calls an invite is read by the rules instead", () => {
    expect(resolveInterviewEvent("Rejection", "invite", "rejected")).toBe("rejected");
  });
});

describe("eventOfRow", () => {
  test("a labelled row says it outright; 'none' means checked and not an interview", () => {
    expect(eventOfRow({ category: "Interview", interviewEvent: "reminder", subject: "anything" })).toBe("reminder");
    expect(eventOfRow({ category: "Interview", interviewEvent: NO_INTERVIEW, subject: "Schedule your interview" })).toBeNull();
  });
  test("an unlabelled row is read by the rules on the spot", () => {
    expect(eventOfRow({ category: "Interview", interviewEvent: null, subject: "Reminder: your interview is tomorrow" })).toBe("reminder");
  });
});
