import { describe, expect, it } from "vitest";
import { assessmentSignal, baseSubjectOf, isTestVendorName, notAssessmentOf, vendorOfSender } from "./signal";

const sig = (subject: string, body = "", fromEmail = "Talent <talent@brightfen.com>", category = "Assessment") =>
  assessmentSignal({ category, subject, body, fromEmail });

describe("assessment events (section A)", () => {
  it.each([
    ["Complete your assessment for Data Engineer", "invite"],
    ["Brightfen invited you to take the Backend Coding Challenge", "invite"],
    ["What to Expect: your Brightfen assessment", "prep"],
    ["Your Event ID for CCAT & EPP", "access"],
    ["Reminder: Complete your assessment for Data Engineer", "reminder"],
    ["Following up on your pending assessment", "reminder"],
    ["Your assessment link expires in 24 hours", "expiring"],
    ["Your Assessments Have Expired", "expired"],
    ["Your Screening for Data Engineer has been successfully submitted", "submitted"],
    ["Thanks for taking the Backend Coding Challenge", "submitted"],
    ["Assessment completed: Backend Coding Challenge", "submitted"],
    ["Reminder: Thank you for completing your Brightfen Assessment", "submitted"],
    ["Candidate Feedback Report", "result"],
    ["Assessment Submission Confirmation", "submitted"],
    ["You've Completed the Behavioral Assessment", "submitted"],
    ["Reminder: Brightfen is waiting for your Fellows Assessment results", "reminder"],
    ["Follow-up questions about your Data Engineer application", "invite"],
    ["Brightfen invites you to a video interview", "next_stage"],
    ["AI-Led Interview Invitation from Brightfen", "next_stage"],
    ["Assessment Correction", "correction"],
    ["Brightfen canceled your assessment", "cancelled"],
  ])("%s -> %s", (subject, event) => {
    expect(sig(subject)?.event).toBe(event);
  });

  it("reads the step from the body when the subject says nothing", () => {
    expect(sig("Your next step with Brightfen", "Thank you for completing the assessment. We will be in touch.")?.event).toBe("submitted");
    expect(sig("Update", "Please complete the assessment using the link below.")?.event).toBe("invite");
  });

  it("ignores links and wording inside a quoted reply (A15)", () => {
    const body = "Thanks, I'll take it tonight.\n\nOn Mon, Oct 5, 2026 at 9:00 AM Brightfen <t@brightfen.com> wrote:\n> https://www.hackerrank.com/test/abc12345xyz/login";
    expect(sig("Re: Complete your assessment for Data Engineer", body)?.tokens).toEqual([]);
  });
});

describe("what ties it to a role (section B)", () => {
  it("takes the role from the subject or the body (B3)", () => {
    expect(sig("Complete your assessment for Senior Data Engineer")?.roleHint).toBe("Senior Data Engineer");
    expect(sig("Your next step", "We are excited about you joining us as a Machine Learning Engineer. Please complete the test.")?.roleHint).toBe(
      "Machine Learning Engineer",
    );
  });

  it("never takes a test's own name as the role", () => {
    expect(sig("Complete your assessment for Technical Assessment")?.roleHint).toBeNull();
  });

  it("reads requisition ids (B2)", () => {
    expect(sig("Your Brightfen Job Application for: R0123456")?.reqIds).toContain("R0123456");
    expect(sig("Assessment for Analyst (JR-4421)")?.reqIds).toContain("JR4421");
  });

  it("reads the test's link and event id as tokens (B4)", () => {
    const s = sig("Complete your assessment", "Start here: https://www.hackerrank.com/tests/9f8e7d6c5b/login?b=x\nEvent ID: LPA-8F2K9");
    expect(s?.tokens).toEqual(expect.arrayContaining(["www.hackerrank.com/9f8e7d6c5b", "event:LPA-8F2K9"]));
    expect(s?.vendor).toBe("HackerRank");
  });

  it("does not take shared links as tokens", () => {
    expect(sig("Complete your assessment", "Help: https://support.hackerrank.com/articles/login")?.tokens).toEqual([]);
  });

  it("strips reply and reminder prefixes for subject matching (A7)", () => {
    expect(baseSubjectOf("Re: Reminder: Fwd: Complete your assessment for Data Engineer")).toBe("complete your assessment for data engineer");
  });
});

describe("vendors", () => {
  it("knows a test platform by its sender, including subdomains", () => {
    expect(vendorOfSender("HackerRank <support@hackerrankforwork.com>")).toBe("HackerRank");
    expect(vendorOfSender("noreply@mail.criteriacorp.com")).toBe("Criteria");
    expect(vendorOfSender("talent@brightfen.com")).toBeNull();
  });

  it("never treats a pure test platform as an employer, but a marketplace can be one", () => {
    expect(isTestVendorName("Predictive Index")).toBe(true);
    expect(isTestVendorName("HackerRank")).toBe(true);
    expect(isTestVendorName("micro1")).toBe(false);
  });
});

describe("assessment chain outside the Assessment category (D7)", () => {
  it("reads a vendor's expiry mail filed as Reminder", () => {
    expect(sig("Your assessment expires in 2 days", "", "Brightfen <no-reply@brightfen.com>", "Reminder")?.event).toBe("expiring");
  });

  it("reads a vendor's submission mail filed as Applied", () => {
    expect(sig("Thank you for submitting your video interview", "", "Hireflix <no-reply@hireflix.com>", "Applied")?.event).toBe("submitted");
  });

  it("leaves an application receipt for a test-titled job alone", () => {
    expect(sig("Thank you for your application to AI/ML Software Test Engineer", "We received it.", "jobs@brightfen.com", "Applied")).toBeNull();
    expect(sig("Your application for Evaluation Specialist", "", "jobs@brightfen.com", "Reminder")).toBeNull();
  });

  it("reads an employer's own expiry mail filed as Reminder", () => {
    expect(sig("[Action Required] Your Brightfen Assessments Expire in 24 hours", "", "Brightfen <x@email.brightfen.com>", "Reminder")?.event).toBe("expiring");
  });

  it("reads a vendor's video interview invite filed as Interview", () => {
    expect(sig("Your Fellowship Application: Good News!", "Please record a short video interview using the link below.", "Hireflix <no-reply@hireflix.com>", "Interview")?.event).toBe("next_stage");
  });

  it("leaves a recruiter's interview mail alone", () => {
    expect(sig("Next steps: interview with the team", "", "Recruiter <r@brightfen.com>", "Interview")).toBeNull();
  });

  it("leaves rejections and offers alone", () => {
    expect(sig("Update on your assessment", "", "noreply@hackerrank.com", "Rejection")).toBeNull();
  });

  it("leaves an application-form nudge filed as Reminder alone", () => {
    expect(sig("Complete your application", "", "Brightfen <jobs@brightfen.com>", "Reminder")).toBeNull();
  });
});

describe("do-not-link patterns (section C)", () => {
  it("marks generic micro1 nudges as broadcast (C1)", () => {
    expect(sig("micro1 interview invite", "Start your AI interview today.", "micro1 <hello@micro1.ai>")?.broadcast).toBe(true);
  });

  it("keeps a micro1 mail that names a role", () => {
    expect(sig("Your Data Annotator Application is Moving Forward", "", "micro1 <hello@micro1.ai>")?.broadcast).toBe(false);
  });

  it("marks template placeholders and blasts as broadcast (C2, C3)", () => {
    expect(sig("Assessment invite", "Hi #Name#, take our test")?.broadcast).toBe(true);
    expect(sig("Join our expert network", "Earn up to $90/hr on paid AI training for experts")?.broadcast).toBe(true);
  });

  it("marks pay-rate and sign-up blasts as broadcast (C2)", () => {
    expect(sig("Remote | Data Engineer — $140,000–$180,000/year Opportunity")?.broadcast).toBe(true);
    expect(sig("Next step Data Scientist-Remote Ai Interview | $240 - $280/hr")?.broadcast).toBe(true);
    expect(sig("Skip the review line: create your Annotation account today")?.broadcast).toBe(true);
    expect(sig("Complete your assessment for Data Engineer")?.broadcast).toBe(false);
  });

  it("sends Applied-type mail filed as Assessment back to Applied (C4)", () => {
    expect(notAssessmentOf({ category: "Assessment", subject: "Thank you for applying", body: "The first step is a HackerRank assessment if you move forward.", fromEmail: "jobs@brightfen.com" })).toMatchObject({ notAssessment: "applied" });
    expect(sig("Thank you for applying", "The first step is a HackerRank assessment if you move forward.")).toBeNull();
  });

  it("keeps a receipt that hands over the test now", () => {
    expect(notAssessmentOf({ category: "Assessment", subject: "Thank you for applying", body: "Please complete the assessment using the link below by Friday.", fromEmail: "jobs@brightfen.com" })).toBeNull();
  });

  it("keeps a receipt that asks for a behavioural or skills survey", () => {
    const body = "In order to complete the application process, we also need you to complete a 5-10 minute survey. We use this survey to evaluate compatibility with various roles.";
    expect(notAssessmentOf({ category: "Assessment", subject: "Thank you for your application to Brightfen", body, fromEmail: "jobs@brightfen.com" })).toBeNull();
  });

  it("sends a receipt that only asks for a resume upload to Reminder, and one that asks nothing to Applied", () => {
    const upload = "To complete your application, please upload a PDF version of your resume using the following form.";
    expect(notAssessmentOf({ category: "Assessment", subject: "Thank you for applying at Brightfen", body: upload, fromEmail: "jobs@brightfen.com" })).toMatchObject({ notAssessment: "reminder" });
    const nothing = "This email confirms that we received your application. We will be in touch.";
    expect(notAssessmentOf({ category: "Assessment", subject: "Thank you for applying at Brightfen", body: nothing, fromEmail: "jobs@brightfen.com" })).toMatchObject({ notAssessment: "applied" });
  });

  it("sends form nudges and tax paperwork to Reminder (C5)", () => {
    expect(notAssessmentOf({ category: "Assessment", subject: "Application Incomplete | Action Required", body: "Finish your application.", fromEmail: "x@icims.com" })).toMatchObject({ notAssessment: "reminder" });
    expect(notAssessmentOf({ category: "Assessment", subject: "Next step", body: "Please complete the WOTC questionnaire.", fromEmail: "x@adp.com" })).toMatchObject({ notAssessment: "reminder" });
  });
});
