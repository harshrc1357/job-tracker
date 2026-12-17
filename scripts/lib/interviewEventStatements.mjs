// SQL for the interview-event column (applications.interview_event in src/db/schema.ts). Kept
// apart from the runner so a test can apply exactly these statements. Additive and idempotent.
export const STATEMENTS = [
  `ALTER TABLE applications ADD COLUMN IF NOT EXISTS interview_event text`,
  `CREATE INDEX IF NOT EXISTS applications_interview_event_idx ON applications (interview_event) WHERE interview_event IS NOT NULL`,
];
