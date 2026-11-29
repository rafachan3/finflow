import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyResultV2,
} from "aws-lambda";

vi.mock("../src/config.js", () => ({
  getConfig: vi.fn(),
}));
vi.mock("../src/db.js", () => ({
  confirmIngestion: vi.fn(),
  getIngestion: vi.fn(),
  findSharingIngestion: vi.fn(),
  discardIngestion: vi.fn(),
  insertPendingIngestions: vi.fn(),
  loadTaxonomy: vi.fn(),
  findAwaitingIngestion: vi.fn(),
  setIngestionAwaitingDate: vi.fn(),
  applyIngestionDate: vi.fn(),
  setIngestionAwaitingEdit: vi.fn(),
  applyIngestionEdit: vi.fn(),
  restoreIngestionPending: vi.fn(),
  findDuplicates: vi.fn(),
  findFrequentMerchant: vi.fn(),
  oldestTransactionDate: vi.fn(),
  addMerchant: vi.fn(),
  findMentions: vi.fn(),
  takeStaleUtilityTopics: vi.fn(async () => []),
}));
vi.mock("../src/gemini.js", () => ({
  extractFromText: vi.fn(),
  extractFromPhoto: vi.fn(),
  extractFromVoice: vi.fn(),
  patchExtraction: vi.fn(),
  geminiDeadline: { at: Number.POSITIVE_INFINITY },
  geminiAttempts: [],
}));
vi.mock("../src/telegram.js", async (importActual) => ({
  topicThread: (await importActual<typeof import("../src/telegram.js")>()).topicThread,
  savedCardKeyboard: (await importActual<typeof import("../src/telegram.js")>()).savedCardKeyboard,
  // card.ts escapes with esc from this module, and sendCard falls back on a real TelegramError.
  esc: (await importActual<typeof import("../src/telegram.js")>()).esc,
  TelegramError: (await importActual<typeof import("../src/telegram.js")>()).TelegramError,
  REACTION_TIMEOUT_MS: (await importActual<typeof import("../src/telegram.js")>()).REACTION_TIMEOUT_MS,
  editForumTopic: vi.fn(),
  answerCallbackQuery: vi.fn(),
  reviewKeyboard: vi.fn((id: string) => ({ confirm: id })),
  waitingKeyboard: vi.fn((id: string) => ({ waiting: id })),
  sendMessage: vi.fn(),
  sendRichMessage: vi.fn(),
  editMessageReplyMarkup: vi.fn(),
  editMessageText: vi.fn(),
  editRichMessage: vi.fn(),
  setMessageReaction: vi.fn(),
  downloadTelegramFile: vi.fn(),
  largestPhotoFileId: vi.fn(() => "file-big"),
  voiceFileId: vi.fn(() => "voice-id"),
}));
vi.mock("../src/s3.js", () => ({
  putReceipt: vi.fn(),
}));
vi.mock("../src/recurring-card.js", () => ({
  cardSeries: vi.fn(async () => null),
}));

import { getConfig } from "../src/config.js";
import { cardSeries } from "../src/recurring-card.js";
import {
  addMerchant,
  applyIngestionDate,
  applyIngestionEdit,
  findMentions,
  findAwaitingIngestion,
  findDuplicates,
  findFrequentMerchant,
  oldestTransactionDate,
  insertPendingIngestions,
  loadTaxonomy,
  restoreIngestionPending,
  setIngestionAwaitingDate,
  setIngestionAwaitingEdit,
} from "../src/db.js";
import {
  extractFromPhoto,
  extractFromText,
  extractFromVoice,
  geminiAttempts,
  patchExtraction,
} from "../src/gemini.js";
import {
  answerCallbackQuery,
  downloadTelegramFile,
  editForumTopic,
  editMessageReplyMarkup,
  reviewKeyboard,
  sendMessage,
  sendRichMessage,
  setMessageReaction,
  voiceFileId,
  waitingKeyboard,
} from "../src/telegram.js";
import { putReceipt } from "../src/s3.js";
import { handler } from "../src/handler.js";
import type { Extraction, TaxonomySnapshot } from "../src/extraction.js";

const taxonomy: TaxonomySnapshot = {
  subcategories: [
    {
      category: "Food and drink",
      name: "Takeout / Quick Service",
      default_bucket: "wants",
    },
  ],
  itemTypes: [{ category: "Food and drink", name: "Meals & Prepared Food" }],
  venues: ["Fast Food"],
  channels: [],
  tags: ["Social"],
  fundingSources: ["self"],
  merchants: ["Chipotle"],
  merchantAliases: {},
  incomeSources: [],
  accounts: [],
};

const extraction: Extraction = {
  type: "expense",
  amount: "12.50",
  currency: "CAD",
  date: "2026-08-17",
  description: "chipotle lunch",
  merchant: "Chipotle",
  venue: "Fast Food",
  tags: ["Social"],
  funded_by: "self",
  is_recurring: false,
  income_source: null,
  to_account: null,
  items: [
    {
      description: "burrito",
      amount: "12.50",
      category: "Food and drink",
      subcategory: "Takeout / Quick Service",
      item_type: "Meals & Prepared Food",
      bucket: "wants",
      bucket_why: "takeout",
    },
  ],
  confidence: 0.9,
};

function event(body: unknown, secret = "s"): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: "/",
    rawQueryString: "",
    headers: { "x-telegram-bot-api-secret-token": secret },
    requestContext: {} as APIGatewayProxyEventV2["requestContext"],
    isBase64Encoded: false,
    body: JSON.stringify(body),
  };
}

beforeEach(() => {
  vi.mocked(getConfig).mockResolvedValue({
    botToken: "t",
    webhookSecret: "s",
    allowedChatIds: new Set([1]),
    databaseUrl: "postgres://x",
    geminiApiKey: "g",
    bucketRules: "Takeout is wants.",
    receiptsBucket: "finflow-receipts-test",
  });
  vi.mocked(loadTaxonomy).mockResolvedValue(taxonomy);
  vi.mocked(extractFromText).mockResolvedValue([extraction]);
  vi.mocked(extractFromPhoto).mockResolvedValue([extraction]);
  vi.mocked(extractFromVoice).mockResolvedValue([extraction]);
  vi.mocked(insertPendingIngestions).mockResolvedValue([{ id: "ing-1" }]);
  vi.mocked(findAwaitingIngestion).mockResolvedValue(null);
  vi.mocked(findDuplicates).mockResolvedValue([]);
  vi.mocked(findFrequentMerchant).mockResolvedValue(null);
  vi.mocked(oldestTransactionDate).mockResolvedValue(null);
  vi.mocked(downloadTelegramFile).mockResolvedValue({
    bytes: Buffer.from([0xff, 0xd8, 0xff]),
    mimeType: "image/jpeg",
  });
  vi.mocked(putReceipt).mockResolvedValue(
    "photo/2026-10/11111111-1111-1111-1111-111111111111.jpg",
  );
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

async function bodyOf(
  result: APIGatewayProxyResultV2,
): Promise<{ statusCode: number; body?: string }> {
  if (typeof result === "string") return { statusCode: 200, body: result };
  return { statusCode: result.statusCode ?? 200, body: result.body };
}

describe("handler", () => {
  it("rejects a bad webhook secret", async () => {
    const res = await bodyOf(
      await handler(event({ update_id: 1, message: { chat: { id: 1 }, text: "hi" } }, "nope")),
    );
    expect(res.statusCode).toBe(401);
  });

  it("previews a valid extraction with Confirm buttons and persists pending", async () => {
    await handler(
      event({
        update_id: 9,
        message: { chat: { id: 1 }, text: "12.50 lunch chipotle" },
      }),
    );

    expect(extractFromText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "12.50 lunch chipotle",
        apiKey: "g",
        bucketRules: "Takeout is wants.",
      }),
    );
    expect(insertPendingIngestions).toHaveBeenCalledWith([
      expect.objectContaining({
        telegramUpdateId: 9,
        eventIndex: 0,
        extraction: expect.objectContaining({
          date: "2026-08-17",
          date_source: "stated",
        }),
      }),
    ]);
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("✓ categories"),
      { confirm: "ing-1" }, { thread: undefined },
    );
    expect(String(vi.mocked(sendRichMessage).mock.calls[0][2]).match(/<h3>(.*?)<\/h3>/)![1]).not.toMatch(/of 1\)/);
  });

  it("adds a likely duplicate to a saved card's checks and keeps Confirm", async () => {
    vi.mocked(findDuplicates).mockResolvedValue([
      { rule: "amount", status: "saved", date: "2026-08-16", amount: "12.50", description: "lunch" },
    ]);

    await handler(event({ update_id: 30, message: { chat: { id: 1 }, text: "12.50 lunch" } }));

    expect(findDuplicates).toHaveBeenCalledWith("ing-1");
    const text = String(vi.mocked(sendRichMessage).mock.calls[0][2]);
    expect(text).toContain('! Possible duplicate: CAD 12.50 on 2026-08-16, "lunch" (saved)');
    expect(text).toContain("✓ categories");
    expect(reviewKeyboard).toHaveBeenCalledWith("ing-1", { confirm: true, inTopic: false });
  });

  it("sends a saved card without the series when matching fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(cardSeries).mockRejectedValueOnce(new Error("db down"));

    await handler(event({ update_id: 37, message: { chat: { id: 1 }, text: "12.50 lunch" } }));

    expect(error).toHaveBeenCalledWith("recurring match error", expect.any(Error));
    const text = String(vi.mocked(sendRichMessage).mock.calls[0][2]);
    expect(text).toContain("not recurring");
    expect(text).toContain("✓ categories");
    expect(reviewKeyboard).toHaveBeenCalledWith("ing-1", { confirm: true, series: undefined, inTopic: false });
    error.mockRestore();
  });

  it("sends a saved card without the warning when the duplicate check fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(findDuplicates).mockRejectedValue(new Error("db down"));

    await handler(event({ update_id: 31, message: { chat: { id: 1 }, text: "12.50 lunch" } }));

    expect(error).toHaveBeenCalledWith("duplicate check error", expect.any(Error));
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.not.stringContaining("duplicate"),
      { confirm: "ing-1" }, { thread: undefined },
    );
    error.mockRestore();
  });

  it("still warns about an implausible date when the oldest-entry lookup fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(oldestTransactionDate).mockRejectedValue(new Error("db down"));
    vi.mocked(extractFromText).mockResolvedValue([{ ...extraction, date: "2022-09-26" }]);

    await handler(event({ update_id: 38, message: { chat: { id: 1 }, text: "12.50 lunch" } }));

    expect(error).toHaveBeenCalledWith("oldest date error", expect.any(Error));
    const text = String(vi.mocked(sendRichMessage).mock.calls[0][2]);
    expect(text).toContain("! date 2022-09-26 is more than a year ago: check it");
    expect(text).toContain("✓ categories");
    expect(reviewKeyboard).toHaveBeenCalledWith("ing-1", { confirm: true, inTopic: false });
    error.mockRestore();
  });

  it("adds a hint to add a merchant bought from often, and keeps Confirm", async () => {
    vi.mocked(findFrequentMerchant).mockResolvedValue({ name: "Maple Kiosk", count: 4 });

    await handler(event({ update_id: 32, message: { chat: { id: 1 }, text: "12.50 lunch" } }));

    expect(findFrequentMerchant).toHaveBeenCalledWith("ing-1", 3);
    const text = String(vi.mocked(sendRichMessage).mock.calls[0][2]);
    expect(text).toContain("💡 You've bought from Maple Kiosk 4 times. Send /addmerchant Maple Kiosk to track it.");
    expect(reviewKeyboard).toHaveBeenCalledWith("ing-1", { confirm: true, inTopic: false });
  });

  it("sends a saved card without the hint when the merchant check fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(findFrequentMerchant).mockRejectedValue(new Error("db down"));

    await handler(event({ update_id: 33, message: { chat: { id: 1 }, text: "12.50 lunch" } }));

    expect(error).toHaveBeenCalledWith("merchant hint error", expect.any(Error));
    expect(sendRichMessage).toHaveBeenCalledWith("t", 1, expect.not.stringContaining("💡"), { confirm: "ing-1" }, { thread: undefined });
    error.mockRestore();
  });

  it("answers /addmerchant with 200 when the mention offer fails after the reply, so Telegram does not resend it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(addMerchant).mockResolvedValue({ id: 7, added: "Maple Kiosk", unhid: false, linked: 0 });
    vi.mocked(findMentions).mockRejectedValue(new Error("db down"));

    const res = await bodyOf(
      await handler(event({ update_id: 34, message: { chat: { id: 1 }, text: "/addmerchant Maple Kiosk" } })),
    );

    expect(res.statusCode).toBe(200);
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith("t", 1, expect.stringContaining("Added merchant: Maple Kiosk."), undefined, { thread: undefined });
    expect(error).toHaveBeenCalledWith("mention offer error", expect.any(Error));
    error.mockRestore();
  });

  it.each(["mt:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "ma"])(
    "answers a %s review tap only after the keyboard is edited, so the spinner holds until it shows",
    async (data) => {
      const keyboard = [[{ text: "☐ Sep 15 · 12.50 · \"Maple Kiosk\"", callback_data: "mt:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }]];
      await handler(
        event({
          update_id: 35,
          callback_query: {
            id: "cb-review",
            data,
            message: { message_id: 5, chat: { id: 1 }, reply_markup: { inline_keyboard: keyboard } },
          },
        }),
      );

      const edited = vi.mocked(editMessageReplyMarkup).mock.invocationCallOrder[0];
      const answered = vi.mocked(answerCallbackQuery).mock.invocationCallOrder[0];
      expect(edited).toBeDefined();
      expect(answered).toBeGreaterThan(edited);
    },
  );

  it("Confirm on a card with a series links it (cr) or excludes it (cx), and says when it could not link", async () => {
    const { confirmIngestion, getIngestion } = await import("../src/db.js");
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    vi.mocked(getIngestion).mockResolvedValue({
      status: "confirmed",
      extraction: { ...extraction, merchant: "Sandwich Shop" },
      threadId: null,
      cardMessageId: 5,
    });
    const tap = (data: string) =>
      handler(event({ update_id: 36, callback_query: { id: "cb", data, message: { message_id: 5, chat: { id: 1 } } } }));
    vi.mocked(confirmIngestion).mockResolvedValue({ status: "confirmed", transactionId: "tx", seriesGone: false, looksRecurring: false });
    await tap(`cr:${id}:4294967295`);
    vi.mocked(confirmIngestion).mockResolvedValue({ status: "confirmed", transactionId: "tx", seriesGone: true, looksRecurring: false });
    await tap(`cx:${id}:12`);

    expect(vi.mocked(confirmIngestion).mock.calls).toEqual([
      [id, { id: 4294967295, link: true }],
      [id, { id: 12, link: false }],
    ]);
    expect(vi.mocked(answerCallbackQuery).mock.calls.map((c) => c[2])).toEqual([
      "Saved: Sandwich Shop · $12.50.",
      "Saved: Sandwich Shop · $12.50. Not linked: that recurring series is gone or no longer fits.",
    ]);
    expect(vi.mocked(editMessageReplyMarkup).mock.calls[0]).toEqual([
      "t",
      1,
      5,
      { inline_keyboard: [[{ text: "✅ Saved", disabled: {} }]] },
    ]);
    // Only the series-gone note is worth a message; a plain save sends none.
    expect(vi.mocked(sendMessage).mock.calls.map((c) => c[2])).toEqual([
      "Saved. Not linked: that recurring series is gone or no longer fits.",
    ]);
  });

  it("Confirm still renames the topic and sends its Saved message when the ✅ Saved button cannot be drawn", async () => {
    const { confirmIngestion, getIngestion } = await import("../src/db.js");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    vi.mocked(getIngestion).mockResolvedValue({
      status: "confirmed",
      extraction: { ...extraction, merchant: "Sandwich Shop" },
      threadId: 7,
      cardMessageId: 5,
    });
    vi.mocked(confirmIngestion).mockResolvedValue({ status: "confirmed", transactionId: "tx", seriesGone: true, looksRecurring: false });
    vi.mocked(editMessageReplyMarkup).mockRejectedValueOnce(new Error("message can't be edited"));

    const res = await bodyOf(
      await handler(
        event({ update_id: 37, callback_query: { id: "cb", data: `cx:${id}:12`, message: { message_id: 5, chat: { id: 1 } } } }),
      ),
    );

    expect(res.statusCode).toBe(200);
    expect(error).toHaveBeenCalledWith("saved card edit error", expect.any(Error));
    expect(editForumTopic).toHaveBeenCalledWith("t", 1, 7, "✅ Sandwich Shop · $12.50");
    expect(vi.mocked(sendMessage).mock.calls.map((c) => c[2])).toEqual([
      "Saved. Not linked: that recurring series is gone or no longer fits.",
    ]);
    error.mockRestore();
  });

  it.each(["08006", "53300", "57P01", "57P03", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT"])(
    "a Confirm whose save loses its connection (%s) answers 500, so Telegram resends it",
    async (code) => {
      const { confirmIngestion } = await import("../src/db.js");
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(confirmIngestion).mockRejectedValueOnce(Object.assign(new Error("connection lost"), { code }));

      const res = await bodyOf(
        await handler(
          event({
            update_id: 38,
            callback_query: { id: "cb", data: "c:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", message: { message_id: 5, chat: { id: 1 } } },
          }),
        ),
      );

      expect(res.statusCode).toBe(500);
      expect(answerCallbackQuery).not.toHaveBeenCalled();
      error.mockRestore();
    },
  );

  it.each([
    ["a check constraint", Object.assign(new Error("violates check constraint"), { code: "23514" })],
    ["a plain error", new Error("subcategory not found: Food and drink / Nothing")],
  ])("a Confirm whose save fails with %s answers the pop-up and 200, so Telegram does not resend it", async (_, err) => {
    const { confirmIngestion } = await import("../src/db.js");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(confirmIngestion).mockRejectedValueOnce(err);

    const res = await bodyOf(
      await handler(
        event({
          update_id: 39,
          callback_query: { id: "cb", data: "c:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", message: { message_id: 5, chat: { id: 1 } } },
        }),
      ),
    );

    expect(res.statusCode).toBe(200);
    expect(vi.mocked(answerCallbackQuery).mock.calls.map((c) => c[2])).toEqual([
      "Couldn't save this one — tap Confirm again, or Edit/Discard.",
    ]);
    error.mockRestore();
  });

  it("does not persist or offer Confirm when checks fail", async () => {
    vi.mocked(extractFromText).mockResolvedValue([{
      ...extraction,
      amount: "99.00",
    }]);

    await handler(
      event({
        update_id: 10,
        message: { chat: { id: 1 }, text: "99 lunch" },
      }),
    );

    expect(insertPendingIngestions).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("✗"),
      undefined,
      { thread: undefined },
    );
    const args = vi.mocked(sendMessage).mock.calls[0];
    expect(args[3]).toBeUndefined();
  });

  it("defaults a missing Gemini date to today and warns", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T16:00:00Z"));
    vi.mocked(extractFromText).mockResolvedValue([{ ...extraction, date: "" }]);

    await handler(
      event({
        update_id: 12,
        message: { chat: { id: 1 }, text: "12.50 lunch chipotle" },
      }),
    );

    expect(insertPendingIngestions).toHaveBeenCalledWith([
      expect.objectContaining({
        extraction: expect.objectContaining({
          date: "2026-08-18",
          date_source: "today_default",
        }),
      }),
    ]);
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/defaulted to today/i),
      { confirm: "ing-1" }, { thread: undefined },
    );
  });

  it("asks for a date on Fix date and does not confirm", async () => {
    vi.mocked(setIngestionAwaitingDate).mockResolvedValue("started");

    await handler(
      event({
        update_id: 13,
        callback_query: {
          id: "cb1",
          data: "f:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          message: { chat: { id: 1 } },
        },
      }),
    );

    expect(setIngestionAwaitingDate).toHaveBeenCalledWith(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
    expect(waitingKeyboard).toHaveBeenCalledWith(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/send the date/i),
      { waiting: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }, { thread: undefined });
  });

  it.each([
    ["Fix date", "f", setIngestionAwaitingDate],
    ["Edit", "e", setIngestionAwaitingEdit],
  ])("%s while another card is waiting replies busy and sends no keyboard", async (_n, action, setter) => {
    vi.mocked(setter).mockResolvedValue("busy");

    await handler(
      event({
        update_id: 14,
        callback_query: {
          id: "cb3",
          data: `${action}:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`,
          message: { chat: { id: 1 } },
        },
      }),
    );

    expect(answerCallbackQuery).toHaveBeenCalledWith("t", "cb3", "Finish the waiting card first.");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      "Another card is waiting for a date or correction. Send it, or tap Keep as is / Discard on the waiting prompt, then try again.", undefined, { thread: undefined });
  });

  it("applies a date reply while awaiting and does not start a new extraction", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T16:00:00Z"));
    vi.mocked(findAwaitingIngestion).mockResolvedValue({
      id: "ing-1",
      status: "awaiting_date",
      threadId: null,
      ownTopic: false,
      extraction: {
        ...extraction,
        date: "2026-08-18",
        date_source: "today_default",
      },
    });
    vi.mocked(applyIngestionDate).mockResolvedValue(true);

    await handler(
      event({
        update_id: 14,
        message: { chat: { id: 1 }, text: "yesterday" },
      }),
    );

    expect(extractFromText).not.toHaveBeenCalled();
    expect(applyIngestionDate).toHaveBeenCalledWith(
      "ing-1",
      expect.objectContaining({ date: "2026-08-17", date_source: "fix" }),
    );
    // The clock is 2026-08-18, so the card shows the date without its year.
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("<p>Expense · Aug 17 · "),
      { confirm: "ing-1" }, { thread: undefined },
    );
  });

  it("does not treat a new expense as a date while awaiting_date", async () => {
    vi.mocked(findAwaitingIngestion).mockResolvedValue({
      id: "ing-1",
      status: "awaiting_date",
      threadId: null,
      ownTopic: false,
      extraction,
    });

    await handler(
      event({
        update_id: 15,
        message: { chat: { id: 1 }, text: "12.50 coffee" },
      }),
    );

    expect(extractFromText).not.toHaveBeenCalled();
    expect(applyIngestionDate).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/waiting for a date/i),
      { waiting: "ing-1" }, { thread: undefined });
  });

  it("extracts a receipt photo, archives it, and offers Confirm", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "11111111-1111-1111-1111-111111111111",
    );
    // The database returns the id it was given; buttons carry that id.
    vi.mocked(insertPendingIngestions).mockImplementation(async (rows) => rows.map((r) => ({ id: r.id })));

    await handler(
      event({
        update_id: 16,
        message: {
          chat: { id: 1 },
          photo: [{ file_id: "small" }, { file_id: "file-big" }],
          caption: "yesterday chipotle",
        },
      }),
    );

    expect(downloadTelegramFile).toHaveBeenCalledWith("t", "file-big");
    expect(extractFromPhoto).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "g",
        mimeType: "image/jpeg",
        caption: "yesterday chipotle",
      }),
    );
    expect(putReceipt).toHaveBeenCalledWith({
      bucket: "finflow-receipts-test",
      source: "photo",
      ingestionId: "11111111-1111-1111-1111-111111111111",
      body: Buffer.from([0xff, 0xd8, 0xff]),
      contentType: "image/jpeg",
    });
    expect(insertPendingIngestions).toHaveBeenCalledWith([
      expect.objectContaining({
        id: "11111111-1111-1111-1111-111111111111",
        source: "photo",
        mediaPath: "photo/2026-10/11111111-1111-1111-1111-111111111111.jpg",
        telegramUpdateId: 16,
        extraction: expect.objectContaining({
          date: "2026-08-17",
          date_source: "stated",
        }),
      }),
    ]);
    expect(reviewKeyboard).toHaveBeenCalledWith(
      "11111111-1111-1111-1111-111111111111",
      { confirm: true, inTopic: false },
    );
    expect(extractFromText).not.toHaveBeenCalled();
  });

  it("persists a dateless photo without Confirm", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "11111111-1111-1111-1111-111111111111",
    );
    // The database returns the id it was given; buttons carry that id.
    vi.mocked(insertPendingIngestions).mockImplementation(async (rows) => rows.map((r) => ({ id: r.id })));
    vi.mocked(extractFromPhoto).mockResolvedValue([{ ...extraction, date: "" }]);

    await handler(
      event({
        update_id: 17,
        message: {
          chat: { id: 1 },
          photo: [{ file_id: "file-big" }],
        },
      }),
    );

    expect(insertPendingIngestions).toHaveBeenCalled();
    expect(reviewKeyboard).toHaveBeenCalledWith(
      "11111111-1111-1111-1111-111111111111",
      { confirm: false, inTopic: false },
    );
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/date missing/i),
      { confirm: "11111111-1111-1111-1111-111111111111" }, { thread: undefined },
    );
  });

  it("does not start a new photo while awaiting a date", async () => {
    vi.mocked(findAwaitingIngestion).mockResolvedValue({
      id: "ing-1",
      status: "awaiting_date",
      threadId: null,
      ownTopic: false,
      extraction,
    });

    await handler(
      event({
        update_id: 18,
        message: {
          chat: { id: 1 },
          photo: [{ file_id: "file-big" }],
        },
      }),
    );

    expect(extractFromPhoto).not.toHaveBeenCalled();
    expect(putReceipt).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/waiting for a date/i),
      { waiting: "ing-1" }, { thread: undefined });
  });

  it("extracts a voice note, archives it, and offers Confirm", async () => {
    const ogg = Buffer.from([0x4f, 0x67, 0x67, 0x53]);
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "11111111-1111-1111-1111-111111111111",
    );
    // The database returns the id it was given; buttons carry that id.
    vi.mocked(insertPendingIngestions).mockImplementation(async (rows) => rows.map((r) => ({ id: r.id })));
    vi.mocked(downloadTelegramFile).mockResolvedValue({
      bytes: ogg,
      mimeType: "audio/ogg",
    });
    vi.mocked(putReceipt).mockResolvedValue(
      "voice/2026-10/11111111-1111-1111-1111-111111111111.ogg",
    );

    await handler(
      event({
        update_id: 19,
        message: {
          chat: { id: 1 },
          voice: { file_id: "voice-id", duration: 4 },
          caption: "yesterday lunch",
        },
      }),
    );

    expect(voiceFileId).toHaveBeenCalledWith({
      file_id: "voice-id",
      duration: 4,
    });
    expect(downloadTelegramFile).toHaveBeenCalledWith("t", "voice-id");
    expect(extractFromVoice).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "g",
        mimeType: "audio/ogg",
        caption: "yesterday lunch",
      }),
    );
    expect(putReceipt).toHaveBeenCalledWith({
      bucket: "finflow-receipts-test",
      source: "voice",
      ingestionId: "11111111-1111-1111-1111-111111111111",
      body: ogg,
      contentType: "audio/ogg",
    });
    expect(insertPendingIngestions).toHaveBeenCalledWith([
      expect.objectContaining({
        id: "11111111-1111-1111-1111-111111111111",
        source: "voice",
        mediaPath: "voice/2026-10/11111111-1111-1111-1111-111111111111.ogg",
        telegramUpdateId: 19,
        extraction: expect.objectContaining({
          date: "2026-08-17",
          date_source: "stated",
        }),
      }),
    ]);
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("✓ categories"),
      { confirm: "11111111-1111-1111-1111-111111111111" }, { thread: undefined },
    );
    expect(extractFromText).not.toHaveBeenCalled();
    expect(extractFromPhoto).not.toHaveBeenCalled();
  });

  it("defaults a missing voice date to today and still offers Confirm", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T16:00:00Z"));
    vi.mocked(extractFromVoice).mockResolvedValue([{ ...extraction, date: "" }]);
    vi.mocked(downloadTelegramFile).mockResolvedValue({
      bytes: Buffer.from([0x4f, 0x67, 0x67, 0x53]),
      mimeType: "audio/ogg",
    });
    vi.mocked(putReceipt).mockResolvedValue(
      "voice/2026-10/11111111-1111-1111-1111-111111111111.ogg",
    );
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "11111111-1111-1111-1111-111111111111",
    );
    // The database returns the id it was given; buttons carry that id.
    vi.mocked(insertPendingIngestions).mockImplementation(async (rows) => rows.map((r) => ({ id: r.id })));

    await handler(
      event({
        update_id: 20,
        message: {
          chat: { id: 1 },
          voice: { file_id: "voice-id" },
        },
      }),
    );

    expect(insertPendingIngestions).toHaveBeenCalledWith([
      expect.objectContaining({
        source: "voice",
        extraction: expect.objectContaining({
          date: "2026-08-18",
          date_source: "today_default",
        }),
      }),
    ]);
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/defaulted to today/i),
      { confirm: "11111111-1111-1111-1111-111111111111" }, { thread: undefined },
    );
    expect(reviewKeyboard).not.toHaveBeenCalledWith(
      expect.anything(),
      { confirm: false },
    );
  });

  it("does not persist a voice note when checks fail", async () => {
    vi.mocked(extractFromVoice).mockResolvedValue([{
      ...extraction,
      amount: "99.00",
    }]);
    vi.mocked(downloadTelegramFile).mockResolvedValue({
      bytes: Buffer.from([0x4f, 0x67, 0x67, 0x53]),
      mimeType: "audio/ogg",
    });

    await handler(
      event({
        update_id: 21,
        message: {
          chat: { id: 1 },
          voice: { file_id: "voice-id" },
        },
      }),
    );

    expect(putReceipt).not.toHaveBeenCalled();
    expect(insertPendingIngestions).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("✗"),
      undefined,
      { thread: undefined },
    );
    expect(vi.mocked(sendMessage).mock.calls[0][3]).toBeUndefined();
  });

  it("does not start a new voice note while awaiting a date", async () => {
    vi.mocked(findAwaitingIngestion).mockResolvedValue({
      id: "ing-1",
      status: "awaiting_date",
      threadId: null,
      ownTopic: false,
      extraction,
    });

    await handler(
      event({
        update_id: 22,
        message: {
          chat: { id: 1 },
          voice: { file_id: "voice-id" },
        },
      }),
    );

    expect(extractFromVoice).not.toHaveBeenCalled();
    expect(putReceipt).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/waiting for a date/i),
      { waiting: "ing-1" }, { thread: undefined });
  });

  it("asks for a correction on Edit and does not confirm", async () => {
    vi.mocked(setIngestionAwaitingEdit).mockResolvedValue("started");

    await handler(
      event({
        update_id: 23,
        callback_query: {
          id: "cb2",
          data: "e:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          message: { chat: { id: 1 } },
        },
      }),
    );

    expect(setIngestionAwaitingEdit).toHaveBeenCalledWith(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
    expect(waitingKeyboard).toHaveBeenCalledWith(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/correction/i),
      { waiting: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }, { thread: undefined });
  });

  it("Keep as is restores pending and resends the card without Gemini", async () => {
    vi.mocked(restoreIngestionPending).mockResolvedValue({
      id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      extraction,
      threadId: null,
    });

    await handler(
      event({
        update_id: 24,
        callback_query: {
          id: "cb-keep",
          data: "k:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          message: { chat: { id: 1 }, message_id: 9 },
        },
      }),
    );

    expect(restoreIngestionPending).toHaveBeenCalledWith(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
    expect(extractFromText).not.toHaveBeenCalled();
    expect(patchExtraction).not.toHaveBeenCalled();
    expect(answerCallbackQuery).toHaveBeenCalledWith("t", "cb-keep", "Kept as is.");
    expect(editMessageReplyMarkup).toHaveBeenCalledWith("t", 1, 9, {
      inline_keyboard: [],
    });
    expect(reviewKeyboard).toHaveBeenCalledWith(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      { confirm: true, series: undefined, inTopic: false },
    );
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("· $12.50</h3>"),
      { confirm: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }, { thread: undefined },
    );
  });

  it("Keep as is twice says Already handled and does not resend", async () => {
    vi.mocked(restoreIngestionPending).mockResolvedValue(null);
    const { getIngestion } = await import("../src/db.js");
    vi.mocked(getIngestion).mockResolvedValue({
      status: "pending",
      extraction: { ...extraction, merchant: "Sandwich Shop" },
      threadId: null,
      cardMessageId: null,
    });

    await handler(
      event({
        update_id: 25,
        callback_query: {
          id: "cb-keep2",
          data: "k:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          message: { chat: { id: 1 } },
        },
      }),
    );

    const ack = "Already handled: Sandwich Shop · $12.50 is waiting for Confirm.";
    expect(answerCallbackQuery).toHaveBeenCalledWith("t", "cb-keep2", ack);
    expect(sendMessage).toHaveBeenCalledWith("t", 1, ack, undefined, { thread: undefined });
    expect(reviewKeyboard).not.toHaveBeenCalled();
  });

  it("applies a correction while awaiting_edit and does not start a new extraction", async () => {
    const patched = {
      ...extraction,
      amount: "14.50",
      items: [{ ...extraction.items[0], amount: "14.50" }],
    };
    vi.mocked(findAwaitingIngestion).mockResolvedValue({
      id: "ing-1",
      status: "awaiting_edit",
      threadId: null,
      ownTopic: false,
      extraction,
    });
    vi.mocked(patchExtraction).mockResolvedValue(patched);
    vi.mocked(applyIngestionEdit).mockResolvedValue(true);

    await handler(
      event({
        update_id: 24,
        message: { chat: { id: 1 }, text: "14.50" },
      }),
    );

    expect(extractFromText).not.toHaveBeenCalled();
    expect(patchExtraction).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "g",
        current: extraction,
        correction: "14.50",
        bucketRules: "Takeout is wants.",
      }),
    );
    expect(applyIngestionEdit).toHaveBeenCalledWith("ing-1", patched);
    expect(sendRichMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("14.50"),
      { confirm: "ing-1" }, { thread: undefined },
    );
  });

  it("does not apply a correction that fails checks", async () => {
    vi.mocked(findAwaitingIngestion).mockResolvedValue({
      id: "ing-1",
      status: "awaiting_edit",
      threadId: null,
      ownTopic: false,
      extraction,
    });
    vi.mocked(patchExtraction).mockResolvedValue({
      ...extraction,
      amount: "99.00",
    });

    await handler(
      event({
        update_id: 25,
        message: { chat: { id: 1 }, text: "99" },
      }),
    );

    expect(applyIngestionEdit).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringContaining("✗"),
      { waiting: "ing-1" }, { thread: undefined });
  });

  it("does not start a new photo while awaiting_edit", async () => {
    vi.mocked(findAwaitingIngestion).mockResolvedValue({
      id: "ing-1",
      status: "awaiting_edit",
      threadId: null,
      ownTopic: false,
      extraction,
    });

    await handler(
      event({
        update_id: 26,
        message: {
          chat: { id: 1 },
          photo: [{ file_id: "file-big" }],
        },
      }),
    );

    expect(extractFromPhoto).not.toHaveBeenCalled();
    expect(putReceipt).not.toHaveBeenCalled();
    expect(patchExtraction).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/waiting for a correction/i),
      { waiting: "ing-1" }, { thread: undefined });
  });
});

describe("extraction failures", () => {
  const overloaded = new Error("Gemini HTTP 503: high demand");

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("tells the owner Gemini is overloaded when text extraction gets a 503", async () => {
    vi.mocked(extractFromText).mockRejectedValueOnce(overloaded);

    await handler(
      event({ update_id: 40, message: { chat: { id: 1 }, text: "12.50 lunch" } }),
    );

    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/Gemini is overloaded/i), undefined, { thread: undefined });
    expect(insertPendingIngestions).not.toHaveBeenCalled();
  });

  it("says the same for a receipt photo", async () => {
    vi.mocked(extractFromPhoto).mockRejectedValueOnce(overloaded);

    await handler(
      event({
        update_id: 41,
        message: { chat: { id: 1 }, photo: [{ file_id: "file-big" }] },
      }),
    );

    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      expect.stringMatching(/Gemini is overloaded/i), undefined, { thread: undefined });
  });

  it("keeps the input-specific message for other failures", async () => {
    vi.mocked(extractFromText).mockRejectedValueOnce(new Error("bad JSON"));

    await handler(
      event({ update_id: 42, message: { chat: { id: 1 }, text: "12.50 lunch" } }),
    );

    expect(sendMessage).toHaveBeenCalledWith(
      "t",
      1,
      "Couldn't parse that. Try again in a sentence.", undefined, { thread: undefined });
  });
});

describe("the closing reaction", () => {
  const purchase = { update_id: 45, message: { message_id: 7, chat: { id: 1 }, text: "14.00 lunch at Sandwich Shop" } };
  const closing = () => vi.mocked(setMessageReaction).mock.calls.filter((c) => c[3] === "👍");

  it("gets a shorter timeout when little of the Lambda's time is left, and is skipped when none is", async () => {
    await handler(event(purchase), { getRemainingTimeInMillis: () => 1_500 });
    expect(sendRichMessage).toHaveBeenCalled();
    const timeout = closing()[0][4] as number;
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThanOrEqual(500);

    vi.mocked(setMessageReaction).mockClear();
    await handler(event({ ...purchase, update_id: 46 }), { getRemainingTimeInMillis: () => 900 });
    expect(sendRichMessage).toHaveBeenCalled();
    expect(closing()).toEqual([]);
  });
});

describe("the invocation log", () => {
  it("logs one line per invocation with the update, its Gemini attempts and the outcome, and no message text or amount", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    vi.mocked(extractFromText).mockImplementationOnce(async () => {
      geminiAttempts.push({ model: "gemini-3.6-flash", ms: 45_000, result: "timeout" });
      geminiAttempts.push({ model: "gemini-3.5-flash-lite", ms: 4_000, result: "ok" });
      return [extraction];
    });

    await handler(event({ update_id: 43, message: { chat: { id: 1 }, text: "12.50 lunch at Sandwich Shop" } }));
    await handler(event({ update_id: 44, callback_query: { id: "cb", data: "nonsense", message: { chat: { id: 2 } } } }));

    const logged = lines.filter((l) => l.includes('"invocation"')).map((l) => JSON.parse(l).invocation);
    expect(logged).toEqual([
      {
        update_id: 43,
        kind: "message",
        gemini: [
          { model: "gemini-3.6-flash", ms: 45_000, result: "timeout" },
          { model: "gemini-3.5-flash-lite", ms: 4_000, result: "ok" },
        ],
        status: 200,
        outcome: "ok",
        ms: expect.any(Number),
      },
      { update_id: 44, kind: "callback", gemini: [], status: 200, outcome: expect.any(String), ms: expect.any(Number) },
    ]);
    expect(lines.join("\n")).not.toMatch(/Sandwich|lunch|12\.50/);
  });
});

describe("multi-event messages", () => {
  const pharmacy: Extraction = {
    ...extraction,
    amount: "5.00",
    description: "pharmacy items",
    merchant: null,
    venue: null,
    tags: [],
    items: [{ ...extraction.items[0], description: "cold medicine", amount: "5.00", bucket: "needs" }],
  };

  beforeEach(() => {
    vi.mocked(insertPendingIngestions).mockImplementation(async (rows) => rows.map((r) => ({ id: r.id })));
  });

  it("inserts two events in one batch and sends two labelled cards in order", async () => {
    vi.mocked(extractFromText).mockResolvedValue([
      { ...extraction, usage: { extractor: { input: 1, output: 1 } } },
      pharmacy,
    ]);

    await handler(event({ update_id: 50, message: { chat: { id: 1 }, text: "3 at A and 5 at B" } }));

    expect(insertPendingIngestions).toHaveBeenCalledTimes(1);
    const rows = vi.mocked(insertPendingIngestions).mock.calls[0][0];
    expect(rows.map((r) => r.eventIndex)).toEqual([0, 1]);
    expect(rows.every((r) => r.telegramUpdateId === 50)).toBe(true);
    const cards = vi.mocked(sendRichMessage).mock.calls.map((c) => String(c[2]));
    expect(cards.map((html) => html.match(/<h3>(.*?)<\/h3>/)?.[1])).toEqual([
      "Chipotle · $12.50 (1 of 2)",
      "pharmacy items · $5.00 (2 of 2)",
    ]);
    for (const html of cards) expect(html).toMatch(/<p>Expense · Aug 17(, 2026)? · /);
    expect(vi.mocked(sendRichMessage).mock.calls.every((c) => c[3])).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("persists the valid event, previews the invalid one without buttons, and moves usage", async () => {
    vi.mocked(extractFromText).mockResolvedValue([
      { ...extraction, amount: "99.00", usage: { extractor: { input: 7, output: 3 } } },
      pharmacy,
    ]);

    await handler(event({ update_id: 51, message: { chat: { id: 1 }, text: "two" } }));

    const rows = vi.mocked(insertPendingIngestions).mock.calls[0][0];
    expect(rows).toHaveLength(1);
    expect(rows[0].eventIndex).toBe(1);
    expect(rows[0].extraction.usage).toEqual({ extractor: { input: 7, output: 3 } });
    // The invalid event's preview is plain text with no buttons; the saved one's card is rich, and comes after it.
    const previews = vi.mocked(sendMessage).mock.calls;
    const cards = vi.mocked(sendRichMessage).mock.calls;
    expect([previews.length, cards.length]).toEqual([1, 1]);
    expect(previews[0][3]).toBeUndefined();
    expect(String(previews[0][2])).toContain("✗");
    expect(cards[0][3]).toBeDefined();
    expect(vi.mocked(sendMessage).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(sendRichMessage).mock.invocationCallOrder[0]);
  });

  it("uploads a photo once, keyed by the first persisted event, shared by both rows", async () => {
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce("11111111-1111-1111-1111-111111111111")
      .mockReturnValueOnce("22222222-2222-2222-2222-222222222222");
    vi.mocked(extractFromPhoto).mockResolvedValue([extraction, pharmacy]);

    await handler(
      event({ update_id: 52, message: { chat: { id: 1 }, photo: [{ file_id: "file-big" }], caption: "also 5 at B" } }),
    );

    expect(putReceipt).toHaveBeenCalledTimes(1);
    expect(putReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ ingestionId: "11111111-1111-1111-1111-111111111111" }),
    );
    const rows = vi.mocked(insertPendingIngestions).mock.calls[0][0];
    expect(rows.map((r) => r.mediaPath)).toEqual([
      "photo/2026-10/11111111-1111-1111-1111-111111111111.jpg",
      "photo/2026-10/11111111-1111-1111-1111-111111111111.jpg",
    ]);
  });

  it("uploads nothing and inserts nothing when every event fails checks", async () => {
    vi.mocked(extractFromPhoto).mockResolvedValue([
      { ...extraction, amount: "99.00" },
      { ...pharmacy, amount: "99.00" },
    ]);

    await handler(event({ update_id: 53, message: { chat: { id: 1 }, photo: [{ file_id: "file-big" }] } }));

    expect(putReceipt).not.toHaveBeenCalled();
    expect(insertPendingIngestions).not.toHaveBeenCalled();
    expect(vi.mocked(sendMessage).mock.calls.map((c) => c[3])).toEqual([undefined, undefined]);
    expect(sendRichMessage).not.toHaveBeenCalled();
  });

  it("sends no cards when the batch is a webhook retry", async () => {
    vi.mocked(insertPendingIngestions).mockResolvedValue("duplicate");
    vi.mocked(extractFromText).mockResolvedValue([extraction, pharmacy]);

    const res = await handler(event({ update_id: 54, message: { chat: { id: 1 }, text: "two" } }));

    expect(sendMessage).not.toHaveBeenCalled();
    expect(sendRichMessage).not.toHaveBeenCalled();
    expect(res).toMatchObject({ body: "duplicate" });
  });

  it("replies with the parse failure when Gemini returns no events", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(extractFromText).mockRejectedValue(new Error("Gemini returned no events"));

    await handler(event({ update_id: 55, message: { chat: { id: 1 }, text: "hm" } }));

    expect(sendMessage).toHaveBeenCalledWith("t", 1, "Couldn't parse that. Try again in a sentence.", undefined, { thread: undefined });
    expect(insertPendingIngestions).not.toHaveBeenCalled();
  });

  it("keeps sending cards and does not report a parse failure when a card send fails after saving", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(extractFromText).mockResolvedValue([extraction, pharmacy]);
    vi.mocked(sendRichMessage).mockRejectedValueOnce(new Error("socket hang up"));

    const res = await handler(event({ update_id: 56, message: { chat: { id: 1 }, text: "two" } }));

    expect(insertPendingIngestions).toHaveBeenCalledTimes(1);
    expect(sendRichMessage).toHaveBeenCalledTimes(2);
    // No answer is not a refusal: the card is not resent as plain text.
    expect(sendMessage).not.toHaveBeenCalled();
    expect(vi.mocked(sendMessage).mock.calls.some((c) => /Couldn't/.test(String(c[2])))).toBe(false);
    expect(res).toMatchObject({ body: "ok" });
    expect(errorSpy).toHaveBeenCalledWith("card send error", expect.any(Error));
  });

  it("still reports a failure when nothing was saved and the preview send fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(extractFromText).mockResolvedValue([
      { ...extraction, amount: "99.00" },
      { ...pharmacy, amount: "99.00" },
    ]);
    vi.mocked(sendMessage).mockRejectedValueOnce(new Error("telegram 502"));

    await handler(event({ update_id: 57, message: { chat: { id: 1 }, text: "two" } }));

    expect(insertPendingIngestions).not.toHaveBeenCalled();
    expect(vi.mocked(sendMessage).mock.calls[1]).toEqual(["t", 1, "Couldn't parse that. Try again in a sentence.", undefined, { thread: undefined }]);
  });
});
