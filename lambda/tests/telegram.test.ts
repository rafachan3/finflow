import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMANDS, commandMenu } from "../src/commands.js";
import {
  applyTopicSettings,
  botUsername,
  correctionKeyboard,
  createForumTopic,
  deleteForumTopic,
  editRichMessage,
  editForumTopic,
  registerCommandMenu,
  retireTopic,
  downloadTelegramFile,
  editMessageReplyMarkup,
  editMessageText,
  esc,
  REACTION_TIMEOUT_MS,
  largestPhotoFileId,
  reviewKeyboard,
  savedCardKeyboard,
  sendMessage,
  sendRichMessage,
  setMessageReaction,
  TelegramError,
  voiceFileId,
  waitingKeyboard,
} from "../src/telegram.js";

describe("reviewKeyboard", () => {
  const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

  it("puts a green Confirm and a red Discard on the first row, and Edit then Fix date on the second", () => {
    expect(reviewKeyboard(id)).toEqual({
      inline_keyboard: [
        [
          { text: "Confirm", callback_data: `c:${id}`, style: "success" },
          { text: "Discard", callback_data: `d:${id}`, style: "danger" },
        ],
        [
          { text: "Edit", callback_data: `e:${id}` },
          { text: "Fix date", callback_data: `f:${id}` },
        ],
      ],
    });
  });

  it("omits Confirm but keeps Edit when confirm is false", () => {
    expect(reviewKeyboard(id, { confirm: false })).toEqual({
      inline_keyboard: [
        [{ text: "Discard", callback_data: `d:${id}`, style: "danger" }],
        [
          { text: "Edit", callback_data: `e:${id}` },
          { text: "Fix date", callback_data: `f:${id}` },
        ],
      ],
    });
  });

  it("the correction card has a green Confirm and a red Discard", () => {
    expect(correctionKeyboard(id)).toEqual({
      inline_keyboard: [
        [
          { text: "Confirm", callback_data: `sc:${id}`, style: "success" },
          { text: "Discard", callback_data: `sd:${id}`, style: "danger" },
        ],
      ],
    });
    // Telegram's callback_data limit is 64 bytes.
    expect(Buffer.byteLength(`sc:${id}`)).toBe(39);
  });

  it("a card in its own topic has only a green Confirm and a red Discard", () => {
    const confirm = { text: "Confirm", callback_data: `c:${id}`, style: "success" };
    const discard = { text: "Discard", callback_data: `d:${id}`, style: "danger" };
    expect(reviewKeyboard(id, { inTopic: true })).toEqual({ inline_keyboard: [[confirm, discard]] });
    expect(reviewKeyboard(id, { inTopic: true, confirm: false })).toEqual({ inline_keyboard: [[discard]] });
    expect(reviewKeyboard(id, { inTopic: true, series: { id: 7, name: "Internet bill" } })).toEqual({
      inline_keyboard: [
        [{ ...confirm, callback_data: `cr:${id}:7` }, discard],
        [{ text: "↻ Internet bill ✓", callback_data: `rt:${id}:7` }],
      ],
    });
  });

  it("omits Edit when edit is false", () => {
    expect(reviewKeyboard(id, { confirm: false, edit: false })).toEqual({
      inline_keyboard: [
        [{ text: "Discard", callback_data: `d:${id}`, style: "danger" }],
        [{ text: "Fix date", callback_data: `f:${id}` }],
      ],
    });
  });
});

describe("waitingKeyboard", () => {
  it("is Keep as is and Discard, with callback_data under 64 bytes", () => {
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const keyboard = waitingKeyboard(id);
    expect(keyboard).toEqual({
      inline_keyboard: [
        [
          { text: "Keep as is", callback_data: `k:${id}` },
          { text: "Discard", callback_data: `d:${id}` },
        ],
      ],
    });
    for (const b of keyboard.inline_keyboard.flat()) {
      expect(Buffer.byteLength(b.callback_data, "utf8")).toBeLessThanOrEqual(64);
    }
  });
});

describe("savedCardKeyboard", () => {
  it("the saved card keyboard is one ✅ Saved button that does nothing", () => {
    // Disabled with no callback_data: Telegram greys it out and sends nothing on a tap.
    expect(savedCardKeyboard()).toEqual({ inline_keyboard: [[{ text: "✅ Saved", disabled: {} }]] });
  });
});

describe("largestPhotoFileId", () => {
  it("picks the photo size with the greatest file_size", () => {
    expect(
      largestPhotoFileId([
        { file_id: "small", file_size: 10 },
        { file_id: "big", file_size: 99 },
        { file_id: "mid", file_size: 40 },
      ]),
    ).toBe("big");
  });

  it("uses the last size when file_size is missing", () => {
    expect(
      largestPhotoFileId([{ file_id: "a" }, { file_id: "b" }]),
    ).toBe("b");
  });

  it("throws when there is no file_id", () => {
    expect(() => largestPhotoFileId([])).toThrow(/no photo file_id/i);
  });
});

describe("voiceFileId", () => {
  it("returns file_id from a voice object", () => {
    expect(voiceFileId({ file_id: "AwACAg", duration: 3 })).toBe("AwACAg");
  });

  it("throws when file_id is missing", () => {
    expect(() => voiceFileId({})).toThrow(/no voice file_id/i);
  });
});

describe("command menu", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists exactly the commands the handler routes on, in Telegram's allowed shape", () => {
    expect(commandMenu().map((c) => c.command)).toEqual(Object.keys(COMMANDS));
    for (const { command, description } of commandMenu()) {
      expect(COMMANDS[command as keyof typeof COMMANDS]).toBe(description);
      expect(command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(description.length).toBeGreaterThanOrEqual(3);
      expect(description.length).toBeLessThanOrEqual(256);
    }
  });

  it("registers that menu with setMyCommands", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ ok: true, result: true }) });
    vi.stubGlobal("fetch", fetchMock);

    await registerCommandMenu("TOKEN");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/botTOKEN/setMyCommands");
    expect(JSON.parse(init.body)).toEqual({ commands: commandMenu() });
  });
});

describe("topics", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const answer = (result: unknown) =>
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, result }) });
  const sent = (fetchMock: ReturnType<typeof vi.fn>, n = 0) => ({
    url: fetchMock.mock.calls[n][0],
    body: JSON.parse(fetchMock.mock.calls[n][1].body),
  });

  it("sends into a topic with message_thread_id, and to the main view without one", async () => {
    const fetchMock = answer({ message_id: 1 });
    vi.stubGlobal("fetch", fetchMock);
    await sendMessage("T", 5, "hi", undefined, { thread: 42 });
    await sendMessage("T", 5, "hi");
    expect(sent(fetchMock, 0).body.message_thread_id).toBe(42);
    expect(sent(fetchMock, 1).body).not.toHaveProperty("message_thread_id");
  });

  it("sends a rich message into a topic and returns its id", async () => {
    const fetchMock = answer({ message_id: 9 });
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendRichMessage("T", 5, "<p>hi</p>", { inline_keyboard: [] }, { thread: 42 })).toBe(9);
    expect(sent(fetchMock).url).toBe("https://api.telegram.org/botT/sendRichMessage");
    expect(sent(fetchMock).body).toEqual({
      chat_id: 5,
      rich_message: { html: "<p>hi</p>" },
      message_thread_id: 42,
      reply_markup: { inline_keyboard: [] },
    });
  });

  it("edits a card in place as a rich message, keyboard included", async () => {
    const fetchMock = answer({});
    vi.stubGlobal("fetch", fetchMock);
    await editRichMessage("T", 5, 9, "<p>hi</p>", { inline_keyboard: [] });
    expect(sent(fetchMock).url).toBe("https://api.telegram.org/botT/editMessageText");
    expect(sent(fetchMock).body).toEqual({
      chat_id: 5,
      message_id: 9,
      rich_message: { html: "<p>hi</p>" },
      reply_markup: { inline_keyboard: [] },
    });
  });

  it("creates a topic and returns its thread id", async () => {
    const fetchMock = answer({ message_thread_id: 77, name: "x", icon_color: 7322096 });
    vi.stubGlobal("fetch", fetchMock);
    expect(await createForumTopic("T", 5, "Sandwich Shop · $14.00")).toBe(77);
    expect(sent(fetchMock).url).toBe("https://api.telegram.org/botT/createForumTopic");
    expect(sent(fetchMock).body).toEqual({ chat_id: 5, name: "Sandwich Shop · $14.00" });
  });

  it("renames and deletes a topic", async () => {
    const fetchMock = answer(true);
    vi.stubGlobal("fetch", fetchMock);
    await editForumTopic("T", 5, 42, "✅ A · $1.00");
    await deleteForumTopic("T", 5, 42);
    expect(sent(fetchMock, 0).body).toEqual({ chat_id: 5, message_thread_id: 42, name: "✅ A · $1.00" });
    expect(sent(fetchMock, 1).body).toEqual({ chat_id: 5, message_thread_id: 42 });
  });

  it("retireTopic renames the topic when Telegram refuses the delete", async () => {
    const refused = { ok: false, status: 400, text: async () => '{"ok":false,"description":"Bad Request: refused"}' };
    const fetchMock = vi.fn().mockResolvedValueOnce(refused).mockResolvedValue({ ok: true, json: async () => ({ ok: true, result: true }) });
    vi.stubGlobal("fetch", fetchMock);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await retireTopic("T", 5, 42, "🗑 A · $1.00")).toBe("renamed");
    expect(sent(fetchMock, 0).url).toBe("https://api.telegram.org/botT/deleteForumTopic");
    expect(sent(fetchMock, 1).body).toEqual({ chat_id: 5, message_thread_id: 42, name: "🗑 A · $1.00" });
    logged.mockRestore();
  });

  it("retireTopic reports failed when the rename is refused too", async () => {
    const refused = { ok: false, status: 400, text: async () => '{"ok":false,"description":"Bad Request: refused"}' };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(refused));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await retireTopic("T", 5, 42, "🗑 A · $1.00")).toBe("failed");
    expect(logged).toHaveBeenCalledWith("topic delete refused", expect.anything());
    logged.mockRestore();
  });

  it("reads the bot's username once per container", async () => {
    const fetchMock = answer({ username: "journey_bot" });
    vi.stubGlobal("fetch", fetchMock);
    expect(await botUsername("T")).toBe("journey_bot");
    expect(await botUsername("T")).toBe("journey_bot");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("sets one emoji reaction on a message", async () => {
    const fetchMock = answer(true);
    vi.stubGlobal("fetch", fetchMock);
    await setMessageReaction("T", 5, 9, "👀");
    expect(sent(fetchMock).url).toBe("https://api.telegram.org/botT/setMessageReaction");
    expect(sent(fetchMock).body).toEqual({ chat_id: 5, message_id: 9, reaction: [{ type: "emoji", emoji: "👀" }] });
  });

  it("setMessageReaction gives up after its timeout", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn().mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(setMessageReaction("T", 5, 9, "👀")).rejects.toThrow("timeout");
    expect(REACTION_TIMEOUT_MS).toBe(2000);
    expect(timeout).toHaveBeenCalledWith(REACTION_TIMEOUT_MS);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    timeout.mockRestore();
  });

  it("sets topic mode with setMySettings", async () => {
    const fetchMock = answer(true);
    vi.stubGlobal("fetch", fetchMock);
    await applyTopicSettings("T");
    expect(sent(fetchMock).url).toBe("https://api.telegram.org/botT/setMySettings");
    expect(sent(fetchMock).body).toEqual({
      has_topics_enabled: true,
      allows_users_to_create_topics: true,
      has_topic_sidebar: true,
    });
  });
});

describe("downloadTelegramFile", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gets file_path then downloads bytes from the file URL", async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          result: { file_path: "photos/x.jpg" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => jpeg.buffer,
      });
    vi.stubGlobal("fetch", fetchMock);

    const file = await downloadTelegramFile("tok", "file-id-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://api.telegram.org/bottok/getFile",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ file_id: "file-id-1" }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.telegram.org/file/bottok/photos/x.jpg",
    );
    expect(file.bytes.equals(Buffer.from(jpeg))).toBe(true);
    expect(file.mimeType).toBe("image/jpeg");
  });

  it("treats a .oga voice path as audio/ogg", async () => {
    const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          result: { file_path: "voice/file_1.oga" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => ogg.buffer,
      });
    vi.stubGlobal("fetch", fetchMock);

    const file = await downloadTelegramFile("tok", "voice-id");

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.telegram.org/file/bottok/voice/file_1.oga",
    );
    expect(file.bytes.equals(Buffer.from(ogg))).toBe(true);
    expect(file.mimeType).toBe("audio/ogg");
  });

  it("treats a .ogg path as audio/ogg", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          result: { file_path: "voice/file_2.ogg" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => new Uint8Array([1]).buffer,
      });
    vi.stubGlobal("fetch", fetchMock);

    const file = await downloadTelegramFile("tok", "voice-id");
    expect(file.mimeType).toBe("audio/ogg");
  });

  it("throws when getFile is not ok", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ok: false, description: "file not found" }),
      }),
    );

    await expect(downloadTelegramFile("tok", "missing")).rejects.toThrow(
      /getFile/i,
    );
  });
});

describe("message edits", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function telegramSays400(description: string) {
    const body = JSON.stringify({ ok: false, error_code: 400, description });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400, text: async () => body }));
  }

  it("treats Telegram's 'message is not modified' as done, so a retried tap does not fail", async () => {
    telegramSays400(
      "Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message",
    );
    await expect(editMessageReplyMarkup("tok", 1, 2, { inline_keyboard: [] })).resolves.toBeUndefined();
    await expect(editMessageText("tok", 1, 2, "Linked 1 of 2 to Maple Kiosk.")).resolves.toBeUndefined();
  });

  it("sends HTML with link previews off and keeps the buttons an edit passes", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, result: {} }) });
    vi.stubGlobal("fetch", fetchMock);
    const keyboard = [[{ text: "Back", callback_data: "r:l:0" }]];

    await sendMessage("tok", 1, "<b>Hi</b>", { inline_keyboard: keyboard }, { html: true });
    await editMessageText("tok", 1, 2, "<b>Hi</b>", keyboard, { html: true });
    await sendMessage("tok", 1, "plain");

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    const html = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };
    expect(bodies[0]).toEqual({ chat_id: 1, text: "<b>Hi</b>", ...html, reply_markup: { inline_keyboard: keyboard } });
    expect(bodies[1]).toEqual({ chat_id: 1, message_id: 2, text: "<b>Hi</b>", ...html, reply_markup: { inline_keyboard: keyboard } });
    expect(bodies[2]).toEqual({ chat_id: 1, text: "plain" });
  });

  it("escapes &, < and > for an HTML message", () => {
    expect(esc("Tom & Jerry <3 > 2")).toBe("Tom &amp; Jerry &lt;3 &gt; 2");
  });

  it("a refused call carries Telegram's status: the HTTP status, or ok=false's error_code", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 502, text: async () => "Bad Gateway" }));
    const gateway = await sendRichMessage("tok", 1, "<p>x</p>").catch((e: unknown) => e);
    expect(gateway).toBeInstanceOf(TelegramError);
    expect((gateway as TelegramError).status).toBe(502);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: false, error_code: 403, description: "Forbidden" }) }));
    expect(((await sendMessage("tok", 1, "x").catch((e: unknown) => e)) as TelegramError).status).toBe(403);
  });

  it("still throws any other refused edit", async () => {
    telegramSays400("Bad Request: message to edit not found");
    await expect(editMessageReplyMarkup("tok", 1, 2, { inline_keyboard: [] })).rejects.toThrow(/not found/);
    await expect(editMessageText("tok", 1, 2, "x")).rejects.toThrow(/not found/);
  });
});
