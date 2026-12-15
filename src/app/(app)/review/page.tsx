import { asc, eq, isNull } from "drizzle-orm";
import { db, isDbConfigured } from "@/db/client";
import { applications, jobApplications, reviewItems } from "@/db/schema";
import { shortDate } from "@/lib/format";
import { loadAppRows } from "@/lib/link/actions";
import { loadEmployerAliases } from "@/lib/link/store";
import { loadDuplicateSuggestions, type DuplicateCard } from "@/lib/link/duplicates";
import { hasUsableEmployer, sameEmployer } from "@/lib/link/normalize";
import { reviewChoices } from "@/lib/link/reviewChoices";
import { Notice } from "../Notice";
import { TabNav } from "../TabNav";
import { loadShellCounts } from "../shell";
import { dismissDuplicateAction, mergeDuplicateAction, resolveReviewAction } from "../actions";

type Candidate = { applicationId: number; score: number };

// Sequential on purpose: the pooled connection allows one query at a time.
async function loadReview() {
  await loadEmployerAliases(db);
  const items = await db
    .select({
      id: reviewItems.id, evidence: reviewItems.evidence, confidence: reviewItems.confidence, candidates: reviewItems.candidates,
      subject: applications.subject, company: applications.company, employer: applications.employer, role: applications.role,
      fromEmail: applications.fromEmail, receivedAt: applications.receivedAt,
    })
    .from(reviewItems)
    .innerJoin(applications, eq(applications.id, reviewItems.emailId))
    .where(isNull(reviewItems.resolvedAt))
    .orderBy(asc(applications.receivedAt));
  const apps = new Map((await db.select().from(jobApplications)).map((a) => [a.id, a]));
  const rows = await loadAppRows(db);
  const duplicates = await loadDuplicateSuggestions(db);
  return { items, apps, rows, duplicates };
}

export default async function ReviewPage() {
  if (!isDbConfigured) return <Notice>DATABASE_URL isn&apos;t set yet.</Notice>;
  let loaded: Awaited<ReturnType<typeof loadReview>>;
  try {
    loaded = await loadReview();
  } catch {
    return <Notice>Couldn&apos;t reach the database. Check DATABASE_URL.</Notice>;
  }
  const { items, apps, rows, duplicates } = loaded;
  const shell = await loadShellCounts(db, rows);

  return (
    <>
      <TabNav counts={shell} />
      <p className="dim" style={{ marginBottom: 16 }}>
        Only emails the linker would not decide. When it is unsure it splits rather than merges, so a wrong guess is two applications, never a live interview hidden behind another role&apos;s rejection.
      </p>
      {duplicates.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <h2 style={{ fontSize: 16, marginBottom: 8 }}>Possible duplicate cards ({duplicates.length})</h2>
          <p className="dim" style={{ marginBottom: 12 }}>
            Two cards that look like one application. Merge moves every email of the second into the first and replays them, so its stage stays right. Nothing merges unless you say so.
          </p>
          <div className="review-list">
            {duplicates.map((d) => (
              <div key={`${d.keep.id}-${d.fold.id}`} className="review-card">
                <h3>{d.keep.employer}</h3>
                <div className="dim" style={{ fontSize: 13 }}>
                  Keep: <DuplicateLine card={d.keep} />
                  <br />
                  Fold in: <DuplicateLine card={d.fold} />
                </div>
                <div className="why">{d.reason}</div>
                <div className="choices">
                  <form action={mergeDuplicateAction}>
                    <input type="hidden" name="keepId" value={d.keep.id} />
                    <input type="hidden" name="foldId" value={d.fold.id} />
                    <button className="btn primary" type="submit">Merge</button>
                  </form>
                  <form action={dismissDuplicateAction}>
                    <input type="hidden" name="keepId" value={d.keep.id} />
                    <input type="hidden" name="foldId" value={d.fold.id} />
                    <button className="btn" type="submit">Not the same</button>
                  </form>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {items.length === 0 ? (
        <Notice>Nothing to review.</Notice>
      ) : (
        <div className="review-list">
          {items.map((it) => {
            const employerKnown = hasUsableEmployer(it.employer);
            const openAtEmployer = employerKnown
              ? [...apps.values()].filter((a) => a.status === "open" && sameEmployer(a.employer, it.employer)).map((a) => ({ id: a.id, lastActivityAt: a.lastActivityAt }))
              : [];
            const candidates = (it.candidates as Candidate[]).filter((c) => apps.has(c.applicationId));
            const choices = reviewChoices(candidates, openAtEmployer, employerKnown);
            return (
              <div key={it.id} className="review-card">
                <h3>“{it.subject ?? "(no subject)"}” — {shortDate(it.receivedAt)}</h3>
                <div className="dim" style={{ fontSize: 13 }}>
                  {it.company}{it.role ? ` · ${it.role}` : ""} · {it.fromEmail ?? "unknown sender"}
                </div>
                <div className="why">{it.evidence} · confidence {it.confidence.toFixed(2)}</div>
                <div className="choices">
                  {choices.attach.map((id) => {
                    const a = apps.get(id)!;
                    return (
                      <form key={id} action={resolveReviewAction}>
                        <input type="hidden" name="itemId" value={it.id} />
                        <input type="hidden" name="choice" value="attach" />
                        <input type="hidden" name="applicationId" value={id} />
                        <button className={`btn ${choices.recommended === id ? "primary" : ""}`} type="submit">
                          {a.employer} · {a.role ?? "role not stated"} · {a.stage}
                        </button>
                      </form>
                    );
                  })}
                  <form action={resolveReviewAction}>
                    <input type="hidden" name="itemId" value={it.id} />
                    <input type="hidden" name="choice" value="new" />
                    <button className={`btn ${choices.recommended === "new" ? "primary" : ""}`} type="submit">New application</button>
                  </form>
                  <form action={resolveReviewAction}>
                    <input type="hidden" name="itemId" value={it.id} />
                    <input type="hidden" name="choice" value="ignore" />
                    <button className="btn" type="submit">Not a job email</button>
                  </form>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function DuplicateLine({ card }: { card: DuplicateCard }) {
  return (
    <a href={`/applications/${card.id}`}>
      {card.role ?? "(no role)"} · {card.status === "rejected" ? "Rejected" : card.stage} · since {shortDate(card.firstSeenAt)}
    </a>
  );
}
