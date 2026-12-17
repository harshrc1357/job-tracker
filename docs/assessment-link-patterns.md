# Assessment link patterns

How assessment emails relate to role applications, from a read-only review of the `applications` table
(219 rows with `category = 'Assessment'`, plus assessment-like mail filed under other categories).
Row ids are `applications.id` unless noted; `ja` means `job_applications.id`.

Coverage limits: the ATS slice read bodies only to 300-650 characters, so deadline wording is unverified.
A few rows were judged by subject or thread only (SHL 7849/7864, ModernHire 4383/4638, Crosschq
6289/6593/6798, and 16 own replies). The keyword sweep over non-Assessment categories is noisy, so only
the subject-only matches are listed. `reminder_count` and `reminder_due_at` carry no signal here.

## A. What the email is (event patterns)

| ID | Pattern | Signals | Role named? | Examples |
|---|---|---|---|---|
| A1 | Invite, role in subject | `Complete your assessment for <Role>`, `Next Step: Application Update for <Role>`, `Screening Questions for <Role>`, `Pre-screening test for <Role>`, `Pre-Screening Assessment for <Role>`, `<Co> invited you to (take\|complete) <Test>` | Yes | 6421, 5212, 5621, 2813, 7677, 7266 |
| A2 | Invite, role only in body | HPE/Thales "invited to our screening process" with `joining us as a(n) (.+)`; Intermountain `position (.+) at`; micro1 `Your (.+) Application is Moving Forward`; Terac "paid interview for <Role>"; Workable per-job subject | Body | 2300, 2033, 4429, 6395, 7149 |
| A3 | Invite, employer only | Criteria "Your next step with X", Roblox "Assessments Invitation", SHL "Your assessment invitation", ModernHire "X invites you to complete…", Workday "Tasks Await You", `Your <Co> Job Application for: R<req>`, Breezy "Re: Opportunity at X" | No | 5800, 7849, 4383, 3795, 5087 |
| A4 | Invite, vendor with no employer | PI Behavioral Assessment, Criteria event-ID mails | No employer | 1110, 5021, 4464 |
| A5 | Preparation mail | `What to Expect`, `Getting Started at X`, recruiter pre-announcing a vendor mail ("you will receive an email from noreply@mail.amazon.jobs today") | Sometimes | 6668, 4203, 2411, 1296 |
| A6 | Access code / event ID / login mail | `Assessment Event ID … LPA-XXXX`, `Your login link is ready`, `Your Event ID for CCAT & EPP` | No | 4464, 2792, 4758 |
| A7 | Reminder, same subject | `^Reminder( About)?:?\s+<orig>` | Same as invite | 4807, 7035, 8443, 6289, 7676 |
| A8 | Reminder, different wording | "follow up on your pending assessment", "Reminder: Complete the Next Steps for X", "Still interested?", "extending the deadline", "Application Incomplete \| Action Required" | Rarely | 7984, 5851, 2181, 5386, 7844 |
| A9 | Expiry warning / expired notice | `expire in 24 hours`, `expires in N days`, `Have Expired`, "link expires after 96 hours". The expired notice says "reactivate", so it is not a rejection. | No | 1725, 1756, 1937 |
| A10 | Submission confirmation | `Your Screening for <Role> has been successfully submitted`, `Thanks for taking the <Test>` ("sent your submission to **<Co>**"), `Assessment completed: <Test>`, `Thank you for completing your <Co> Assessment`, `thank you for submitting your video interview`, `AI interview is complete` | Sometimes | 6394, 2189, 8223, 2690, 7648, 5854 |
| A11 | Result / feedback report | `Candidate Feedback Report`, `Your <Co> Assessment Feedback`. Ends the chain; not a rejection. | No | 4639, 8187 |
| A12 | Next-stage video / AI interview | Hireflix `invites you to a video interview`, `AI-Led Interview Invitation from <Co>`, `take 10 minutes to meet with AI Recruiter` | Sometimes | 5985, 7647, 5928, 8038 |
| A13 | Correction / replacement | `Assessment Correction`; the mail names the replacement test | Test name | 7416 |
| A14 | Chain terminators | `<Co> canceled your interview`; rejection after the test (ATS "Update from X", micro1 "results did not…"). 34 rejections follow an earlier assessment mail. | Varies | 7214, 6867, 8256 |
| A15 | Your own reply or forward | Sender is your address, `Re:` subject, `On <date> … wrote:` quote; includes "I have completed the assessment", extension asks, and `Fwd:` relays | Via quote | 8074, 5608, 2666, 272 |
| A16 | Reopening | New invite on an application already marked rejected | Same | 355, 6593 |
| A17 | Duplicate sends | Same minute, same thread, same subject | Same | 6544/6545, 7931/7932 |

Assessment-chain mail also appears outside the Assessment category:
- Verification (ignored): Criteria "Your Event ID…", Turing login link (4758).
- Reminder: Roblox expiry and expired mails (1725, 1756).
- Interview: Ember 1711/1914, Alpha FMC video interview 2364, micro1 "AI interview is complete".
- Applied: Hireflix "thank you for submitting your video interview" (6258, 8082).
- Screening: Ashby "What to Expect" (6668).

## B. How it ties to the role (rules, in priority order)

| Rank | Rule | Notes |
|---|---|---|
| B1 | Same `thread_id` | Covers your replies and duplicates. When `thread_id` is null (Amazon 2661-2665), use stripped subject + employer + time. |
| B2 | Requisition id equals the Applied/rejection id | `JR-\d+`, `R\d{6,}`, `ID: \d+`. Separates the two CarMax roles; would fix Parsons 5575. |
| B3 | Role or test name in subject/body | Strip the test name first (`Coding Assessment`, `Technical Assessment`, "Early Career …"). Extract with `joining us as a(n)`, `interview for the (.+) position`, `position (.+) at`, `Screening for (.+) has been`. |
| B4 | Unique URL or event token | Rokt `interview.rokt.com/<id>` ties 7646, 7676, 7844. HackerRank test links and Criteria event ids work the same way. |
| B5 | Same-send sibling | An Applied mail and an assessment mail from the same employer within about 2 minutes (HPE: 17-40 minutes). Roblox 1294-1296, 6986/6987; Kleiner Perkins 7416/7417. |
| B6 | Nearest earlier unsubmitted invite from the same vendor | Resolves role-less Hireflix, Criteria and PI submissions and reminders (7648 to ja 5388, 8082 to ja 5467). |
| B7 | Employer-only, one open application | Fallback. With several open, use the nearest earlier Applied or invite, never "newest". |
| B8 | Employer from sender or signature | Workday sender prefix, Workable inbound address, YOHR/prointegrate body text ("with micro1"), ClearCompany signature. Never the vendor name. |
| B9 | Otherwise review | LP Analyst (4303, 4304, 4464), Galloway (7922, 7961), micro1 generic nudges. |

Guards: an assessment event never moves the stage backwards; a reminder, expiry or submission mail never
creates an application; an invite creates one only when the sender is an employer or ATS and a role is named.

## C. Do-not-link patterns

| ID | Pattern | Rows |
|---|---|---|
| C1 | micro1 generic nudges ("micro1 interview invite", "AI interview with micro1", "start micro1 interview", "AI interview is complete"): no role, id or link in the body | 6467, 6632, 6757, 6768, 6774, 6775, 7547, 7665, 7831, 8091 |
| C2 | Cold outreach and mass blasts | 24-mag 7408/7415/7871, TELUS 7559, Crossing Hurdles 6499/7628, micro1 outreach 5476, Alignerr newsletter 2843, OpenHired 3980, Pluto 3847 |
| C3 | Template placeholder ("Hi #Name#", moosend unsubscribe link) | 6294, 6499, 8352 |
| C4 | Applied-type mail filed as Assessment | Ashby "Thank you for applying" 7268/7554, Speechify 1054, SmartRecruiters 4975, CVS reply 8058 |
| C5 | Application-completion nudges and tax questionnaires | ADP WOTC 1685/5787, iCIMS "Application Incomplete" (ja 3885), Alpha FMC diversity form |
| C6 | Platform handoffs | SmartRecruiters to micro1: 1705, 1890 |

Applications that look like junk created from these mails: ja 5080, 5082, 3870, 3515, 5432, 4971, 4555, 5461, 109.

## D. Chain structure

- D1. Typical chain: invite, reminder, expiry, submission, then feedback or next stage. Several events can share a thread; one send can be duplicated.
- D2. A two-part assessment in one thread (Ashby with two separate HackerRank mails) belongs to one application.
- D3. A recycled test title (HackerRank "(Clone)") appears under another role, so match thread or token before the test name.
- D4. One assessment can serve several applications (Criteria attaches results to all active applications at the employer).
- D5. Referral relays resend the same role with reminders that reuse the subject (YOHR 7529, 7530, 7881). Key on the role.
- D6. Dual-role invites can share one thread (HPE 6387/6388), so thread alone is not enough there.
- D7. The classifier splits one chain across Assessment, Reminder, Interview, Applied, Screening and Verification. Link by event type, not category.

## E. Known mislinks and unresolved rows

- Wrong role: Parsons 5575 (should be ja 4602); HPE 6387 on ja 4929; micro1 6649 on ja 120 (a different role, feedback 6927 belongs with it); Kleiner Perkins 7416 (should be ja 5360).
- Split chains: Amazon ja 1275/1402 into 1282; Rokt ja 4865 into 4694; Emberline (five ids); CSBio ja 4717 vs 4650; Speechify ja 383 vs 236; HPE unnamed Applied plus invite; Kleiner Perkins ja 5290/5292/5360/5361; Snowflake ja 774/775/5062; Texas Sports Academy ja 3 vs 917; QuilrAI ja 4556.
- Resolvable review or ignored rows: 1095 to ja 189, 1937 to ja 774, 2975 and 2883 to ja 17, 2578 to ja 1282, 7646/7676/7844 to ja 5467, 7648 to ja 5388, 8082 to ja 5467, 4758 (Turing, should be Assessment).
- Vendor stored as employer: 1110, 5021 (Predictive Index).
- Roblox review rows: 1294, 1706, 1725, 1756, 2181, 6986.
