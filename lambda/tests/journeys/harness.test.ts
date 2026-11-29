import { describe, expect, it, vi } from "vitest";
import { editMessageReplyMarkup, editRichMessage, sendMessage, sendRichMessage, deleteMessage, createForumTopic, deleteForumTopic, answerCallbackQuery, downloadTelegramFile } from "../../src/telegram.js";
import { chat, labels, shownDate, takeStrayRequests, takeTelegramRejections, todayToronto, useJourneys } from "./harness.js";

vi.mock("../../src/config.js", async () => {
  const { journeyConfig } = await import("./harness.js");
  const config = journeyConfig();
  return { getConfig: async () => config, getDbUrl: async () => config.databaseUrl };
});

useJourneys();

describe("the journey fakes", () => {
  it("block and record a request no fake handles", async () => {
    // MSW answers a blocked request itself; the real host is never contacted.
    const res = await fetch("https://example.com/anything");
    expect([res.status, res.statusText]).toEqual([500, "Unhandled Exception"]);
    expect(takeStrayRequests()).toEqual(["GET https://example.com/anything"]);
  });

  it("reject a message longer than Telegram allows, as Telegram does", async () => {
    await expect(sendMessage("t", 1, "x".repeat(4097))).rejects.toThrow(/HTTP 400/);
    expect(takeTelegramRejections()).toEqual([
      "sendMessage: text must be 1-4096 characters",
    ]);
  });

  it("count only the text an HTML message shows towards Telegram's limit", async () => {
    await expect(sendMessage("t", 1, `<b>${"x".repeat(4000)}</b> &amp;`, undefined, { html: true })).resolves.toEqual(expect.any(Number));
  });

  it("reject HTML with an unsupported tag, an unclosed tag or an unescaped character", async () => {
    for (const text of ["<h1>Hi</h1>", "<b>Hi", "<b>Hi</i>", "Tom & Jerry", "1 < 2", "2 > 1"]) {
      await expect(sendMessage("t", 1, text, undefined, { html: true }), text).rejects.toThrow(/HTTP 400/);
    }
    expect(takeTelegramRejections()).toEqual([
      "sendMessage: can't parse entities: unsupported tag <h1>",
      "sendMessage: can't parse entities: unclosed <b>",
      "sendMessage: can't parse entities: unexpected </i>",
      "sendMessage: can't parse entities: unescaped &",
      "sendMessage: can't parse entities: unescaped <",
      "sendMessage: can't parse entities: unescaped >",
    ]);
  });

  it("reject an empty message", async () => {
    await expect(sendMessage("t", 1, "")).rejects.toThrow(/HTTP 400/);
    expect(takeTelegramRejections()).toHaveLength(1);
  });

  it("reject button data over 64 bytes", async () => {
    const keyboard = { inline_keyboard: [[{ text: "Go", callback_data: "x".repeat(65) }]] };
    await expect(sendMessage("t", 1, "hi", keyboard)).rejects.toThrow(/HTTP 400/);
    expect(takeTelegramRejections()).toEqual([
      "sendMessage: button callback_data must be 1-64 bytes",
    ]);
  });

  it("reject a pop-up longer than 200 characters", async () => {
    // The answer is best effort, so the refusal does not throw; the recorded rejection still fails a journey.
    await answerCallbackQuery("t", "cb", "x".repeat(201));
    expect(takeTelegramRejections()).toEqual([
      "answerCallbackQuery: text must be at most 200 characters",
    ]);
  });

  it("the fake refuses a send to a topic that does not exist", async () => {
    await expect(sendMessage("t", 1, "hi", undefined, { thread: 999 })).rejects.toThrow(/HTTP 400/);
    expect(takeTelegramRejections()).toEqual(["sendMessage: message thread not found"]);
  });

  it("reject rich HTML that Telegram refuses, and accept the card's tags", async () => {
    const card = "<h3>A</h3><p>b<br/>c</p><table><tr><th>x</th></tr><tr><td>y &amp; z</td></tr></table>";
    await expect(sendRichMessage("t", 1, card)).resolves.toEqual(expect.any(Number));
    await expect(sendRichMessage("t", 1, `<p>${"x".repeat(32_768 - 7)}</p>`)).resolves.toEqual(expect.any(Number));
    const bad = [
      "<blink>x</blink>",
      "<p>A & B</p>",
      "<p>1 < 2</p>",
      "<p>x",
      `<p>${"x".repeat(32_769 - 7)}</p>`,
    ];
    for (const html of bad) await expect(sendRichMessage("t", 1, html), html.slice(0, 20)).rejects.toThrow(/HTTP 400/);
    expect(takeTelegramRejections()).toEqual([
      "sendRichMessage: can't parse rich message: unsupported tag <blink>",
      "sendRichMessage: can't parse rich message: unescaped &",
      "sendRichMessage: can't parse rich message: unescaped <",
      "sendRichMessage: can't parse rich message: unclosed <p>",
      "sendRichMessage: message is too long",
    ]);
  });

  it("the fake refuses a rich send to a topic that does not exist", async () => {
    await expect(sendRichMessage("t", 1, "<p>hi</p>", undefined, { thread: 999 })).rejects.toThrow(/HTTP 400/);
    expect(takeTelegramRejections()).toEqual(["sendRichMessage: message thread not found"]);
  });

  it("count a rich send in failNextSends, and show a rich message as plain lines", async () => {
    chat.failNextSends(1);
    await expect(sendRichMessage("t", 1, "<p>hi</p>")).rejects.toThrow(/HTTP 400/);
    const html = "<h3>Acme Mart · $9.00</h3><table><tr><th>Item</th><th>$</th></tr><tr><td><b>Mini</b><br/>note</td><td>1.00</td></tr></table>";
    await sendRichMessage("t", 1, html, { inline_keyboard: [[{ text: "Go", callback_data: "g" }]] });
    expect(chat.last()).toMatchObject({
      rich: true,
      html,
      text: "Acme Mart · $9.00\nItem | $\nMini / note | 1.00",
      buttons: [{ text: "Go", data: "g" }],
    });
  });

  it("judge a rich message's edit by its text and keyboard alone, as for a plain one", async () => {
    const keyboard = (label: string) => ({ inline_keyboard: [[{ text: label, callback_data: "g" }]] });
    const rich = (await sendRichMessage("t", 1, "<p>hi</p>", keyboard("Go"), { silent: true }))!;
    const plain = (await sendMessage("t", 1, "hi", keyboard("Go")))!;
    await editMessageReplyMarkup("t", 1, rich, keyboard("Go"));
    await editMessageReplyMarkup("t", 1, plain, keyboard("Go"));
    await editMessageReplyMarkup("t", 1, rich, keyboard("Done"));
    expect(takeTelegramRejections()).toEqual([
      "editMessageReplyMarkup: message is not modified",
      "editMessageReplyMarkup: message is not modified",
    ]);
  });

  it("reject a file that no message carried", async () => {
    await expect(downloadTelegramFile("t", "photo-small")).rejects.toThrow(/HTTP 400|getFile/);
    expect(takeTelegramRejections()).toEqual(["getFile: no such file_id photo-small"]);
  });

  it("shownDate drops the year only for the current one", () => {
    const year = todayToronto().slice(0, 4);
    expect(shownDate(`${year}-11-24`)).toBe("Nov 24");
    expect(shownDate(`${year}-01-05`)).toBe("Jan 5");
    expect(shownDate("2019-11-24")).toBe("Nov 24, 2019");
  });

  it("a rich edit replaces what the card shows and keeps it rich", async () => {
    const keyboard = { inline_keyboard: [[{ text: "Confirm", callback_data: "c:1" }]] };
    const id = (await sendRichMessage("t", 1, "<h3>A</h3>", keyboard))!;
    await editRichMessage("t", 1, id, "<h3>B</h3><p>c</p>", keyboard);
    const shown = chat.current(chat.last());
    expect(shown).toMatchObject({ text: "B\nc", rich: true, html: "<h3>B</h3><p>c</p>" });
    expect(labels(shown)).toEqual(["Confirm"]);
    await expect(editRichMessage("t", 1, id, "<h3>B</h3><p>c</p>", keyboard)).resolves.toBeUndefined();
    expect(takeTelegramRejections()).toEqual(["editMessageText: message is not modified"]);
  });

  it("the fake refuses or drops the next text edits it is told to", async () => {
    const keyboard = { inline_keyboard: [[{ text: "Confirm", callback_data: "c:1" }]] };
    const id = (await sendRichMessage("t", 1, "<p>A</p>", keyboard))!;
    chat.failNextEdits(1);
    await expect(editRichMessage("t", 1, id, "<p>B</p>", keyboard)).rejects.toThrow(/HTTP 400/);
    chat.dropNextEdits(1);
    await expect(editRichMessage("t", 1, id, "<p>B</p>", keyboard)).rejects.toThrow();
    chat.failNextEdits(1);
    await editMessageReplyMarkup("t", 1, id, { inline_keyboard: [] });
    await expect(editRichMessage("t", 1, id, "<p>B</p>", keyboard)).rejects.toThrow(/HTTP 400/);
    expect(chat.current(chat.last()).text).toBe("A");
  });

  it("refuse a rich edit of a deleted message but accept one into a deleted topic", async () => {
    const keyboard = { inline_keyboard: [] };
    const gone = (await sendRichMessage("t", 1, "<p>A</p>"))!;
    await deleteMessage("t", 1, gone);
    await expect(editRichMessage("t", 1, gone, "<p>B</p>", keyboard)).rejects.toThrow(/message to edit not found/);
    await expect(editRichMessage("t", 1, gone, "<blink>B</blink>", keyboard)).rejects.toThrow(/HTTP 400/);
    expect(takeTelegramRejections()).toEqual([
      "editMessageText: message to edit not found",
      "editMessageText: can't parse rich message: unsupported tag <blink>",
    ]);

    const thread = await createForumTopic("t", 1, "Sandwich Shop");
    const card = (await sendRichMessage("t", 1, "<p>A</p>", undefined, { thread }))!;
    await deleteForumTopic("t", 1, thread);
    await expect(editRichMessage("t", 1, card, "<p>B</p>", keyboard)).resolves.toBeUndefined();
    expect(chat.calls("editMessageText")).toHaveLength(1);
    expect(takeTelegramRejections()).toEqual([]);
  });
});
