import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { setOwnerAliases } from "./normalize";
import { planLinks, type LinkableEmail, type TrackedApplication } from "./planLinks";

const day = (n: number) => new Date(Date.UTC(2026, 8, 1 + n, 12));

let nextId = 1;
const email = (over: Partial<LinkableEmail> = {}): LinkableEmail => ({
  emailId: nextId++,
  threadId: null,
  employer: "Alderwood",
  role: "Data Scientist I",
  via: null,
  kind: "applied",
  fromMe: false,
  receivedAt: day(0),
  round: null,
  ...over,
});

const tracked = (over: Partial<TrackedApplication> = {}): TrackedApplication => ({
  id: 1,
  employer: "Alderwood",
  role: "Data Scientist I",
  stage: "Applied",
  rejected: false,
  appliedAt: day(0),
  firstSeenAt: day(0),
  threadIds: [],
  via: null,
  round: 0,
  flags: [],
  lastActivityAt: day(0),
  ...over,
});

const byEmail = (plan: ReturnType<typeof planLinks>, emailId: number) => plan.results.find((r) => r.emailId === emailId)!;

describe("planLinks: volume (scenario 41)", () => {
  test("30 new Applied emails in one run become 30 applications and ask nothing", () => {
    const emails = Array.from({ length: 30 }, (_, i) => email({ employer: `Company ${i}`, role: "Software Engineer", receivedAt: day(0) }));
    const plan = planLinks(emails, []);
    expect(plan.apps).toHaveLength(30);
    expect(plan.results.filter((r) => r.outcome === "review")).toHaveLength(0);
  });

  test("new applications get distinct negative ids so they cannot collide with stored ones", () => {
    const plan = planLinks([email({ employer: "A" }), email({ employer: "B" })], [tracked({ id: 5 })]);
    const created = plan.apps.filter((a) => a.id < 0).map((a) => a.id);
    expect(new Set(created).size).toBe(2);
  });
});

// A staffing agency sends a job description; the Application only exists once the same
// conversation turns into a screen, an assessment or an interview.
describe("planLinks: a job description joins the Application its thread later becomes", () => {
  const jd = (over: Partial<LinkableEmail> = {}) =>
    email({ kind: "staffing", employer: "Sutton Systems", role: "Data Engineer", threadId: "t-sutton", receivedAt: day(0), ...over });
  const screen = (over: Partial<LinkableEmail> = {}) =>
    email({ kind: "screening", employer: "Sutton Systems", role: "Data Engineer", threadId: "t-sutton", receivedAt: day(2), ...over });

  test("on its own it is ignored: no Application, no Review item", () => {
    const only = jd();
    const plan = planLinks([only], []);
    expect(plan.apps).toHaveLength(0);
    expect(byEmail(plan, only.emailId)).toMatchObject({ outcome: "ignored", applicationId: null });
  });

  test("in the same batch: the screen creates the Application under the agency and the job description joins it", () => {
    const first = jd();
    const second = screen();
    const plan = planLinks([first, second], []);
    expect(plan.apps).toHaveLength(1);
    expect(plan.apps[0]).toMatchObject({ employer: "Sutton Systems", stage: "Screening", firstSeenAt: day(0), lastActivityAt: day(2) });
    expect(byEmail(plan, first.emailId)).toMatchObject({ outcome: "attached", applicationId: plan.apps[0].id, confidence: 1 });
    expect(plan.results).toHaveLength(2);
  });

  test("stored earlier: the screen creates the Application and the earlier job description is linked to it", () => {
    const stored = { emailId: 900, threadId: "t-sutton", receivedAt: day(0) };
    const second = screen();
    const plan = planLinks([second], [], [stored]);
    expect(plan.apps).toHaveLength(1);
    expect(byEmail(plan, 900)).toMatchObject({ outcome: "attached", applicationId: plan.apps[0].id });
    expect(plan.apps[0].firstSeenAt).toEqual(day(0));
  });

  test("it joins an existing Application too, when the screen attaches to it by employer and role", () => {
    const existing = tracked({ id: 4, employer: "Sutton Systems", role: "Data Engineer", threadIds: [] });
    const plan = planLinks([screen({ threadId: "t-new" })], [existing], [{ emailId: 901, threadId: "t-new", receivedAt: day(0) }]);
    expect(byEmail(plan, 901)).toMatchObject({ outcome: "attached", applicationId: 4 });
  });

  test("a job description in another thread is left alone", () => {
    const plan = planLinks([screen()], [], [{ emailId: 902, threadId: "t-other", receivedAt: day(0) }]);
    expect(plan.results.find((r) => r.emailId === 902)).toBeUndefined();
  });

  test.each(["reminder", "verification", "applied"] as const)("only mail that moves the process forward adopts: %s does not", (kind) => {
    const plan = planLinks([email({ kind, employer: "Sutton Systems", role: "Data Engineer", threadId: "t-sutton", receivedAt: day(2) })], [], [{ emailId: 903, threadId: "t-sutton", receivedAt: day(0) }]);
    expect(plan.results.find((r) => r.emailId === 903)).toBeUndefined();
  });

  test("my own reply in the thread is not evidence that a process began", () => {
    const plan = planLinks([screen({ fromMe: true })], [tracked({ id: 4, employer: "Sutton Systems", role: "Data Engineer", threadIds: ["t-sutton"] })], [{ emailId: 904, threadId: "t-sutton", receivedAt: day(0) }]);
    expect(plan.results.find((r) => r.emailId === 904)).toBeUndefined();
  });

  test("adopting an older job description leaves the stage and last activity alone; the Application now starts when it arrived", () => {
    const existing = tracked({ id: 4, employer: "Sutton Systems", role: "Data Engineer", stage: "Interview", round: 1, threadIds: ["t-sutton"], firstSeenAt: day(3), lastActivityAt: day(9) });
    const plan = planLinks([screen({ kind: "assessment", receivedAt: day(5) })], [existing], [{ emailId: 905, threadId: "t-sutton", receivedAt: day(0) }]);
    expect(plan.apps[0]).toMatchObject({ stage: "Interview", lastActivityAt: day(9), firstSeenAt: day(0) });
  });

  test("a job description that arrives later in the thread joins it, leaves the stage alone, and counts as activity like any email", () => {
    const existing = tracked({ id: 4, employer: "Sutton Systems", role: "Data Engineer", stage: "Screening", threadIds: ["t-sutton"], lastActivityAt: day(5) });
    const later = jd({ receivedAt: day(12) });
    const plan = planLinks([later], [existing]);
    expect(byEmail(plan, later.emailId)).toMatchObject({ outcome: "attached", applicationId: 4 });
    expect(plan.apps[0]).toMatchObject({ stage: "Screening", lastActivityAt: day(12) });
  });

  test("a second progress email in the thread does not adopt the same job description twice", () => {
    const plan = planLinks([screen(), screen({ kind: "interview", receivedAt: day(4) })], [], [{ emailId: 906, threadId: "t-sutton", receivedAt: day(0) }]);
    expect(plan.results.filter((r) => r.emailId === 906)).toHaveLength(1);
  });
});

describe("planLinks: one application's life", () => {
  test("Applied, then a same-thread interview with no role, builds one application at Interview", () => {
    const applied = email({ threadId: "t1", receivedAt: day(0) });
    const interview = email({ threadId: "t1", role: null, kind: "interview", round: 2, receivedAt: day(10) });
    const plan = planLinks([applied, interview], []);
    expect(plan.apps).toHaveLength(1);
    expect(plan.apps[0]).toMatchObject({ stage: "Interview", round: 2, rejected: false });
    expect(byEmail(plan, interview.emailId)).toMatchObject({ outcome: "attached", confidence: 1 });
  });

  test("emails are processed in time order whatever order they arrive in", () => {
    const applied = email({ threadId: "t1", receivedAt: day(0) });
    const interview = email({ threadId: "t1", role: null, kind: "interview", receivedAt: day(10) });
    const forward = planLinks([applied, interview], []);
    const shuffled = planLinks([interview, applied], []);
    expect(shuffled.apps).toHaveLength(1);
    expect(shuffled.apps[0]).toMatchObject({ stage: forward.apps[0].stage, appliedAt: forward.apps[0].appliedAt });
  });

  test("an interview before any Applied email creates the application, and the late Applied email joins it", () => {
    const interview = email({ kind: "interview", receivedAt: day(5) });
    const applied = email({ kind: "applied", receivedAt: day(1) });
    // Applied is older, so it is processed first here; the reverse arrival is the point.
    const plan = planLinks([interview, applied], []);
    expect(plan.apps).toHaveLength(1);
    expect(plan.apps[0].stage).toBe("Interview");
  });

  test("a late Applied email for an application born from an interview sets its applied date", () => {
    const existing = tracked({ stage: "Interview", appliedAt: null, firstSeenAt: day(5), lastActivityAt: day(5) });
    const late = email({ kind: "applied", receivedAt: day(1) });
    const plan = planLinks([late], [existing]);
    expect(plan.apps[0]).toMatchObject({ id: 1, stage: "Interview" });
    expect(plan.apps[0].appliedAt).toEqual(day(1));
  });

  test("my own reply attaches but never moves the stage", () => {
    const existing = tracked({ stage: "Screening", threadIds: ["t1"] });
    const reply = email({ threadId: "t1", kind: "interview", fromMe: true, receivedAt: day(3) });
    const plan = planLinks([reply], [existing]);
    expect(byEmail(plan, reply.emailId)).toMatchObject({ outcome: "attached", applicationId: 1 });
    expect(plan.apps[0].stage).toBe("Screening");
  });
});

describe("planLinks: the Alderwood case from the mockups", () => {
  test("a rejection of one role never touches the live interview for the other", () => {
    const genAi = tracked({ id: 1, role: "Intern - Gen AI Research Engineer", stage: "Interview", round: 2, threadIds: ["t-gen"] });
    const ds = tracked({ id: 2, role: "Data Scientist I - AI/ML", stage: "Screening", threadIds: ["t-ds"] });
    const rejection = email({ kind: "rejection", role: "Data Scientist I - AI/ML", threadId: "t-ds-2", receivedAt: day(20) });
    const plan = planLinks([rejection], [genAi, ds]);
    expect(plan.apps.find((a) => a.id === 2)).toMatchObject({ rejected: true });
    expect(plan.apps.find((a) => a.id === 1)).toMatchObject({ rejected: false, stage: "Interview", round: 2 });
  });

  test("a roleless rejection becomes a review item and closes nothing", () => {
    const apps = [tracked({ id: 1, stage: "Interview" }), tracked({ id: 2, role: "Other Role" })];
    const rejection = email({ kind: "rejection", role: null, receivedAt: day(20) });
    const plan = planLinks([rejection], apps);
    expect(byEmail(plan, rejection.emailId)).toMatchObject({ outcome: "review" });
    expect(plan.apps.every((a) => !a.rejected)).toBe(true);
  });
});

describe("planLinks: unlinked outcomes", () => {
  test("verification mail is ignored and leaves no trace on any application", () => {
    const plan = planLinks([email({ kind: "verification" })], []);
    expect(plan.results[0]).toMatchObject({ outcome: "ignored", applicationId: null });
    expect(plan.apps).toHaveLength(0);
  });

  test("a review result lists the candidate applications", () => {
    const apps = [tracked({ id: 1 }), tracked({ id: 2, role: "Other" })];
    const plan = planLinks([email({ kind: "interview", role: null })], apps);
    expect(plan.results[0].outcome).toBe("review");
    expect(plan.results[0].candidates.map((c) => c.applicationId).sort()).toEqual([1, 2]);
  });

  test("a thread seen on a created application links later mail in that thread", () => {
    const first = email({ employer: "Brightfen", role: "SWE Intern", threadId: "tx", receivedAt: day(0) });
    const second = email({ employer: null, role: null, kind: "assessment", threadId: "tx", receivedAt: day(2) });
    const plan = planLinks([first, second], []);
    expect(plan.apps).toHaveLength(1);
    expect(byEmail(plan, second.emailId).outcome).toBe("attached");
  });
});

describe("planLinks: what changed", () => {
  test("reports only the applications it touched, so the adapter writes only those", () => {
    const untouched = tracked({ id: 1, employer: "Calloway", role: "ML Intern" });
    const target = tracked({ id: 2, threadIds: ["t2"] });
    const plan = planLinks([email({ threadId: "t2", kind: "assessment", role: null })], [untouched, target]);
    expect([...plan.touched]).toEqual([2]);
  });
});

describe("planLinks: via (the hiring platform the mail travelled through)", () => {
  test("a new application records the platform of the email that created it", () => {
    const plan = planLinks([email({ via: "iCIMS" })], []);
    expect(plan.apps[0].via).toBe("iCIMS");
  });

  test("a later email fills a missing platform but never overwrites a known one", () => {
    const filled = planLinks([email({ kind: "interview", role: null, via: "Greenhouse", receivedAt: day(2) })], [tracked({ via: null })]);
    expect(filled.apps[0].via).toBe("Greenhouse");
    const kept = planLinks([email({ kind: "interview", role: null, via: "Greenhouse", receivedAt: day(2) })], [tracked({ via: "iCIMS" })]);
    expect(kept.apps[0].via).toBe("iCIMS");
  });
});

// Template text the sender left in brackets is not a name. Two real rows were stored this way.
describe("planLinks: template text in brackets", () => {
  test("a bracketed employer is an unresolved employer, so the email goes to Review", () => {
    const rejection = email({ kind: "rejection", employer: "[company name]", role: "Data Scientist I", receivedAt: day(3) });
    const plan = planLinks([rejection], [tracked()]);
    expect(byEmail(plan, rejection.emailId)).toMatchObject({ outcome: "review", evidence: "employer could not be resolved" });
  });

  test("a bracketed role is no role, so it is never written onto a new application", () => {
    const interview = email({ kind: "interview", role: "[Position Name or current opening]" });
    const plan = planLinks([interview], []);
    expect(plan.apps[0].role).toBeNull();
  });
});

// The classifier sometimes fills "employer" with a sentence about the mail. Real rows. Each one
// made an Employer of its own, and so an Application, so the mail goes to Review instead.
describe("planLinks: an employer that is a sentence is an unresolved employer", () => {
  test.each([
    "AI Engineer I (role) not an employer; extract real employer from body is null",
    "AI Engineer (Fairhaven) or AI Engineer role at Fairhaven (client not named)",
    "Software Engineer, Professional I position (likely company not named)",
    "the role you applied to through Pluto (via Pluto)",
    "ZipRecruiter (alert) – multiple job listings; not a single employer",
    "Rosewood Mutual, Lowell, Ainsley Global, Thistle Group, Glenmoor, Barlow Navigators, Quantum? (multiple)",
    "Applied AI Engineer (Fairhaven outreach for a role)",
    "Forward Deployed Engineer (Job: Forward Deployed Engineer) at Fairhaven (via Fairhaven platform)",
    "Lakeview-based startup (co-founded by Jordan Whitaker)",
  ])("%j goes to Review", (employer) => {
    const interview = email({ kind: "interview", employer, role: "Data Scientist I", receivedAt: day(3) });
    const plan = planLinks([interview], [tracked()]);
    expect(byEmail(plan, interview.emailId)).toMatchObject({ outcome: "review", evidence: "employer could not be resolved" });
    expect(plan.apps).toHaveLength(1);
  });

  // A hedge in brackets after a real name does not make the name unusable.
  test("a real name followed by a hedge still names the employer", () => {
    const rejection = email({ kind: "rejection", employer: "KVG? (brand/organization not explicit in body)", role: "Engineer", receivedAt: day(3) });
    const plan = planLinks([rejection], [tracked({ employer: "KVG", role: "Engineer" })]);
    expect(byEmail(plan, rejection.emailId)).toMatchObject({ outcome: "attached", applicationId: 1 });
  });
});

// The classifier sometimes fills "role" with a sentence, a note that none was named, or the
// employer's own name. None of those is a job title, so none can be matched against one.
describe("planLinks: a role that is not a job title counts as no role", () => {
  test.each([
    ["Alderwood", "the role you applied to"],
    ["Alderwood", "Your Application at Alderwood"],
    ["Alderwood", "to the role you applied to (unnamed in body)"],
    ["Alderwood", "position not specified"],
    ["Alderwood", "Thank you for your application to Alderwood"],
    ["Alderwood", "Alderwood"],
    ["Alderwood, Inc.", "Alderwood"],
    // Taken from real rows: the model describes the mail instead of naming a job.
    ["Alderwood", "Incomplete application - multiple roles"],
    ["Alderwood", "Application (Core Markets roles - incomplete application)"],
    ["Bramley Bank of NY", "Application Status (Bramley Bank of NY)"],
    ["Alderwood", "Application Received"],
    ["Cinder Cycle", "Cinder Cycle - Application Confirmation"],
    ["Alderwood", "Application form for immigration sponsorship"],
    ["Alderwood", "the role that you applied for"],
    ["Alderwood", "questionnaire for Corwin role"],
    ["Alderwood", "jobTasks questionnaire"],
    ["Alderwood", "Job Title"],
    ["Alderwood", "Opportunity"],
    ["Marrowtech", "Opportunity at Marrowtech"],
    ["Dovetail", "open role at Dovetail"],
    ["Oriel", "current opening at Oriel"],
    ["Elmhurst Jewelers", "Career position at Elmhurst Jewelers"],
    ["Pinecrest Caring", "Pinecrest Caring role"],
    ["Fernwood", "Fernwood (unspecified role in email)"],
    ["Alderwood", "Deployed AI Accelerator? (job title not explicit in body)"],
    ["Alderwood", "Strategy Session"],
    ["Alderwood", "Profile Evaluation"],
  ])("a rejection from %s naming the role %j attaches to the one open application", (employer, role) => {
    const rejection = email({ kind: "rejection", employer, role, receivedAt: day(5) });
    const plan = planLinks([rejection], [tracked({ employer })]);
    expect(byEmail(plan, rejection.emailId)).toMatchObject({ outcome: "attached", applicationId: 1, flagged: true });
  });

  test("a new application never takes such a role", () => {
    const plan = planLinks([email({ kind: "interview", role: "the role you applied to" })], []);
    expect(plan.apps[0].role).toBeNull();
  });

  // The same words appear inside real titles. Dropping one of these would merge two roles.
  test.each([
    "Applied AI Engineer",
    "Application Engineer",
    "Application Software Engineer",
    "Applications Integration Engineer",
    "Data Analyst (AI Evaluation)",
    "Associate Evaluations Manager",
    "AI Evaluation Infrastructure Engineer",
    "Generative AI Engineer Role",
    "Data Scientist - Agentic AI / ML role",
    "Opportunity Manager",
  ])("a new application keeps the real role %j", (role) => {
    const plan = planLinks([email({ kind: "interview", role })], []);
    expect(plan.apps[0].role).toBe(role);
  });
});

describe("planLinks: an Application stored with a role that is not a job title", () => {
  test("it is role-less, so a later email naming the real role joins it and fills the role in", () => {
    const interview = email({ kind: "interview", role: "Data Scientist I", receivedAt: day(5) });
    const plan = planLinks([interview], [tracked({ role: "the role you applied to at Alderwood" })]);
    expect(byEmail(plan, interview.emailId)).toMatchObject({ outcome: "attached", applicationId: 1 });
    expect(plan.apps).toHaveLength(1);
    expect(plan.apps[0].role).toBe("Data Scientist I");
  });
});

// Rejections that sat in Review while the card they belonged to stayed open on Pipeline. Each one trips
// over what real mail did; the names are invented.
describe("planLinks: a rejection finds the Pipeline card that real mail used to hide it from", () => {
  const rejection = (over: Partial<LinkableEmail> = {}) => email({ kind: "rejection", receivedAt: day(10), ...over });
  const closed = (plan: ReturnType<typeof planLinks>, id: number) => plan.apps.find((a) => a.id === id)!.rejected;
  // As loaded from the owner's employer_aliases table.
  beforeEach(() =>
    setOwnerAliases([
      { alias: "Tidewater Roads, LLC", employer: "Harbor Camp" },
      { alias: "The VX People Ops Team", employer: "The Vexley Index" },
    ]),
  );
  afterEach(() => setOwnerAliases([]));

  test("a requisition code and a department in front of the role", () => {
    const r = rejection({ employer: "Alderwood", role: "20417 IT - NWHS - Data Platform Architect - AI Engineer" });
    const plan = planLinks([r], [tracked({ id: 3, stage: "Screening", role: "Data Platform Architect - AI Engineer" })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "attached", applicationId: 3, flagged: false });
    expect(closed(plan, 3)).toBe(true);
  });

  test("a stored role that is only a line from the mail leaves the card role-less, so it takes the rejection and its role", () => {
    const r = rejection({ employer: "Larkspur Global Hospitality", role: "Full Stack AI Engineer" });
    const plan = planLinks([r], [tracked({ id: 4, employer: "Larkspur Global Hospitality", stage: "Assessment", role: "Larkspur Global - Application Next Steps" })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "attached", applicationId: 4, flagged: true });
    expect(closed(plan, 4)).toBe(true);
    expect(plan.apps.find((a) => a.id === 4)!.role).toBe("Full Stack AI Engineer");
  });

  test("'Jr. AI Engineer Interview' on the card is the Junior AI Engineer role in the rejection, and the other card of that company is left alone", () => {
    const r = rejection({ employer: "ORBIT", role: "Junior AI Engineer" });
    const plan = planLinks([r], [
      tracked({ id: 5, employer: "GetOrbit (Orbit)", stage: "Interview", role: "Interview for Next Round with VP of Engineering" }),
      tracked({ id: 6, employer: "Orbit (Alex x Sam)", stage: "Screening", role: "Jr. AI Engineer Interview" }),
    ]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "attached", applicationId: 6, flagged: false });
    expect(closed(plan, 6)).toBe(true);
    expect(closed(plan, 5)).toBe(false);
  });

  test("the employer spelled another way in the rejection, known from the owner's aliases", () => {
    const r = rejection({ employer: "Tidewater Roads, LLC", role: "Junior AI Engineering Intern" });
    const plan = planLinks([r], [tracked({ id: 7, employer: "Harbor Camp", stage: "Assessment", role: "Junior AI Engineering Intern" })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "attached", applicationId: 7 });
    expect(closed(plan, 7)).toBe(true);
  });

  test("...but a different role from that employer does not close it: 'AI Intern' is not 'Junior AI Engineering Intern'", () => {
    const r = rejection({ employer: "Tidewater Roads, LLC", role: "AI Intern" });
    const plan = planLinks([r], [tracked({ id: 7, employer: "Harbor Camp", stage: "Assessment", role: "Junior AI Engineering Intern" })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "review" });
    expect(closed(plan, 7)).toBe(false);
  });

  test("a rejection that names no role and comes from the sender's team name closes the only open card", () => {
    const r = rejection({ employer: "The VX People Ops Team", role: null });
    const plan = planLinks([r], [tracked({ id: 8, employer: "The Vexley Index", stage: "Assessment", role: null })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "attached", applicationId: 8, flagged: true });
    expect(closed(plan, 8)).toBe(true);
  });

  // What must keep going to Review.
  test("a rejection for a role no card has stays in Review, however many cards the employer has", () => {
    const r = rejection({ employer: "Frostline", role: "AI Associate, Office of the CEO" });
    const plan = planLinks([r], [
      tracked({ id: 9, employer: "Frostline", stage: "Assessment", role: "Software Engineer Intern (AI / ML) - Summer 2027" }),
      tracked({ id: 10, employer: "Frostline", stage: "Assessment", role: "Software Engineer Intern (Core Engineering/Security)" }),
    ]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "review" });
    expect(closed(plan, 9) || closed(plan, 10)).toBe(false);
  });

  test("a rejection whose role only loosely matches stays in Review", () => {
    const r = rejection({ employer: "nano9", role: "AI/ML Engineer, Internal Platforms" });
    const plan = planLinks([r], [tracked({ id: 11, employer: "nano9", stage: "Assessment", role: "AI/ML Engineer" })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "review" });
    expect(closed(plan, 11)).toBe(false);
  });

  test("the rejection of the same company's older application, from before this one started, does not close it", () => {
    const r = rejection({ employer: "Tidewater Roads, LLC", role: "AI Platform Engineer", receivedAt: day(-40) });
    const plan = planLinks([r], [tracked({ id: 7, employer: "Harbor Camp", stage: "Assessment", role: "AI Platform Engineer", firstSeenAt: day(0), appliedAt: day(0) })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "review" });
    expect(closed(plan, 7)).toBe(false);
  });

  test("without the owner's alias the two spellings stay two employers, and the rejection waits in Review", () => {
    setOwnerAliases([]);
    const r = rejection({ employer: "Tidewater Roads, LLC", role: "Junior AI Engineering Intern" });
    const plan = planLinks([r], [tracked({ id: 7, employer: "Harbor Camp", stage: "Assessment", role: "Junior AI Engineering Intern" })]);
    expect(byEmail(plan, r.emailId)).toMatchObject({ outcome: "review" });
  });
});
