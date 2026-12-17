# Assessments: counting and linking

How the app turns assessment emails into assessments, ties each one to its Application, and counts
them. It is built on the patterns in [assessment-link-patterns.md](assessment-link-patterns.md); the
ids below (A7, B4, C1...) point there.

## The problem

The Inbox's Assessment card counted **emails**: 219 at the time of writing. Those 219 emails sit in
185 Gmail threads on 116 Applications. An invite, two reminders, an expiry warning and a submission
are one test, so the email count overstated the number of assessments by about half. The linker also
treated every assessment email alike. A role-less "Reminder: your assessment expires tomorrow" from a
test platform either went to Review or created a new Application. A vendor's reminder after a
rejection reopened the Application.

## What counts as an assessment

**One test the owner was asked to take.** Every email about that test belongs to it: the invite,
preparation and access mails, reminders, expiry notices, the submission confirmation and the result.
A one-way video or AI interview is an interview, not an assessment, even when a test platform
(Hireflix, HireVue, micro1...) sends it: its interview event outranks its category and its sender
(src/lib/interview). It is counted on the Interview card.

Not assessments, so never counted:
- mass mail, placeholder templates and role-less nudges (C1-C3);
- receipts that only preview a later test (C4);
- application-form and tax/EEO nudges (C5).

## Design

```
email (stored by sync)
  │
  ├─ signal.ts      what step of an assessment is this?  event, vendor, test name, role in body,
  │                 requisition ids, test link / event id, base subject, broadcast?
  │
  ├─ kindOf.ts      Assessment mail that is not a test → applied / reminder / marketing (C1-C5)
  │                 any mail with an interview event → that interview kind (src/lib/interview)
  │                 test-platform mail filed as Applied / Interview / Reminder → assessment (D7)
  │
  ├─ group.ts       AssessmentBook: puts each email on one assessment (rules B1-B7), keeps its
  │                 status: pending → expired → submitted → completed / cancelled
  │
  ├─ linking.ts     the Linker's decision, corrected by the assessment the email joins
  │                 (planLinks.ts calls it for every assessment email, new or historical)
  │
  └─ store.ts       loads chain emails; counts for the Inbox card
```

**Assessments are derived, never stored.** They are rebuilt from the emails each time they are
needed: when the linker runs, and when the Inbox renders. So:
- the count cannot drift from the inbox;
- a rule fixed later corrects old mail as well as new;
- there is no migration and no new table.

The full chain is a few hundred emails, so the rebuild costs milliseconds. If it ever grows large, an
`assessment_key` column on `applications` can cache the placement without changing the design.

### 1. Reading the step (`src/lib/assessment/signal.ts`)

| Field | How |
|---|---|
| event | First matching rule, most specific first: cancelled, correction, submitted, expired, expiring, reminder, result, access, prep, next_stage. Subject first, then a few body fallbacks. An Assessment email that matches nothing is an invite. |
| vendor | Sender domain, else a link in the body, from the `VENDORS` table (HackerRank, Criteria, SHL, Hireflix, micro1, ...). Pure test platforms are also carriers in `normalize.ts`, so one is never stored as the employer (B8). |
| roleHint | "assessment for <Role>", "Screening for <Role> has been", "joining us as a <Role>", "position <Role> at", ... then `usableRole`, so a test's own name is never taken for a role (B3). |
| reqIds | `JR-123`, `R0123456`, `REQ-77`, `Job ID: 1234` (B2). |
| tokens | Test-platform or `/test/`, `/invite/`, `/interview/` links with an id segment, and printed event ids (B4). Quoted replies are cut off first (A15). |
| baseSubject | Subject without Re:/Fwd:/Reminder: prefixes (A7, and B1 when the thread id is missing). |
| broadcast | Placeholders, pay-rate or sign-up blasts, and role-less marketplace nudges (C1-C3). |

Mail outside the Assessment category enters the chain only when a test platform sent it, or when it
is a Reminder that names the test itself ("Your Assessments Expire in 24 hours"). Job titles carry
"Test" and "Evaluation" too ("AI Test Engineer"), and those receipts stay Applied.

### 2. Grouping (`src/lib/assessment/group.ts`)

Emails are taken in time order. Each goes to the first assessment a rule finds:

| Rule | Joins when | Certain? |
|---|---|---|
| thread | same Gmail thread, unless the email names a different role (D6) | yes |
| token | same test link or event id | yes |
| requisition | same requisition id at the same employer | yes |
| same-subject | same base subject, same employer and vendor, within 45 days | no |
| role | same employer and role (similarity ≥ 0.8), within 45 days | no |
| application | the email is already linked to an Application with one open assessment | yes |
| vendor-nearest | a follow-up from a vendor: that vendor's latest open test (B6) | no |
| employer-only | a follow-up naming only the employer, which has one open test (B7) | no |

When no rule matches:
- An invite or prep mail starts a new assessment if it names an employer, a
  role, an Application or a link.
- A reminder or submission whose invite never arrived also starts one (`inviteMissing`), but only if
  it names the employer plus a role, link or requisition id.
- Anything else is an orphan and goes to Review.

Other behaviour:
- A new invite on an assessment that is already over starts the next one (D2, A12). A resend within
  15 minutes counts as the same send (A17).
- Status only moves forward: a late reminder never undoes a submission. A reminder after an expiry
  reopens the test, because vendors reactivate tests (A9).
- Your own replies join their thread but change no status.

Application of an assessment, in order:
1. any of its emails' links;
2. otherwise, the open Application at its employer whose role matches;
3. otherwise, the one whose Applied mail arrived within 2 hours before the invite (B5);
4. otherwise, the only open one.

### 3. Linking (`src/lib/assessment/linking.ts`, called from `planLinks`)

1. **The conversation decides first.** An email whose thread already belongs to an Application stays
   there.
2. **Follow the assessment.** If the email joins an assessment that has an Application:
   - a certain join (thread, link, requisition) overrides a weaker guess by `decideLink`;
   - a weak join (same vendor, employer only) fills in only where `decideLink` would have asked or
     created. Weak joins are flagged for a glance.
3. **Guards.**
   - A reminder, expiry, submission or result never creates an Application. With no invite to
     follow, it goes to Review.
   - An invite creates an Application only when it names a role, read from the body if extraction
     missed it.
   - Only a new invite reopens a rejected Application; a late vendor reminder does not. The same
     rule applies in `rebuild` (`nextState`'s `reopens` flag).

The live sync loads the linked chain emails from the 120 days before the batch, so a reminder that
arrives weeks later still finds its invite. It does this only when the batch holds assessment mail.

### 4. The count (Inbox card)

The card's big number is **distinct assessments**. The line under it shows how many are pending,
plus the raw email count; hovering shows submitted, expired, and not yet tied to an Application.
- **Pending** means invited and not done; a test whose Application was rejected is not pending.
- If the count cannot be computed, the card falls back to the email count, labelled "Assessment
  emails".

The Pipeline's Assessment chip is unchanged. It counts Applications at that stage, which is a
different question.

### 5. For the Pipeline (later)

`groupAssessments(chain, apps)` returns each assessment with its ordered `events` (email id, step,
time, and the rule that placed it), its threads, status and Application. That is the timeline a
Pipeline card needs: one row per test, each with its emails and the reason each email is there.

## New and unseen mail

The rules key on the shape of the mail, never on one employer:
- a "Reminder:" prefix;
- a test platform's domain;
- "has been submitted";
- a link with an id in it;
- a role after "assessment for".

A new employer that uses a known vendor or the same wording is read the same way. When nothing
identifies the test, the email goes to Review instead of being guessed onto an Application, and
the answer there becomes a link that later mail can follow by thread.

Ways to extend it:
- **New vendor:** add a line to `VENDORS` in `signal.ts`. If it never employs anyone, also add it
  to the carrier list in `normalize.ts`.
- **New wording for a step:** add it to `EVENT_RULES`, with a test in `signal.test.ts`.
- **Mail from the real inbox:** check new rules against the stored mail with
  `npm run assessment:relink` (dry run).

A possible next step, not built: ask the classifier for the step ("invite", "reminder",
"submitted", ...) as a fifth extracted fact. The deterministic rules would then act as the check on
it instead of the only reader.

## Correcting the stored mail

```bash
npm run assessment:relink
```

The dry run prints:
- the counts and how many emails each rule placed;
- the unlinked emails it would link;
- the mass mail it would unlink;
- the Applications whose stage it would rebuild;
- linked emails whose assessment points at a different Application. These are listed only:
  moving a linked email is the owner's call.

```bash
npm run assessment:relink -- --apply
```

`--apply` writes it, one transaction per change. Hand-set stages are kept. Back up the database
first.

## Checked against the real inbox

The 219 Assessment emails were read with the subject rules in SQL. That surfaced the fixes now in
the code:
- pay-rate blasts;
- "Submission Confirmation" and "You've Completed" read as submissions;
- "Follow-up questions" read as an invite, not a reminder;
- job titles containing "Test";
- behavioural surveys kept as tests.

There are 20 "thank you for applying" mails filed as Assessment. By a SQL approximation of the
body rules, 12 stay assessments because their body hands over a test or a behavioural survey. The
other 8 become Applied or Reminder, as the classifier's own rules define them: a resume upload, a
WOTC form, an application preview, an AI career-agent call. Two of the 12 (the KP Fellow receipts,
C4 in the catalog) still read as tests, because their body says "complete" next to the test. The dry
run will show whether that matters.
The grouping and linking ran only in tests (unit tests and PGlite), not over the full inbox: this
environment cannot reach the database directly. The dry run above is that check.
