# Interview email → application linking patterns (final, merged)

Source: read-only sweep of Supabase `applications` (8,456 rows) across all categories, plus `job_applications` timelines.
Passes: (1) all 76 `Interview` rows read in full; (2) three subagents covering Applied (785 interview-worded rows), Assessment+Screening (315), and Reminder/Rejection/Staffing/unlinked Interview.
Caveat: ids and wrong-link claims from subagents are strong leads, not individually verified. Bodies of plain coding-test groups (CodeSignal, HackerRank, SHL, Criteria) were not read.

## 1. Interview event types

| # | Event | Cue (subject / body) | Typical senders |
|---|---|---|---|
| 1 | New invite, human recruiter | "Interview Invitation/Request", "Call with X", "Schedule your X interview", "LET'S EXPLORE A ROLE" | recruiter mail, `talent.icims.com` |
| 2 | New invite, self-serve calendar | "Screening Call between X and Harsh", "Your event has been scheduled" | `cal.com` |
| 3 | New invite, AI/video/async | "AI interview with micro1", "micro1 interview invite", "AI-Led Interview Invitation", "take 10 minutes to meet with AI Recruiter", "X invites you to a video interview", "Your paid interview is ready", "New interview for X at Y", "Next step … Ai Interview" | micro1, crosschq, Indeed, Hireflix, Paylocity, Terac, vetonai, Yohr, Poozle fwd |
| 4 | ATS "next step" invite | "Next Steps in Your X Application: Video Interview", "Your application … was accepted! Schedule an interview", "Good News!" | ATS / Wellfound / Hireflix |
| 5 | Scheduled / rescheduled / cancelled | "Your interview has been scheduled / rescheduled", "Accepted: X Interview @ date", "X canceled your interview" | iCIMS, Google Calendar, crosschq |
| 6 | Reminder | "Reminder: Your X interview", "your interview … is coming up", "Reminder: Start your video interview", "Final reminder … awaiting completion", "Still interested … link expires", "prior to your interview please complete your application" | iCIMS, cal.com, Hireflix, vetonai, crosschq, flynnrg |
| 7 | Next round | "another interview round", "Next Interview Round", "Next Steps … talking with <name>", new interviewer name on same role, new "Schedule your interview" after a completed call | same recruiter thread |
| 8 | Completed | "Thank you for completing your interview", "thank you for submitting your video interview", "AI interview is complete", "Your screening … successfully submitted" | Poozle, Hireflix, micro1, vetonai, HPE |
| 9 | Own follow-up | "Re: …" / "Thank You – … Interview" from your own address | Gmail threads |
| 10 | Rejection after interview | "invested in the interview process", "thank you for interviewing", "Following up on your X interview", "concluded interviews", "interview feedback" | Greenhouse, Workday, Ashby, Paylocity, micro1 |
| 11 | No-show / withdrawal | "missed your application deadline … withdrawing?" | Ember |
| 12 | Process outline | "What to Expect — X Interview Process" | Ashby |

## 2. Rules separating real interview mail from noise

1. Rejection after interview vs at application, in priority order:
   1. same `job_application_id` (or same employer + extracted role) has an earlier Interview/Screening/Assessment email;
   2. past-tense body cues (list above);
   3. negative gate: future tense or generic ("not selected to interview", "No interview for X", "currently interviewing for other positions", "interview prep") means application-stage.
2. Cancellation is its own event ("X canceled your interview" is currently filed as Rejection).
3. Generic "Next Steps" is NOT an interview cue (Humana, Cardinal, "Complete your application" are acks).
4. Not interviews: cover-letter echoes ("Dear Hiring Manager"), "if selected for an interview" boilerplate, interview-prep links, surveys (T-Mobile, SAP, starred.com), gig/AI-trainer research tasks (Terac, DataAnnotation, Turing), info sessions (Hilton), application-incomplete nudges (iCIMS, FedEx/Paradox, Roblox assessment reminder).
5. Coding tests, questionnaires, take-homes are Assessments (HackerRank, CodeSignal, SHL, Criteria, PCCAT, Muro take-home).
6. Staffing blasts and your replies to them stay ignored unless the thread has a concrete scheduled call.

## 3. Link-key order

1. `thread_id` (includes your own replies; if sender is your Gmail, use the quoted original subject/sender).
2. Sender domain → company (`muro.ai`, `getrevi.com`). Never link on sender alone for shared platforms: Hireflix, iCIMS, micro1, Wellfound, vetonai, Terac, Poozle, Paylocity, Greenhouse, Workday.
3. Role extracted from subject/body (decides between several applications at one employer: Cotiviti, Snowflake, micro1, Abridge, Rokt).
4. Role-less mail (Hireflix "submitted", micro1, calendar acceptances): nearest earlier invite/assessment at that employer within a date window.
5. Same employer, repeated applications: date window, then interviewer/round continuity (Cotiviti 517 Sept vs 4645 Nov).
6. Normalise employer names (CardioPartners/Cardio Partners, Ember/Ember Fellowship); `employer_aliases` has only 3 rows.
7. Round: increment `interview_round` on new interviewer or "next/second round" wording (mostly null today).

## 4. Data gaps found (ids)

- Own replies ignored/unlinked: 4086, 1917, 1919, 3099, 3117, 3098, 2883, 3879, 3895, 4621, 4631.
- Role-less mail unlinked: micro1 6632, 6467, 6768, 7547, 7665, 7831, 8091; Hireflix 7646 (Rokt), 7648 (CSpring), 8082; calendar 2976 (company parsed as a person).
- Post-interview rejections unlinked: 4294, 4295, 1707, 6927, 2967, 3555, 2056, 7287, 4297, 5861, 3258.
- Likely wrong links: 5882/5884 (Simplex vs RedTeam), 5022 (TCS vs Synchrony), 3107 (Envision → TCS), 3268/3387/3269 (one thread, three states), 2578 vs 2661–2666 (same thread, mixed states).
- Spam linked as applications: 3956, 2868, 5903, 6072, 6200, 6191, 6635.
- Junk employer on application rows: "Harsh Rakesh (RAG work…", "Revi (Harsh x Raashid)".
- Cancellation filed as Rejection: 7214. Assessment reminder in review: 1706.
- Wrong category: should be Interview: 4261, 6258, 8082, micro1/Hireflix/crosschq/Indeed/Yohr invites, Texas Sports Academy 3163/3095/3096/3098/2861, Muro 2860/3139/2845/1262/1270, Cotiviti 5694. Application receipts filed as Interview: Rekluti 1237, Rengo AI 2350, Helsing 8197.
- Needs manual check: Aimpoint 6544/6545/7931/7932, Zello 4034, Menlo 5570, Spherecast 7226/7299–7301, Experis 5778, Eliassen 1291, Thales 2033, Alpha FMC/Criteria 2052/2090/5851/5854.
