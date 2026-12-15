import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  claimSyncSlot: vi.fn(),
  getGmailClient: vi.fn(),
  send: vi.fn(),
  linkPendingEmails: vi.fn(),
  retryReviewedRejections: vi.fn(),
  reviewInputsChangedSince: vi.fn(),
}));

vi.mock("@/lib/syncClaim", () => ({ claimSyncSlot: mocks.claimSyncSlot }));
// Most runs here stop at the Gmail call: enough to see whether the sync started at all.
vi.mock("@/lib/gmail", () => ({ getGmailClient: mocks.getGmailClient }));
vi.mock("@/lib/llm/dailyUsage", () => ({
  loadDailyUsage: vi.fn(async () => ({})),
  ownerDayKey: () => "2026-10-23",
  recordDailyUsage: vi.fn(async () => {}),
}));
vi.mock("@/lib/llm/runtime", () => ({
  getQuota: () => ({ deltas: () => ({}), clearDeltas: () => {} }),
  setQuota: vi.fn(),
}));
vi.mock("@/lib/telegram", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/telegram")>()),
  sendTelegramMessage: mocks.send,
  trySendTelegramMessage: mocks.send,
}));
// Reads of stored and ignored message ids find nothing.
vi.mock("@/db/client", () => ({ db: { select: () => ({ from: async () => [] }) } }));
vi.mock("@/lib/link/store", () => ({ linkPendingEmails: mocks.linkPendingEmails }));
vi.mock("@/lib/link/retry", () => ({
  retryReviewedRejections: mocks.retryReviewedRejections,
  reviewInputsChangedSince: mocks.reviewInputsChangedSince,
}));
vi.mock("@/lib/sync/reminders", () => ({ runReminderPass: vi.fn(async () => {}) }));

import { GET, HEAD } from "./route";

const SECRET = "cron-secret-for-tests";

function request(isTrusted: boolean) {
  return new NextRequest("http://localhost:3000/api/sync", {
    headers: isTrusted ? { authorization: `Bearer ${SECRET}` } : {},
  });
}

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  mocks.getGmailClient.mockRejectedValue(new Error("stop here"));
});

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.CRON_SECRET;
});

describe("GET /api/sync when the claim row cannot be written", () => {
  test("a caller without the secret gets {ok:true} and no run, so a flood cannot bypass the throttle", async () => {
    mocks.claimSyncSlot.mockResolvedValue({ claimed: false, reason: "error", message: "pooler full" });

    const response = await GET(request(false));

    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.getGmailClient).not.toHaveBeenCalled();
  });

  test("the cron, which holds the secret, still runs the sync", async () => {
    mocks.claimSyncSlot.mockResolvedValue({ claimed: false, reason: "error", message: "pooler full" });

    await GET(request(true));

    expect(mocks.getGmailClient).toHaveBeenCalledOnce();
  });
});

describe("HEAD /api/sync", () => {
  test("answers without starting a sync or touching the database", async () => {
    const response = await HEAD();

    expect(response.status).toBe(200);
    expect(mocks.claimSyncSlot).not.toHaveBeenCalled();
  });
});

describe("the Telegram alert", () => {
  test("clips each error line, so one long error cannot push the alert over Telegram's limit", async () => {
    mocks.claimSyncSlot.mockResolvedValue({ claimed: true });
    mocks.getGmailClient.mockRejectedValue(new Error("x".repeat(10_000)));

    await GET(request(true));

    const alert = mocks.send.mock.calls[0][0] as string;
    expect(alert.length).toBeLessThan(4096);
  });
});

// Each retry of the rejections waiting in Review reads every Application, so a run that
// changed nothing skips it. These runs list no new mail and get as far as the retry.
describe("when a sync retries the rejections waiting in Review", () => {
  const atMinute = (minute: number) => new Date(Date.UTC(2026, 11, 15, 14, minute, 0));

  async function syncAt(minute: number, { linked = 0, inputsChanged = false } = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(atMinute(minute));
    mocks.claimSyncSlot.mockResolvedValue({ claimed: true });
    mocks.getGmailClient.mockResolvedValue({
      users: { messages: { list: async () => ({ data: { messages: [] } }) } },
    });
    mocks.linkPendingEmails.mockResolvedValue({ processed: linked, created: 0, attached: linked, review: 0 });
    mocks.reviewInputsChangedSince.mockResolvedValue(inputsChanged);
    mocks.retryReviewedRejections.mockResolvedValue({ linked: 0 });
    return (await GET(request(true))).json();
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  test("an idle run in the middle of the hour skips it", async () => {
    const body = await syncAt(30);

    expect(body.ok).toBe(true);
    expect(mocks.retryReviewedRejections).not.toHaveBeenCalled();
    // It asked about corrections and aliases from the last 15 minutes, the last 3 runs.
    expect(mocks.reviewInputsChangedSince).toHaveBeenCalledWith(expect.anything(), atMinute(15));
  });

  test("a run that linked mail retries, without asking about corrections", async () => {
    await syncAt(30, { linked: 2 });

    expect(mocks.retryReviewedRejections).toHaveBeenCalledOnce();
    expect(mocks.reviewInputsChangedSince).not.toHaveBeenCalled();
  });

  test("a correction or a saved alias in the last 15 minutes makes it retry", async () => {
    await syncAt(30, { inputsChanged: true });

    expect(mocks.retryReviewedRejections).toHaveBeenCalledOnce();
  });

  test.each([0, 9])("an idle run at minute %i retries anyway, once an hour", async (minute) => {
    await syncAt(minute);

    expect(mocks.retryReviewedRejections).toHaveBeenCalledOnce();
  });

  test("an idle run at minute 10 does not", async () => {
    await syncAt(10);

    expect(mocks.retryReviewedRejections).not.toHaveBeenCalled();
  });

  test("it retries the last 30 days, 500 at most", async () => {
    await syncAt(0);

    expect(mocks.retryReviewedRejections).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ since: new Date(atMinute(0).getTime() - 30 * 86_400_000), limit: 500 })
    );
  });

  test("a failed check is reported and does not fail the sync", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(atMinute(30));
    mocks.claimSyncSlot.mockResolvedValue({ claimed: true });
    mocks.getGmailClient.mockResolvedValue({
      users: { messages: { list: async () => ({ data: { messages: [] } }) } },
    });
    mocks.linkPendingEmails.mockResolvedValue({ processed: 0, created: 0, attached: 0, review: 0 });
    mocks.reviewInputsChangedSince.mockRejectedValue(new Error("connection lost"));

    const response = await GET(request(true));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.errors).toEqual(["relink: connection lost"]);
    expect(mocks.retryReviewedRejections).not.toHaveBeenCalled();
  });
});
