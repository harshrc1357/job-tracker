# Glossary

**Email** — one Gmail message that survived the prefilter and classifier. Stored as a row in the table named `applications` (a legacy misnomer; renaming it is a wide refactor left for later). Each Email points at its Application through `job_application_id`.

**Application** — stored in `job_applications`. One attempt to get one **Role** at one **Employer**, from the Applied email onward. The unit shown on Pipeline, Applications and Detail. An Application owns many Emails. _Avoid:_ "job", "card" (a card is only how Pipeline draws an Application).

**Employer** — the real company hiring (Alderwood), never the ATS and never a guess from the sender's name. One exception: mail from a staffing agency's recruiter (Sutton Systems) has the agency as its Employer, because the client is not always named and is never matched to the agency. Identified by a canonical name plus an alias list (HPE = Hewlett Packard Enterprise). Your own aliases for real companies live in the `employer_aliases` table, not in the code. _Avoid:_ "company" when the sender could be meant.

**Via** — the ATS or job board an Email travelled through (icims, greenhouse, LinkedIn). Metadata only; never decides the Employer.

**Role** — the job title plus any term/cohort that distinguishes openings (Spring 2027 vs Summer 2026). Normalised for comparison.

**Thread** — a Gmail threadId. ATS replies stay in-thread, so a known Thread is the strongest link.

**Stage** — Applied → Screening / Assessment → Interview (rounds) → Offer; Rejected is terminal.

**Link** — the decision that attaches an Email to an Application, with a **Confidence** 0–1 and the evidence used.

**Linker** — the module that produces a Link. Ladder: Thread → Employer + Role → Employer only (one open Application) → ask.

**Review item** — an Email the Linker would not decide (confidence < 0.70). Resolved by one tap. A rejection in Review is retried on every sync for 30 days, and links by itself once its Application, a saved alias or a merge makes the match clear.

**Split / Merge / Detach** — user overrides on an Application. Every override is stored as a labelled example.

**Split bias** — when unsure the Linker creates/keeps separate Applications rather than merging. A wrong merge hides a live interview; a wrong split is two Applications.

**Progressed** — an Application with any Email past Applied. Only Progressed Applications appear on Pipeline.

**Ghosted** — an open (not Rejected) Application, at any Stage, with no Email for 30+ days. Derived from the last activity on every read and never stored, so a new Email clears it. A badge on Pipeline cards and a filter on Applications. Never deleted.

**Archived** — a Progressed Application that is Rejected, or still open with no Email for 45+ days. On Pipeline it sits in a collapsed "Archived" dropdown below the live cards, and is never deleted. Derived from the last activity on every read, like Ghosted, so a new Email brings it back to the live cards. Ghosted starts earlier (30 days) and only adds a badge; the 45th quiet day is what moves a card. The Closed chip still lists the Rejected ones up front.

**Screening** — a recruiter's introduction, phone or video screen invite, or request for your availability. An Email category and the Stage after Applied. An in-house recruiter's personal cold outreach counts as Screening. Gets Telegram messages like Interview, Assessment and Offer.

**Staffing/recruiter** — an Email category (the label is exact) for a staffing agency recruiter sending position details or a job description and asking you to apply. Stored and shown in the Inbox, with the agency as the Employer. Never an Application on its own, never a Review item, never a Telegram message; it joins an Application only when its Thread later becomes a Screening, Assessment, Interview or Offer.

**Interview event** — what one Email says happened to an interview: invite, scheduled, rescheduled, cancelled, reminder, completed, next_round, followup (your own mail), rejected (after interviewing), outline, no_show. Stored per Email in `interview_event` ("none" when it is not about an interview; null only before it was looked at). Extracted by the classifier at sync time, with rules in `src/lib/interview/events.ts` as the fallback and for mail stored earlier. It outranks the category: an AI interview filed as Assessment moves the Application to Interview, a cancellation filed as Rejection closes nothing, a receipt filed as Interview counts as Applied.

**Round** — one interview: every Email about it (invitation, booking, calendar acceptance, reminders, reschedules, thank-you, completion). Built by `interviewTimeline` (`src/lib/interview/timeline.ts`), the one place interviews are counted. Two bookings for different times are two Rounds; the same time twice is one; a new invitation after a booked time has passed is the next Round. Cancelled and missed Rounds are not counted. The Application's round number and the Inbox's Interviews figure both come from it. _Avoid:_ counting Interview emails.

**Re-application window** — 90 days. A new Applied email for the same Employer + Role inside it attaches to the existing Application; after it, it starts a new one.
