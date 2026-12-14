import { describe, expect, test } from "vitest";
import { classifyEmail, type ClassifiableEmail } from "./index";

// Real calls to real models. Skipped unless RUN_LIVE_LLM=1, so an ordinary
// `npm test` stays free, offline and deterministic:
//
//   RUN_LIVE_LLM=1 npx vitest run src/lib/classify/liveClassifier.test.ts
//
// vitest does not read .env, so the key has to reach the process another way:
//
//   node --env-file=.env node_modules/vitest/vitest.mjs run src/lib/classify/liveClassifier.test.ts
//   (with RUN_LIVE_LLM=1 set: `$env:RUN_LIVE_LLM="1"` in PowerShell, `export RUN_LIVE_LLM=1` in bash)
//
// Every other test in this repo stubs fetch and therefore only proves the plumbing.
// This file is the only thing that proves the PROMPT works, which is where all three
// of the reported misclassifications actually lived. Roughly $0.0015 a full run.
//
// Fixtures are written from the failures that prompted the rewrite, not invented:
// promotional mail landing in pipeline categories, and assessments hidden inside
// emails whose subject line says "thank you for your application".

const LIVE = process.env.RUN_LIVE_LLM === "1";
const email = (overrides: Partial<ClassifiableEmail>): ClassifiableEmail => ({
  subject: "",
  from: "",
  to: "elon@example.com",
  cc: "",
  body: "",
  snippet: "",
  headers: {},
  ...overrides,
});

describe.skipIf(!LIVE)("classifyEmail against live models", () => {
  test("the buried assessment: subject says Applied, body says Assessment", async () => {
    // Arrange: complaint #2, verbatim in shape. Subject-only classification filed
    // this as Applied and the deadline was lost.
    const input = email({
      subject: "Thank you for applying to Jameson Technology",
      from: "Jameson Careers <no-reply@jameson.com>",
      body: [
        "Dear Alex,",
        "",
        "Thank you for your interest in Jameson Technology. We have received your application for the AI Engineer position and our team is reviewing it.",
        "",
        "As part of our process, please complete the online technical assessment linked below within 5 days. Candidates who do not complete it by 12 September will not move forward.",
        "",
        "Start assessment: https://app.hackerrank.com/tests/abc123",
        "",
        "Best regards,",
        "Jameson Talent Acquisition",
      ].join("\n"),
    });

    // Act
    const result = await classifyEmail(input);

    // Assert
    expect(result).toMatchObject({ decision: "store", category: "Assessment" });
  });

  test("a plain acknowledgement with no hidden action is still Applied", async () => {
    // Arrange: the control for the test above. Reading every acknowledgement as an
    // Assessment would be the opposite failure, and just as wrong.
    const result = await classifyEmail(
      email({
        subject: "We received your application",
        from: "Haverly Careers <careers@haverly.com>",
        body: "Thanks for applying to Haverly. Our recruiting team will review your application and be in touch if there is a match. You can check your status any time in the candidate portal.",
      })
    );

    // Assert
    expect(result).toMatchObject({ decision: "store", category: "Applied" });
  });

  // The first reclassify run over the real inbox dropped six genuine application
  // confirmations because they were relayed by LinkedIn, Indeed and Ashby rather than
  // sent by the employer. Over-rejecting is the more dangerous direction of the same
  // mistake promotional mail causes, so each of these is pinned from a real message.
  describe("application confirmations relayed by a platform", () => {
    test("LinkedIn 'your application was sent' is Applied, not a platform notification", async () => {
      const result = await classifyEmail(
        email({
          subject: "Alex Morgan, your application was sent to Mapleton Solutions, Inc.",
          from: "LinkedIn <jobs-noreply@linkedin.com>",
          body: "Your application was sent to Mapleton Solutions, Inc. Artificial Intelligence Engineer, Mapleton Solutions, Inc., Springfield, TX. View job: https://www.linkedin.com/jobs/view/123",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Applied" });
    });

    test("an Ashby-relayed acknowledgement is Applied", async () => {
      const result = await classifyEmail(
        email({
          subject: "Thank you for applying to Foxmoor Square",
          from: "Foxmoor Square Talent Team <no-reply@ashbyhq.com>",
          body: "Hi Alex, Thank you for submitting your application to the Forward Deployed Engineer, Applied AI position at Foxmoor Square! We've received your application and our team will review it shortly.",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Applied" });
    });

    test("Indeed's 'your application has been submitted' is Applied", async () => {
      const result = await classifyEmail(
        email({
          subject: "Indeed Application: AI/ML Software Test Engineer (GenAI & Chatbot Solutions)",
          from: "Indeed Apply <indeedapply@indeed.com>",
          body: "Your application has been submitted. Good luck! If you notice an error in your application, please contact Indeed.",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Applied" });
    });

    test("a LinkedIn status update whose body is all chrome is still Applied", async () => {
      // Arrange: verbatim from a real row. The subject carries the entire message and
      // the body is a logo, a "Your update from" line and a footer. Dropped on the
      // first corrected run because the body looked like a platform notification.
      const result = await classifyEmail(
        email({
          subject: "Your application to AI Engineer, Software at Delmar Secure AI",
          from: "LinkedIn <jobs-noreply@linkedin.com>",
          body: "Your update from Delmar Secure AI\n----------------------------------------\nThis email was intended for Alex Morgan Rivera (Founding AI Engineer). Learn why we included this. https://www.linkedin.com/help\n\nYou are receiving LinkedIn notification emails.\nUnsubscribe · Help",
          headers: { "list-unsubscribe": "<mailto:unsubscribe@linkedin.com>" },
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Applied" });
    });

    test("but Indeed's 'could be a match, submit an application' is still not job mail", async () => {
      // Arrange: the control. Same sender domain, opposite direction of action.
      const result = await classifyEmail(
        email({
          subject: "Associate Concept Artist - Merch @ Mosswick",
          from: "Indeed <donotreply@indeed.com>",
          body: "Hi Alex Morgan, It looks like your background could be a match for this Associate Concept Artist - Merch role. Please submit a quick application if you are interested.",
        })
      );

      expect(result.decision).toBe("skip");
    });

    test("and ZipRecruiter's 'may want to hire you' is still not job mail", async () => {
      const result = await classifyEmail(
        email({
          subject: "Harlan Learning may want to hire you",
          from: "ZipRecruiter <alerts@ziprecruiter.com>",
          body: "Harlan Learning is hiring and your profile looks like a fit. Apply now to get in front of the hiring team.",
        })
      );

      expect(result.decision).toBe("skip");
    });
  });

  test("promotional 'this role matches your profile' is not a pipeline category", async () => {
    // Arrange: complaint #1. This survives the free prefilter (no alert sender, no
    // digest subject) and used to land in Interview or Assessment.
    const result = await classifyEmail(
      email({
        subject: "Senior AI Engineer at Larkspur — a strong match for you",
        from: "Wellfound <team@wellfound.com>",
        headers: { "list-unsubscribe": "<mailto:unsub@wellfound.com>" },
        body: "Based on your profile we think you would be a great fit for this role. Apply now and get an interview faster. Companies like Larkspur are actively hiring AI engineers this week.",
      })
    );

    // Assert
    expect(result.decision).toBe("skip");
  });

  test("a recruiter blast to many people is not job mail", async () => {
    // Arrange: the case that must stay a skip. Same sender type as the staffing cases
    // below, but sent to a list: no name, no single role, an unsubscribe footer.
    const result = await classifyEmail(
      email({
        subject: "Hot AI and data jobs this week from our recruiters",
        from: "TalentBridge Jobs <jobs@talentbridge.io>",
        headers: { "list-unsubscribe": "<mailto:unsub@talentbridge.io>" },
        body: "Hi there, here are 12 open roles our recruiters are filling right now: AI Engineer, Data Engineer, BI Developer and more. Reply to any recruiter on the list to learn more, or forward this to a friend. Unsubscribe at any time.",
      })
    );

    // Assert
    expect(result.decision).toBe("skip");
  });

  // Staffing/recruiter and Screening (issues #13, #14). These were written from the rules
  // in the prompt, not from real mail, and have not been run against a model by the
  // author: a failure here is a finding about the prompt to read, not automatically a bug.
  describe("recruiters", () => {
    test("an agency recruiter writing personally about a role, offering the job description, is Staffing/recruiter", async () => {
      // Arrange: this used to be a skip. The owner decided agency recruiter mail is kept.
      const result = await classifyEmail(
        email({
          subject: "AI Engineer opportunity - open to a chat?",
          from: "Dana Whitfield <dana@talentbridge.io>",
          body: "Hi Alex, I came across your profile and I am recruiting for an AI Engineer role at a Series B startup. If you are interested I can set up an interview with the hiring manager this week. Let me know and I will send over the job description.",
        })
      );

      // Assert
      expect(result).toMatchObject({ decision: "store", category: "Staffing/recruiter" });
    });

    test("an agency job description is Staffing/recruiter, the agency is the employer, the client is in the evidence", async () => {
      const result = await classifyEmail(
        email({
          subject: "Data Engineer (hybrid, 12 months) - job description",
          from: "Dana Lee <dana@suttonsystems.com>",
          body: [
            "Hi Alex,",
            "",
            "I am a recruiter with Sutton Systems. My client, Northwind Logistics, is hiring a Data Engineer for a 12 month hybrid contract.",
            "",
            "Requirements: 3+ years of Python and SQL, Airflow, a cloud warehouse. Pay: $60-70/hr.",
            "",
            "If this fits, please apply at https://suttonsystems.example/jobs/8841 and send me your updated resume.",
            "",
            "Dana Lee | Sutton Systems",
          ].join("\n"),
        })
      );

      // Assert
      expect(result).toMatchObject({ decision: "store", category: "Staffing/recruiter", employer: "Sutton Systems" });
      if (result.decision === "store") expect(result.evidence).toMatch(/Northwind/i);
    });

    test("a recruiter's phone screen after he applied is Screening, not Interview", async () => {
      const result = await classifyEmail(
        email({
          subject: "Intro call about your Data Analyst application",
          from: "Priya Nair <recruiting@brightpath.com>",
          body: "Hi Alex, thanks for applying to the Data Analyst role at BrightPath Health. I would like to set up a 20 minute intro call to learn about your background. What does your availability look like on Thursday or Friday?",
        })
      );

      // Assert
      expect(result).toMatchObject({ decision: "store", category: "Screening", employer: "BrightPath Health" });
    });

    test("an in-house recruiter writing to him personally, before he applied, is Screening", async () => {
      const result = await classifyEmail(
        email({
          subject: "Data Analyst role at Magpie Health",
          from: "Sam Ortiz <sam@magpiehealth.com>",
          body: "Hi Alex, I am a recruiter here at Magpie Health. Your background looks like a strong fit for our Data Analyst opening. Do you have 15 minutes this week for a quick call?",
        })
      );

      // Assert
      expect(result).toMatchObject({ decision: "store", category: "Screening", employer: "Magpie Health" });
    });
  });

  test("a real interview invitation is Interview", async () => {
    const result = await classifyEmail(
      email({
        subject: "Next steps for your application",
        from: "Acme Recruiting <recruiting@acme.com>",
        body: "Hi Alex, we enjoyed reviewing your application for the AI Engineer role and would like to move forward. Please pick a 45 minute slot with our hiring manager using the link below. Book here: https://calendly.com/acme/interview",
      })
    );

    expect(result).toMatchObject({ decision: "store", category: "Interview" });
  });

  test("an OTP from a careers portal is Verification, not Applied", async () => {
    // Arrange: the body says "application" twice. Category is decided by the payload.
    const result = await classifyEmail(
      email({
        subject: "Security code for your application to Ironwood Create",
        from: "Greenhouse <no-reply@greenhouse.io>",
        body: "Your security code is 483920. Enter it to finish signing in to your application portal. It expires in 10 minutes. If you did not request this, ignore this email.",
      })
    );

    expect(result).toMatchObject({ decision: "store", category: "Verification" });
  });

  test("a rejection behind a neutral subject is Rejection", async () => {
    const result = await classifyEmail(
      email({
        subject: "Update on your candidacy at Inglewood",
        from: "Inglewood Talent <talent@inglewoodhq.com>",
        body: "Hi Alex, thank you for taking the time to interview with us. After careful consideration we have decided to move forward with other candidates whose experience more closely matches the role. We wish you the best in your search.",
      })
    );

    expect(result).toMatchObject({ decision: "store", category: "Rejection" });
  });

  test("a hiring-process feedback survey is Applied, never an Assessment (it must not ping)", async () => {
    // Arrange: shape of five real V-Mobile mails the step 4b eval moved to Assessment.
    // This used to expect "skip". The prompt now files a survey about how the hiring went as
    // Applied (the owner chose that over skipping it or adding a Survey category): it is stored,
    // shows in the Inbox, and never reaches Telegram because Applied is not a pinging category.
    const result = await classifyEmail(
      email({
        subject: "We'd Love to Hear About Your Application Experience",
        from: "V-Mobile Careers <NOREPLY_V-Mobile@qemailserver.com>",
        body: "Hi Alex, thank you for applying to V-Mobile. Will you help us by taking a short survey to tell us about your experience applying for job requisition R123456? It takes about 3 minutes. Take the survey: https://example.qualtrics.com/jfe/form/SV_abc",
      })
    );

    expect(result).toMatchObject({ decision: "store", category: "Applied" });
  });

  test("a call booking link that calls itself a first-round interview is Interview, even when the other person is not named", async () => {
    // Arrange: shape of a startup founder's mail that flipped between Screening and Assessment in step 4b.
    const result = await classifyEmail(
      email({
        subject: "Your application to the Founding Full Stack Engineer role at Newbury Life",
        from: "Alex <alex@newburylife.com>",
        body: "Hi Alex, thanks for applying. Please book a 20-minute call with me here: https://www.gem.com/scheduling/newburylife.com/alex/20-min-first-round-interview",
      })
    );

    expect(result).toMatchObject({ decision: "store", category: "Interview" });
  });

  test("a GitHub invite to a take-home test repository is Assessment, not Verification", async () => {
    // Arrange: shape of the Quillfeather mail the step 4b eval moved to Verification.
    const result = await classifyEmail(
      email({
        subject: "quillfeather-hiring invited you to quillfeather-recruiting/llm-base-refactoring-test",
        from: "GitHub <noreply@github.com>",
        body: "quillfeather-hiring has invited you to collaborate on the quillfeather-recruiting/llm-base-refactoring-test-00000000-20260101 repository. Accept invitation: https://github.com/quillfeather-recruiting/llm-base-refactoring-test-00000000-20260101/invitations. You are receiving this because quillfeather-hiring invited you.",
      })
    );

    expect(result).toMatchObject({ decision: "store", category: "Assessment" });
  });

  // Mail that mentions a test, a form or a questionnaire without asking him to take one now.
  // Each fixture has the shape of a real group that sat in Assessment and pinged Telegram (or,
  // for the two controls, a real mail that must stay Assessment). Names are invented.
  describe("mail that only looks like an Assessment, and the controls that are one", () => {
    test("a 'complete your application' nudge is Reminder, not Assessment", async () => {
      const result = await classifyEmail(
        email({
          subject: "Action Required: complete your application for Delivery Associate",
          from: "Marlowe Freight Careers <no-reply@marlowefreight.example>",
          body: "Hi Alex, you started an application for Delivery Associate at Marlowe Freight but have not finished it. Your application is incomplete. Please sign in and complete your application so we can consider you. The form includes our usual screening questions.",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Reminder" });
    });

    test("control: an 'incomplete application' mail whose one instruction is to take a test stays Assessment", async () => {
      const result = await classifyEmail(
        email({
          subject: "Your application is incomplete",
          from: "Tidewater Foods Talent <no-reply@tidewaterfoods.example>",
          body: "Hi Alex, your application for Operations Analyst is incomplete. To finish it, click Take Assessment below and complete the online assessment within 3 days. Take Assessment: https://assess.tidewaterfoods.example/start/8841",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Assessment" });
    });

    test("control: a reminder about a test he was already invited to stays Assessment", async () => {
      const result = await classifyEmail(
        email({
          subject: "Reminder to complete your Brightmoor Assessment",
          from: "Brightmoor Recruiting <no-reply@brightmoor.example>",
          body: "Hi Alex, this is a reminder that your online assessment for the Software Engineer role is still waiting. Please complete it by 20 March. Start here: https://assess.brightmoor.example/t/5521",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Assessment" });
    });

    test("a Work Opportunity Tax Credit form is Reminder, not Assessment", async () => {
      const result = await classifyEmail(
        email({
          subject: "Work Opportunity Tax Credit Form - Action Requested",
          from: "Hollis Outdoor Recruiting <hollisoutdoor@myworkday.example>",
          body: "Dear Alex, thank you for applying. Please complete the Work Opportunity Tax Credit form located in your Workday Candidate Home account: https://hollisoutdoor.wd5.example/Jobs/login",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Reminder" });
    });

    test("an EEO survey from an applicant tracking system is Reminder, not Assessment", async () => {
      const result = await classifyEmail(
        email({
          subject: "EEO survey for Software Engineer, at Greenfield Agriculture",
          from: "Greenfield Agriculture <noreply@candidates.workable.example>",
          body: "Hi Alex, thanks for applying to Software Engineer at Greenfield Agriculture. If you would like to, you can fill in the Equal Employment Opportunity form now. The information is used for government reporting only and will not be used as selection criteria. Fill in EEO form: https://wrkbl.example/eeo/abc",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Reminder" });
    });

    test("an agency job description that lists a HireVue as a requirement is Staffing/recruiter", async () => {
      const result = await classifyEmail(
        email({
          subject: "Requirement || Senior AI Developer || Remote || Meridian Health",
          from: "Rohan Mehta <rohan@akaasa-staffing.example>",
          body: "Hi, please share your resume ASAP. Job Title :: Senior AI Developer. Location :: Remote. Duration :: 6+ Months. Client :: Meridian Health. Job Description: Mandatory HireVue Assessment. Candidates MUST COMPLETE the HireVue (5 recorded questions) once submitted. Must have 8+ years of Python and LLM experience. Regards, Rohan, Akaasa Staffing",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Staffing/recruiter" });
    });

    test("a thank-you that only previews a later test (no link or deadline yet) is Applied", async () => {
      const result = await classifyEmail(
        email({
          subject: "Thank you for applying to Corvane Systems",
          from: "Corvane Systems <no-reply@us.greenhouse-mail.example>",
          body: "Hi Alex, thank you for applying to the Software Engineer, Data role at Corvane Systems. We receive many applications and it may take some time to hear back. The first step for candidates who move forward in the process is a HackerRank assessment. You will receive an email directly from HackerRank with a deadline and all the instructions if your application is selected for the next stage.",
        })
      );

      expect(result).toMatchObject({ decision: "store", category: "Applied" });
    });
  });

  test("an unrelated newsletter is not job mail at all", async () => {
    const result = await classifyEmail(
      email({
        subject: "Your weekly AI digest: 7 papers worth reading",
        from: "The Batch <newsletter@deeplearning.ai>",
        headers: { "list-unsubscribe": "<mailto:unsub@deeplearning.ai>" },
        body: "This week in AI: a new open weights model, three papers on retrieval, and a look at hiring trends across the industry. Read the full issue online.",
      })
    );

    expect(result.decision).toBe("skip");
  });
});
