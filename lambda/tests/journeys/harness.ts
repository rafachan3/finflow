import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { retryWait } from "../../src/gemini.js";
import { closeHelpers, insertTransaction, resetData, sql, type TxSeed } from "../integration/db-helpers.js";
import { testDbUrl } from "../integration/env.js";

/**
 * The deployed handler, end to end, with every outside service faked:
 * Telegram and Gemini through MSW (any other request, or a payload the real
 * Telegram would refuse, fails the journey), S3
 * through aws-sdk-client-mock, Postgres as the throwaway test database.
 */

export const OWNER = 1001;
export const STRANGER = 2002;
const SECRET = "journey-secret";
export const BUCKET = "journey-receipts";

export function journeyConfig() {
  return {
    botToken: "journey-token",
    webhookSecret: SECRET,
    allowedChatIds: new Set([OWNER]),
    databaseUrl: testDbUrl(),
    geminiApiKey: "journey-key",
    bucketRules: "",
    receiptsBucket: BUCKET,
  };
}

type Sent = { method: string; body: Record<string, unknown>; failed: boolean; messageId?: number };

/** A button with no callback_data must be disabled; Telegram sends nothing when it is tapped. */
type Button = { text: string; callback_data?: string; style?: string; disabled?: object };
type Shown = { text: string; keyboard: Button[][]; thread?: number; rich?: true; html?: string };

/** file_id -> file_path of the media the next message carries; getFile knows nothing else. */
const telegram = {
  sent: [] as Sent[],
  failSends: 0,
  failStatus: 400,
  /** Sends that get no answer at all, as on a timeout or a reset connection. */
  dropSends: 0,
  /** The same for editMessageText only; editMessageReplyMarkup is never counted. */
  failEdits: 0,
  failEditStatus: 400,
  dropEdits: 0,
  files: {} as Record<string, string>,
  rejected: [] as string[],
  /** What each sent message shows now, after any edits, by message_id. */
  shown: new Map<number, Shown>(),
  nextMessageId: 1,
  /** When each sent message was sent, in Unix seconds, by message_id. */
  sentAt: new Map<number, number>(),
  /** Messages whose topic was deleted: no longer shown, but Telegram still accepts an edit of them. */
  inDeletedTopics: new Map<number, Shown>(),
  /** Deletes refused, as Telegram refuses a message older than 48 hours. */
  refuseDeletes: 0,
  /** Tap answers refused, as Telegram refuses one for a tap queued too long. */
  refuseAnswers: 0,
  /** Topic mode: a main-view message opens a topic first. */
  topicMode: false,
  /** The chat's open topics, by message_thread_id: their current name. */
  topics: new Map<number, string>(),
  /** The thread the owner's latest main-view message opened. */
  lastTopic: undefined as number | undefined,
  refuseTopicCreates: 0,
  refuseTopicDeletes: 0,
  refuseTopicEdits: 0,
  /** Reactions refused, as scripted rejections a journey takes back. */
  refuseReactions: 0,
  /** The accepted reaction emoji on each message, by message_id, in call order. */
  reactions: new Map<number, string[]>(),
  /** The message_id of the owner's latest message; never a topic notice. */
  lastOwnMessage: undefined as number | undefined,
};

/** ReactionTypeEmoji.emoji's allowed values, byte-for-byte as the Bot API docs list them. */
const REACTION_EMOJI = new Set(
  ("❤ 👍 👎 🔥 🥰 👏 😁 🤔 🤯 😱 🤬 😢 🎉 🤩 🤮 💩 🙏 👌 🕊 🤡 🥱 🥴 😍 🐳 ❤‍🔥 🌚 🌭 💯 🤣 ⚡ 🍌 🏆 💔 🤨 😐 🍓 🍾 💋 🖕 😈 " +
    "😴 😭 🤓 👻 👨‍💻 👀 🎃 🙈 😇 😨 🤝 ✍ 🤗 🫡 🎅 🎄 ☃ 💅 🤪 🗿 🆒 💘 🙉 🦄 😘 💊 🙊 😎 👾 🤷‍♂ 🤷 🤷‍♀ 😡").split(" "),
);

function threadOf(body: Record<string, unknown>): number | undefined {
  return typeof body.message_thread_id === "number" ? body.message_thread_id : undefined;
}

/** The topic calls the fake answers; all but createForumTopic must name an open topic. */
const TOPIC_CALLS = new Set(["createForumTopic", "editForumTopic", "deleteForumTopic"]);

const EDITS = new Set(["editMessageText", "editMessageReplyMarkup"]);

/** The two methods that send a message; failNextSends and dropNextSends count both. */
const SENDS = new Set(["sendMessage", "sendRichMessage"]);

function keyboardOf(body: Record<string, unknown>): Button[][] | undefined {
  return (body.reply_markup as { inline_keyboard?: Button[][] } | undefined)?.inline_keyboard;
}

/** The tags Telegram's HTML parse mode supports. */
const HTML_TAGS = new Set([
  "b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "span", "tg-spoiler",
  "a", "tg-emoji", "code", "pre", "blockquote",
]);
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"' };

/**
 * What an HTML message shows, as Telegram parses it: supported tags, closed
 * in order, and every `&`, `<` and `>` in the text escaped; else why it is refused.
 */
function parseHtml(text: string): { visible: string } | { error: string } {
  const open: string[] = [];
  let visible = "";
  const parts = /<(\/?)([a-z][a-z0-9-]*)(?:\s[^<>]*)?>|&(lt|gt|amp|quot|#\d+);|[<>&]|[^<>&]+/gi;
  for (const [whole, close, tag, entity] of text.matchAll(parts)) {
    if (tag !== undefined) {
      const name = tag.toLowerCase();
      if (!HTML_TAGS.has(name)) return { error: `unsupported tag <${name}>` };
      if (!close) open.push(name);
      else if (open.pop() !== name) return { error: `unexpected </${name}>` };
    } else if (entity !== undefined) {
      visible += ENTITIES[entity] ?? String.fromCodePoint(Number(entity.slice(1)));
    } else if (whole.length === 1 && "<>&".includes(whole)) {
      return { error: `unescaped ${whole}` };
    } else {
      visible += whole;
    }
  }
  return open.length > 0 ? { error: `unclosed <${open.at(-1)}>` } : { visible };
}

/** The text a message shows: HTML is parsed, plain text is as sent. */
function visibleText(body: Record<string, unknown>): string {
  const text = typeof body.text === "string" ? body.text : "";
  if (body.parse_mode !== "HTML") return text;
  const parsed = parseHtml(text);
  return "visible" in parsed ? parsed.visible : text;
}

const RICH_TAGS = new Set(["h3", "p", "b", "i", "br", "table", "tr", "th", "td", "details", "summary"]);
const RICH_MAX = 32_768;

/**
 * A rich message's HTML: only the card's tags, closed in order with `<br/>`
 * void, and every `&`, `<` and `>` in the text escaped; else why it is refused.
 * Deliberately stricter than Telegram: the 2026-11-27 trial found it accepts
 * all of these, but a rejection here fails the journey (afterEach), so a
 * rendering or escaping bug fails CI instead of reaching the owner garbled.
 */
function parseRich(html: string): string | null {
  const open: string[] = [];
  const parts = /<(\/?)([a-z][a-z0-9]*)(\/?)>|&(?:lt|gt|amp|quot|#\d+);|[<>&]|[^<>&]+/g;
  for (const [whole, close, name, selfClose] of html.matchAll(parts)) {
    if (name !== undefined) {
      if (!RICH_TAGS.has(name)) return `unsupported tag <${name}>`;
      if (name === "br" ? close || !selfClose : selfClose) return `<${name}> must be written ${name === "br" ? "<br/>" : `<${name}>`}`;
      if (name === "br") continue;
      if (!close) open.push(name);
      else if (open.pop() !== name) return `unexpected </${name}>`;
    } else if (whole.length === 1 && "<>&".includes(whole)) {
      return `unescaped ${whole}`;
    }
  }
  return open.length > 0 ? `unclosed <${open.at(-1)}>` : null;
}

/**
 * What a rich message shows as plain lines: a heading, paragraph or table row
 * ends a line, a row's cells are joined with " | ", `<br/>` breaks the line
 * (" / " inside a cell), inline tags vanish and entities are decoded.
 */
function richVisible(html: string): string {
  let out = "";
  let inCell = false;
  let rowHasCell = false;
  for (const [, tag, text] of html.matchAll(/<(\/?[a-z0-9]+\/?)>|([^<]+)/g)) {
    if (text !== undefined) {
      out += text.replace(/&(lt|gt|amp|quot|#\d+);/g, (_, e: string) => ENTITIES[e] ?? String.fromCodePoint(Number(e.slice(1))));
    } else if (tag === "/h3" || tag === "/p" || tag === "/tr" || tag === "/summary") {
      out += "\n";
    } else if (tag === "tr") {
      rowHasCell = false;
    } else if (tag === "td" || tag === "th") {
      if (rowHasCell) out += " | ";
      rowHasCell = inCell = true;
    } else if (tag === "/td" || tag === "/th") {
      inCell = false;
    } else if (tag === "br/") {
      out += inCell ? " / " : "\n";
    }
  }
  return out.replace(/\n$/, "");
}

/** A send or an edit whose body is a rich message's HTML. */
function isRich(method: string, body: Record<string, unknown>): boolean {
  return method === "sendRichMessage" || (method === "editMessageText" && body.rich_message !== undefined);
}

/** What a send or edit shows: HTML parsed or, for a rich message, its plain lines. */
function shownOf(method: string, body: Record<string, unknown>): Pick<Shown, "text" | "rich" | "html"> {
  if (!isRich(method, body)) return { text: visibleText(body) };
  const html = String((body.rich_message as { html?: unknown } | undefined)?.html ?? "");
  return { text: richVisible(html), rich: true, html };
}

/** The Bot API limits the real Telegram enforces with HTTP 400. */
function telegramViolation(method: string, body: Record<string, unknown>): string | null {
  const rich = isRich(method, body);
  if ((method === "sendMessage" || method === "editMessageText") && !rich) {
    if (body.parse_mode === "HTML") {
      const parsed = parseHtml(typeof body.text === "string" ? body.text : "");
      if ("error" in parsed) return `${method}: can't parse entities: ${parsed.error}`;
    }
    // The limit counts the text after entities parsing.
    const text = visibleText(body);
    if (text.length < 1 || text.length > 4096) return `${method}: text must be 1-4096 characters`;
  }
  if (rich) {
    const { html = "" } = shownOf(method, body);
    const error = parseRich(html);
    if (error) return `${method}: can't parse rich message: ${error}`;
    if (html.length > RICH_MAX) return `${method}: message is too long`;
  }
  for (const button of (keyboardOf(body) ?? []).flat()) {
    const bytes = Buffer.byteLength(button.callback_data ?? "", "utf8");
    const inert = button.disabled !== undefined && button.callback_data === undefined;
    if (!inert && (bytes < 1 || bytes > 64)) return `${method}: button callback_data must be 1-64 bytes`;
    if (!button.text) return `${method}: button text must not be empty`;
  }
  if (EDITS.has(method)) {
    const current = telegram.shown.get(Number(body.message_id)) ?? telegram.inDeletedTopics.get(Number(body.message_id));
    if (!current) return `${method}: message to edit not found`;
    const next = {
      text: rich ? shownOf(method, body).text : typeof body.text === "string" ? visibleText(body) : current.text,
      keyboard: keyboardOf(body) ?? (method === "editMessageText" ? [] : current.keyboard),
    };
    // Only what a reader sees counts: a rich message's thread, flag and html never change by an edit.
    if (JSON.stringify(next) === JSON.stringify({ text: current.text, keyboard: current.keyboard })) return `${method}: message is not modified`;
  }
  if (method === "answerCallbackQuery" && typeof body.text === "string" && body.text.length > 200) {
    return "answerCallbackQuery: text must be at most 200 characters";
  }
  if (method === "setMessageReaction") {
    const reaction = body.reaction as { type?: string; emoji?: string }[] | undefined;
    if (!reaction?.every((r) => r.type === "emoji" && REACTION_EMOJI.has(r.emoji ?? ""))) {
      return "setMessageReaction: REACTION_INVALID";
    }
  }
  const thread = threadOf(body);
  if ((SENDS.has(method) && thread !== undefined) || method === "editForumTopic" || method === "deleteForumTopic") {
    if (!telegram.topics.has(thread ?? -1)) return `${method}: message thread not found`;
  }
  if (TOPIC_CALLS.has(method) && method !== "deleteForumTopic") {
    const name = typeof body.name === "string" ? body.name : "";
    const min = method === "createForumTopic" ? 1 : 0;
    if (name.length < min || name.length > 128) return `${method}: name must be ${min}-128 characters`;
  }
  return null;
}

/** Requests no fake handles: blocked, and any left over fail the journey. */
const stray: string[] = [];

export function takeStrayRequests(): string[] {
  return stray.splice(0);
}

/** Payloads the real Telegram would refuse; any left over fail the journey. */
export function takeTelegramRejections(): string[] {
  return telegram.rejected.splice(0);
}

type GeminiCall = { model: string; kind: "extract" | "reask" | "patch" | "transcribe" };

/** Scripted Gemini: set `extract` / `patch` per journey. */
export const gemini = {
  calls: [] as GeminiCall[],
  /** Waits the retry code asked for between models; none are actually waited out. */
  delays: [] as number[],
  extract: undefined as unknown,
  patch: undefined as unknown,
  /** What a voice note says when it is read as a correction. */
  transcript: undefined as string | undefined,
  /** The answer to the second call for an expense that came back with no items; the extract answer again when unset. */
  reask: undefined as unknown,
  /** Every re-ask is refused with a 503, so the first answer is the only one. */
  reaskFails: false,
  overloaded: new Set<string>(),
  /** Models whose requests never answer; the bot can only give up on them. */
  hang: new Set<string>(),
  /** Requests left hanging right now, not yet given up on. */
  hanging: 0,
  /** The system instruction of the latest request, e.g. to read its Merchants: line. */
  lastSystem: "",
  /** The text parts of the latest request; an Edit's first is the card it corrects. */
  lastUserText: [] as string[],
  /** The merchants the latest extract request offered Gemini, without their aliases. */
  merchants(): string[] {
    const line = gemini.lastSystem.split("\n").find((l) => l.startsWith("Merchants: "));
    const list = line?.slice("Merchants: ".length) ?? "";
    return list === "(none)" ? [] : list.split(", ").map((m) => m.replace(/ \(also written: [^)]*\)$/, ""));
  },
};

function geminiReply(data: unknown) {
  return HttpResponse.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 },
  });
}

type GeminiRequest = {
  systemInstruction: { parts: { text: string }[] };
  contents: { parts: { text?: string }[] }[];
  generationConfig: { responseSchema: { properties: Record<string, unknown> } };
};

const server = setupServer(
  http.post("https://api.telegram.org/:bot/:method", async ({ request, params }) => {
    const method = String(params.method);
    const body = (await request.json()) as Record<string, unknown>;
    const violation = telegramViolation(method, body);
    if (violation) {
      telegram.rejected.push(violation);
      telegram.sent.push({ method, body, failed: true });
      return HttpResponse.json({ ok: false, description: `Bad Request: ${violation}` }, { status: 400 });
    }
    if (SENDS.has(method) && telegram.dropSends > 0) {
      telegram.dropSends--;
      telegram.sent.push({ method, body, failed: true });
      return HttpResponse.error();
    }
    if (method === "editMessageText" && telegram.dropEdits > 0) {
      telegram.dropEdits--;
      telegram.sent.push({ method, body, failed: true });
      return HttpResponse.error();
    }
    const failed = (SENDS.has(method) && telegram.failSends > 0) || (method === "editMessageText" && telegram.failEdits > 0);
    if (failed) {
      if (method === "editMessageText") telegram.failEdits--;
      else telegram.failSends--;
      telegram.sent.push({ method, body, failed });
      const status = method === "editMessageText" ? telegram.failEditStatus : telegram.failStatus;
      const description = status < 500 ? "Bad Request: refused" : "Bad Gateway";
      return HttpResponse.json({ ok: false, error_code: status, description }, { status });
    }
    if (SENDS.has(method)) {
      const messageId = telegram.nextMessageId++;
      telegram.sent.push({ method, body, failed, messageId });
      telegram.shown.set(messageId, { ...shownOf(method, body), keyboard: keyboardOf(body) ?? [], thread: threadOf(body) });
      telegram.sentAt.set(messageId, Math.floor(Date.now() / 1000));
      return HttpResponse.json({ ok: true, result: { message_id: messageId } });
    }
    if (method === "deleteMessage") {
      const id = Number(body.message_id);
      const refused = telegram.refuseDeletes > 0 ? "message can't be deleted" : telegram.shown.has(id) ? null : "message to delete not found";
      telegram.sent.push({ method, body, failed: refused !== null });
      if (refused) {
        if (telegram.refuseDeletes > 0) telegram.refuseDeletes--;
        return HttpResponse.json({ ok: false, description: `Bad Request: ${refused}` }, { status: 400 });
      }
      telegram.shown.delete(id);
      return HttpResponse.json({ ok: true, result: true });
    }
    if (method === "answerCallbackQuery" && telegram.refuseAnswers > 0) {
      telegram.refuseAnswers--;
      telegram.sent.push({ method, body, failed: true });
      return HttpResponse.json(
        { ok: false, description: "Bad Request: query is too old and response timeout expired or query ID is invalid" },
        { status: 400 },
      );
    }
    if (TOPIC_CALLS.has(method)) return topicCall(method, body);
    if (method === "setMessageReaction") return reactionCall(body);
    if (method === "getMe") {
      telegram.sent.push({ method, body, failed });
      return HttpResponse.json({ ok: true, result: { id: 1, is_bot: true, first_name: "Journey", username: "journey_bot" } });
    }
    telegram.sent.push({ method, body, failed });
    if (EDITS.has(method)) {
      const id = Number(body.message_id);
      const store = telegram.shown.has(id) ? telegram.shown : telegram.inDeletedTopics;
      const current = store.get(id)!;
      const keyboard = keyboardOf(body) ?? (method === "editMessageText" ? [] : current.keyboard);
      if (isRich(method, body)) {
        store.set(id, { ...current, ...shownOf(method, body), keyboard });
      } else if (method === "editMessageText") {
        // A plain text edit leaves no rich body behind.
        const { rich: _rich, html: _html, ...plain } = current;
        store.set(id, { ...plain, text: visibleText(body), keyboard });
      } else {
        store.set(id, { ...current, keyboard });
      }
    }
    if (method === "getFile") {
      const filePath = telegram.files[String(body.file_id)];
      if (!filePath) {
        const unknown = `getFile: no such file_id ${String(body.file_id)}`;
        telegram.rejected.push(unknown);
        return HttpResponse.json({ ok: false, description: `Bad Request: ${unknown}` }, { status: 400 });
      }
      return HttpResponse.json({ ok: true, result: { file_path: filePath } });
    }
    return HttpResponse.json({ ok: true, result: {} });
  }),
  http.get("https://api.telegram.org/file/:bot/*", () =>
    new HttpResponse(Buffer.from("journey-media")),
  ),
  http.post(
    "https://generativelanguage.googleapis.com/v1beta/models/:call",
    async ({ request, params }) => {
      const model = String(params.call).split(":")[0];
      const body = (await request.json()) as GeminiRequest;
      const props = body.generationConfig.responseSchema.properties;
      const system = body.systemInstruction.parts[0].text;
      const kind = props.transcript ? "transcribe" : !props.events ? "patch" : system.startsWith("You complete Canadian") ? "reask" : "extract";
      gemini.calls.push({ model, kind });
      if (kind === "reask" && gemini.reaskFails) {
        return HttpResponse.json({ error: { message: "overloaded" } }, { status: 503 });
      }
      if (gemini.hang.has(model)) {
        gemini.hanging++;
        request.signal.addEventListener("abort", () => gemini.hanging--, { once: true });
        // MSW rejects the fetch when its signal aborts; until then nothing answers.
        await new Promise(() => {});
      }
      gemini.lastSystem = system;
      gemini.lastUserText = body.contents[0].parts.flatMap((p) => (p.text === undefined ? [] : [p.text]));
      if (gemini.overloaded.has(model)) {
        return HttpResponse.json({ error: { message: "overloaded" } }, { status: 503 });
      }
      const data =
        kind === "transcribe"
          ? gemini.transcript === undefined
            ? undefined
            : { transcript: gemini.transcript }
          : kind === "patch" ? gemini.patch : kind === "reask" ? (gemini.reask ?? gemini.extract) : gemini.extract;
      if (data === undefined) {
        return HttpResponse.json(
          { error: { message: `no scripted ${kind} reply` } },
          { status: 400 },
        );
      }
      return geminiReply(data);
    },
  ),
);

/**
 * createForumTopic, editForumTopic and deleteForumTopic on a valid payload. A
 * scripted refusal is recorded as a rejection too, so a journey that scripts
 * one takes it back.
 */
function topicCall(method: string, body: Record<string, unknown>) {
  const counter = method === "createForumTopic" ? "refuseTopicCreates" : method === "deleteForumTopic" ? "refuseTopicDeletes" : "refuseTopicEdits";
  if (telegram[counter] > 0) {
    telegram[counter]--;
    const refused = `${method}: refused`;
    telegram.rejected.push(refused);
    telegram.sent.push({ method, body, failed: true });
    return HttpResponse.json({ ok: false, description: `Bad Request: ${refused}` }, { status: 400 });
  }
  telegram.sent.push({ method, body, failed: false });
  const name = String(body.name ?? "");
  if (method === "createForumTopic") {
    // Topic ids are message ids, as the topic's first (service) message.
    const thread = telegram.nextMessageId++;
    telegram.topics.set(thread, name);
    return HttpResponse.json({ ok: true, result: { message_thread_id: thread, name, icon_color: 7322096 } });
  }
  const thread = Number(body.message_thread_id);
  if (method === "editForumTopic") {
    // An empty name keeps the current one; the current name again is accepted.
    if (name) telegram.topics.set(thread, name);
  } else {
    telegram.topics.delete(thread);
    for (const [id, shown] of telegram.shown) {
      if (shown.thread !== thread) continue;
      telegram.shown.delete(id);
      telegram.inDeletedTopics.set(id, shown);
    }
  }
  return HttpResponse.json({ ok: true, result: true });
}

/** setMessageReaction on a valid payload; a scripted refusal is recorded as a rejection too. */
function reactionCall(body: Record<string, unknown>) {
  if (telegram.refuseReactions > 0) {
    telegram.refuseReactions--;
    const refused = "setMessageReaction: refused";
    telegram.rejected.push(refused);
    telegram.sent.push({ method: "setMessageReaction", body, failed: true });
    return HttpResponse.json({ ok: false, description: `Bad Request: ${refused}` }, { status: 400 });
  }
  telegram.sent.push({ method: "setMessageReaction", body, failed: false });
  const id = Number(body.message_id);
  const emoji = (body.reaction as { emoji: string }[]).map((r) => r.emoji);
  telegram.reactions.set(id, [...(telegram.reactions.get(id) ?? []), ...emoji]);
  return HttpResponse.json({ ok: true, result: true });
}

const realSleep = retryWait.sleep;

const s3 = mockClient(S3Client);

export function uploads() {
  return s3.commandCalls(PutObjectCommand).map((c) => c.args[0].input);
}

/** Registers the fakes and a clean database for every journey in the file. */
export function useJourneys(): void {
  beforeAll(() =>
    server.listen({
      onUnhandledRequest: (request, print) => {
        stray.push(`${request.method} ${request.url}`);
        print.error();
        // Logging alone lets the request through to the real network.
        throw new Error(`blocked unhandled request ${request.method} ${request.url}`);
      },
    }),
  );
  afterEach(() => {
    expect(takeStrayRequests(), "requests no fake handles").toEqual([]);
    expect(takeTelegramRejections(), "payloads Telegram would refuse").toEqual([]);
  });
  beforeEach(async () => {
    stray.length = 0;
    telegram.rejected = [];
    telegram.sent = [];
    telegram.failSends = 0;
    telegram.failStatus = 400;
    telegram.dropSends = 0;
    telegram.failEdits = 0;
    telegram.failEditStatus = 400;
    telegram.dropEdits = 0;
    telegram.files = {};
    telegram.shown = new Map();
    telegram.inDeletedTopics = new Map();
    telegram.nextMessageId = 1;
    telegram.sentAt = new Map();
    telegram.refuseDeletes = 0;
    telegram.refuseAnswers = 0;
    telegram.topicMode = false;
    telegram.topics = new Map();
    telegram.lastTopic = undefined;
    telegram.refuseTopicCreates = 0;
    telegram.refuseTopicDeletes = 0;
    telegram.refuseTopicEdits = 0;
    telegram.refuseReactions = 0;
    telegram.reactions = new Map();
    telegram.lastOwnMessage = undefined;
    gemini.calls = [];
    gemini.lastSystem = "";
    gemini.lastUserText = [];
    gemini.delays = [];
    retryWait.sleep = async (ms) => {
      gemini.delays.push(ms);
    };
    gemini.extract = undefined;
    gemini.patch = undefined;
    gemini.transcript = undefined;
    gemini.reask = undefined;
    gemini.reaskFails = false;
    gemini.overloaded = new Set();
    gemini.hang = new Set();
    gemini.hanging = 0;
    s3.reset();
    s3.on(PutObjectCommand).resolves({});
    await resetData();
  });
  afterAll(async () => {
    server.close();
    s3.restore();
    retryWait.sleep = realSleep;
    const db = await import("../../src/db.js");
    await db.closePool();
    await closeHelpers();
  });
}

export type Reply = {
  text: string;
  buttons: { text: string; data: string; style?: string }[];
  messageId?: number;
  /** The topic it was sent in; none in the main view. */
  thread?: number;
  /** An HTML message's text as sent, links included; for a rich message, its raw HTML. */
  html?: string;
  /** Set only for a rich message, whose `text` is its plain lines. */
  rich?: true;
};

function toReply(shown: Shown, messageId?: number, html = shown.html): Reply {
  return {
    text: shown.text,
    buttons: shown.keyboard.flat().map((b) => ({ text: b.text, data: b.callback_data ?? "", ...(b.style ? { style: b.style } : {}) })),
    messageId,
    ...(shown.thread !== undefined ? { thread: shown.thread } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(shown.rich ? { rich: true as const } : {}),
  };
}

export function labels(reply: Reply): string[] {
  return reply.buttons.map((b) => b.text);
}

type Result = { statusCode: number; body: string };

let updateId = 7000;
let callbackId = 0;
let last: unknown;

async function deliver(update: unknown, secret = SECRET): Promise<Result> {
  last = update;
  const sent = (update as { message?: { message_id: number; forum_topic_created?: unknown; forum_topic_edited?: unknown } }).message;
  if (sent && !sent.forum_topic_created && !sent.forum_topic_edited) telegram.lastOwnMessage = sent.message_id;
  const { handler } = await import("../../src/handler.js");
  const event = {
    headers: { "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update),
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2;
  // The deployed function's 60 s timeout, read off the (possibly fake) clock.
  const end = Date.now() + 60_000;
  const context = { getRemainingTimeInMillis: () => end - Date.now() } as Context;
  return (await handler(event, context)) as Result;
}

/**
 * Awaits a delivery while Gemini hangs, under fake timers: whenever a request
 * is left hanging, the clock jumps to the next timer, so only the bot's own
 * deadline ends the wait.
 */
export async function whileGeminiHangs<T>(delivery: Promise<T>): Promise<T> {
  let settled = false;
  void delivery.finally(() => (settled = true)).catch(() => {});
  const giveUp = Date.now() + 120_000;
  while (!settled) {
    if (Date.now() > giveUp) throw new Error("the bot never gave up on a hanging Gemini request");
    if (gemini.hanging > 0) await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return delivery;
}

/**
 * The scheduled nudge function, as EventBridge Scheduler invokes it: the
 * scheduled time in the payload. Resolves to what it returned, or rejects
 * with what it threw (the schedule then retries).
 */
export async function invokeNudge(scheduledTime: string) {
  const { handler } = await import("../../src/nudge.js");
  return handler({ scheduled_time: scheduledTime });
}

/** Unix seconds, as Telegram dates a message. */
const nowSeconds = () => Math.floor(Date.now() / 1000);

function message(fields: Record<string, unknown>, from = OWNER) {
  updateId++;
  return {
    update_id: updateId,
    message: { message_id: updateId, date: nowSeconds(), chat: { id: from }, ...fields },
  };
}

/** The fields that put a message in a topic; none for the main view. */
function inThread(thread: number | undefined) {
  return thread === undefined ? {} : { message_thread_id: thread, is_topic_message: true };
}

/**
 * Telegram's notice that a topic opened: a service message whose id is the
 * new topic's thread id.
 */
function topicCreated(name: string) {
  const update = message({});
  const thread = update.message.message_id;
  telegram.topics.set(thread, name);
  telegram.lastTopic = thread;
  return {
    ...update,
    message: {
      ...update.message,
      ...inThread(thread),
      forum_topic_created: { name, icon_color: 7322096, is_name_implicit: true },
    },
  };
}

/**
 * A message sent from the main view. In topic mode Telegram first opens a
 * topic named after its start and delivers the notice, then the message
 * inside that topic.
 */
async function fromMainView(fields: Record<string, unknown>, label: string): Promise<Result> {
  if (!telegram.topicMode) return deliver(message(fields));
  const notice = topicCreated(label.slice(0, 16));
  await deliver(notice);
  return deliver(message({ ...fields, ...inThread(notice.message.message_id) }));
}

/** A receipt photo; file_unique_id is stable for a stored file, so re-sending it repeats it. */
function receipt() {
  telegram.files = { "photo-large": "photos/file_1.jpg" };
  return [
    { file_id: "photo-small", file_unique_id: "photo-small-u", file_size: 10 },
    { file_id: "photo-large", file_unique_id: "photo-large-u", file_size: 900 },
  ];
}

function voiceFields(caption: string) {
  telegram.files = { "voice-1": "voice/file_2.oga" };
  const voice = { file_id: "voice-1", duration: 4 };
  return caption ? { voice, caption } : { voice };
}

/** The owner's side of the Telegram chat. */
export const chat = {
  text(text: string, from = OWNER) {
    return from === OWNER ? fromMainView({ text }, text) : deliver(message({ text }, from));
  },
  /**
   * A reply to a bot message, as Telegram sends one to a ForceReply prompt:
   * text, or a receipt photo with this caption.
   */
  reply(to: Reply, text: string, as: "text" | "photo" = "text") {
    // Telegram leaves `text` out of a replied-to rich message and carries its HTML in `rich_message`.
    const reply_to_message = {
      message_id: to.messageId,
      ...(to.rich ? { rich_message: { html: to.html } } : { text: to.text }),
      date: telegram.sentAt.get(to.messageId ?? -1),
      from: { id: 1, is_bot: true },
    };
    const fields = as === "photo" ? { photo: receipt(), caption: text } : { text };
    const thread = telegram.shown.get(to.messageId ?? -1)?.thread;
    return deliver(message({ ...fields, reply_to_message, ...inThread(thread) }));
  },
  photo(caption = "") {
    const photo = receipt();
    return fromMainView(caption ? { photo, caption } : { photo }, caption || "Photo");
  },
  voice(caption = "") {
    return fromMainView(voiceFields(caption), caption || "Voice message");
  },
  /** Topic mode on or off; off by default, the chat as it was before topics. */
  topicMode(on: boolean) {
    telegram.topicMode = on;
  },
  /** Messages sent inside an existing topic. */
  inTopic(thread: number) {
    const send = (fields: Record<string, unknown>) => deliver(message({ ...fields, ...inThread(thread) }));
    return {
      text: (text: string) => send({ text }),
      photo: (caption = "") => send(caption ? { photo: receipt(), caption } : { photo: receipt() }),
      voice: () => send(voiceFields("")),
    };
  },
  /** Only Telegram's notice that a topic opened, with no message after it. */
  topicNotice(name = "New topic") {
    return deliver(topicCreated(name));
  },
  /** Telegram's notice that a topic was renamed, delivered in that topic. */
  topicRenamedNotice(thread: number, name: string) {
    telegram.topics.set(thread, name);
    return deliver(message({ ...inThread(thread), forum_topic_edited: { name } }));
  },
  /** The thread the owner's latest main-view message opened; never a topic the bot created. */
  lastTopic(): number {
    if (telegram.lastTopic === undefined) throw new Error("no main-view message opened a topic");
    return telegram.lastTopic;
  },
  topicName(thread: number): string | undefined {
    return telegram.topics.get(thread);
  },
  topicExists(thread: number): boolean {
    return telegram.topics.has(thread);
  },
  /** The next n createForumTopic calls are refused. */
  refuseNextTopicCreates(n: number) {
    telegram.refuseTopicCreates = n;
  },
  /** The next n deleteForumTopic calls are refused. */
  refuseNextTopicDeletes(n: number) {
    telegram.refuseTopicDeletes = n;
  },
  /** The next n editForumTopic calls are refused. */
  refuseNextTopicEdits(n: number) {
    telegram.refuseTopicEdits = n;
  },
  /** The payloads of the bot's accepted calls to this Bot API method, in order. */
  calls(method: string): Record<string, unknown>[] {
    return telegram.sent.filter((s) => s.method === method && !s.failed).map((s) => s.body);
  },
  /** How many calls to this method the bot made, refused or dropped ones included. */
  attempts(method: string): number {
    return telegram.sent.filter((s) => s.method === method).length;
  },
  /** Every accepted call the bot made, of any method, in order. */
  history(): { method: string; body: Record<string, unknown> }[] {
    return telegram.sent.filter((s) => !s.failed).map(({ method, body }) => ({ method, body }));
  },
  /** The next n setMessageReaction calls are refused, as scripted rejections a journey takes back. */
  refuseNextReactions(n: number) {
    telegram.refuseReactions = n;
  },
  /** The accepted reaction emoji on this message, in order. */
  reactions(messageId: number): string[] {
    return telegram.reactions.get(messageId) ?? [];
  },
  /** The message_id of the owner's latest message, never a topic notice. */
  lastOwnMessage(): number {
    if (telegram.lastOwnMessage === undefined) throw new Error("the owner has sent no message");
    return telegram.lastOwnMessage;
  },
  /** Taps a button on the message as it shows now; Telegram sends that state with the tap. */
  tap(reply: Reply, label: string, from = OWNER) {
    const shown = telegram.shown.get(reply.messageId ?? -1);
    if (!shown) throw new Error(`not a message the bot sent: ${reply.text.split("\n")[0]}`);
    const button = shown.keyboard.flat().find((b) => b.text === label);
    if (!button) {
      throw new Error(`no "${label}" button on: ${shown.text.split("\n")[0]}`);
    }
    if (button.callback_data === undefined) throw new Error(`"${label}" is disabled: a tap sends nothing`);
    return chat.press(reply, button.callback_data, from);
  },
  /**
   * Edit or Fix date pressed on a card sent before cards in their own topic lost
   * those buttons: the data is `e:<id>` or `f:<id>`, the id read from its Discard button.
   */
  oldButton(reply: Reply, label: "Edit" | "Fix date") {
    const shown = telegram.shown.get(reply.messageId ?? -1);
    if (!shown) throw new Error(`not a message the bot sent: ${reply.text.split("\n")[0]}`);
    const discard = shown.keyboard.flat().find((b) => b.callback_data?.startsWith("d:"));
    if (!discard?.callback_data) throw new Error(`no Discard button on: ${shown.text.split("\n")[0]}`);
    return chat.press(reply, `${label === "Edit" ? "e" : "f"}:${discard.callback_data.slice(2)}`);
  },
  /**
   * A button with this callback data pressed on the message as it shows now:
   * a button an older screen of it drew, or data a client made up.
   */
  press(reply: Reply, data: string, from = OWNER) {
    const shown = telegram.shown.get(reply.messageId ?? -1);
    if (!shown) throw new Error(`not a message the bot sent: ${reply.text.split("\n")[0]}`);
    const markup = shown.keyboard.length > 0 ? { reply_markup: { inline_keyboard: shown.keyboard } } : {};
    return deliver({
      update_id: ++updateId,
      callback_query: {
        id: `cb-${++callbackId}`,
        data,
        // Telegram leaves `text` out of a rich message.
        message: { message_id: reply.messageId, chat: { id: from }, ...(shown.rich ? {} : { text: shown.text }), ...markup, ...inThread(shown.thread) },
      },
    });
  },
  /** Whether a sent message is still in the chat (not deleted). */
  exists(reply: Reply): boolean {
    return telegram.shown.has(reply.messageId ?? -1);
  },
  /** The next n deletes are refused, as for a message older than 48 hours. */
  refuseNextDeletes(n: number) {
    telegram.refuseDeletes = n;
  },
  /** The next n tap answers are refused, as for a tap that waited too long in Telegram's queue. */
  refuseNextAnswers(n: number) {
    telegram.refuseAnswers = n;
  },
  /** A sent message as it shows now, after any edits. */
  current(reply: Reply): Reply {
    return toReply(telegram.shown.get(reply.messageId!)!, reply.messageId);
  },
  /** Telegram resending an update, the last one by default, as it does when a webhook call times out. */
  retry(update: unknown = last) {
    return deliver(update);
  },
  /** The last update delivered, to resend later with `retry`. */
  lastUpdate(): unknown {
    return last;
  },
  withSecret(secret: string, text: string) {
    return deliver(message({ text }), secret);
  },
  /** The next n sends are answered with this HTTP error: a 4xx refusal by default, or a 5xx gateway error. */
  failNextSends(n: number, status = 400) {
    telegram.failSends = n;
    telegram.failStatus = status;
  },
  /** The next n sends get no answer (the connection drops). */
  dropNextSends(n: number) {
    telegram.dropSends = n;
  },
  /** The next n editMessageText calls are answered with this HTTP error; editMessageReplyMarkup is never counted. */
  failNextEdits(n: number, status = 400) {
    telegram.failEdits = n;
    telegram.failEditStatus = status;
  },
  /** The next n editMessageText calls get no answer (the connection drops). */
  dropNextEdits(n: number) {
    telegram.dropEdits = n;
  },
  /** Whether the latest message the owner received rings (no disable_notification). */
  rang(): boolean {
    const sent = telegram.sent.filter((s) => SENDS.has(s.method) && !s.failed);
    return sent[sent.length - 1]?.body.disable_notification !== true;
  },
  /** Bot messages the owner actually received, in order. */
  replies(): Reply[] {
    return telegram.sent
      .filter((s) => SENDS.has(s.method) && !s.failed)
      .map((s) =>
        toReply(
          { ...shownOf(s.method, s.body), keyboard: keyboardOf(s.body) ?? [], thread: threadOf(s.body) },
          s.messageId,
          s.body.parse_mode === "HTML" ? String(s.body.text) : undefined,
        ),
      );
  },
  last(): Reply {
    const all = chat.replies();
    return all[all.length - 1];
  },
  /** The short pop-up texts shown when a button is tapped. */
  acks(): string[] {
    return telegram.sent
      .filter((s) => s.method === "answerCallbackQuery")
      .map((s) => String(s.body.text ?? ""));
  },
};

export const ledger = {
  /** A Notion-style history row: a saved expense with no ingestion and no merchant. */
  async importRow(description: string): Promise<void> {
    await sql(
      `insert into transactions (occurred_on, type, amount, description, funding_source_id)
       values ('2026-07-01', 'expense', 9.99, $1,
               (select id from funding_sources where name = 'self'))`,
      [description],
    );
  },
  /** Saved transactions, as a history import writes them; their ids. */
  async add(...rows: TxSeed[]): Promise<string[]> {
    const ids: string[] = [];
    for (const row of rows) ids.push(await insertTransaction(row));
    return ids;
  },
  /**
   * A series the owner already tracks, with these payments linked; its keys
   * come from the first one, as the bot's Add takes them. Its id.
   */
  async track(name: string, cadence: string, ids: string[]): Promise<number> {
    const [{ id }] = await sql<{ id: number }>(
      `INSERT INTO recurring_series (name, kind, cadence, subcategory_id, income_source_id, from_account_id, to_account_id)
       SELECT $1, t.type, $2::recurring_cadence,
              (SELECT i.subcategory_id FROM transaction_items i WHERE i.transaction_id = t.id ORDER BY i.amount DESC LIMIT 1),
              t.income_source_id, t.from_account_id, t.to_account_id
       FROM transactions t WHERE t.id = $3::uuid
       RETURNING id`,
      [name, cadence, ids[0]],
    );
    await sql("UPDATE transactions SET recurring_series_id = $1 WHERE id = ANY($2::uuid[])", [id, ids]);
    return id;
  },
  /** Each transaction's series name and is_recurring, by description and date. */
  async links(): Promise<Record<string, { series: string | null; flagged: boolean }>> {
    const rows = await sql<{ key: string; series: string | null; flagged: boolean }>(
      `SELECT t.description || ' ' || t.occurred_on AS key, s.name AS series, t.is_recurring AS flagged
       FROM transactions t LEFT JOIN recurring_series s ON s.id = t.recurring_series_id`,
    );
    return Object.fromEntries(rows.map((r) => [r.key, { series: r.series, flagged: r.flagged }]));
  },
  ingestions() {
    return sql<{
      id: string;
      event_index: number;
      status: string;
      source: string;
      media_path: string | null;
      telegram_thread_id: number | null;
      card_message_id: number | null;
    }>(
      `select id::text, event_index, status, source, media_path, telegram_thread_id, card_message_id
       from ingestions order by created_at, event_index`,
    );
  },
  /** The topics the bot will tidy away, by thread. */
  utilityTopics() {
    return sql<{ thread_id: number; label: string }>("select thread_id, label from utility_topics order by thread_id");
  },
  /** Moves every tidy-up clock back, as if the topics opened this many seconds earlier. */
  async ageUtilityTopics(seconds: number): Promise<void> {
    await sql("update utility_topics set opened_at = opened_at - make_interval(secs => $1)", [seconds]);
  },
  transactions() {
    return sql<Record<string, unknown>>(
      `select t.occurred_on::text as date, t.type::text, t.amount::text,
              t.description, t.notes, m.name as merchant, f.name as funder,
              s.name as income_source, fa.name as from_account, a.name as account,
              (select count(*)::int from transaction_items i where i.transaction_id = t.id) as lines
       from transactions t
       left join merchants m on m.id = t.merchant_id
       left join funding_sources f on f.id = t.funding_source_id
       left join income_sources s on s.id = t.income_source_id
       left join accounts fa on fa.id = t.from_account_id
       left join accounts a on a.id = t.to_account_id
       order by t.created_at, t.amount`,
    );
  },
  items() {
    return sql<{ description: string; bucket: string }>(
      `select description, bucket::text from transaction_items order by description`,
    );
  },
  /** Each line's own tags, and its effective tags (its own plus its transaction's). */
  lineTags() {
    return sql<{ description: string; own: string[]; effective: string[] }>(
      `select i.description,
              array(select g.name::text from transaction_item_tags lt join tags g on g.id = lt.tag_id
                    where lt.transaction_item_id = i.id order by 1) as own,
              array(select g.name::text from tags g
                    where g.id in (select tag_id from transaction_item_tags where transaction_item_id = i.id)
                       or g.id in (select tag_id from transaction_tags where transaction_id = i.transaction_id)
                    order by 1) as effective
       from transaction_items i order by i.description`,
    );
  },
  /** Each line's own note, by description. */
  lineNotes() {
    return sql<{ description: string; note: string | null }>(
      `select description, note from transaction_items order by description`,
    );
  },
  /** Each transaction's whole-transaction tags, by type. */
  transactionTags() {
    return sql<{ type: string; tags: string[] }>(
      `select t.type::text,
              array(select g.name::text from transaction_tags tt join tags g on g.id = tt.tag_id
                    where tt.transaction_id = t.id order by 1) as tags
       from transactions t order by t.created_at`,
    );
  },
  /** Corrections to saved purchases, oldest first. */
  corrections() {
    return sql<{
      status: string;
      correction: string;
      transaction_id: string;
      telegram_update_id: number;
      has_before: boolean;
      has_after: boolean;
    }>(
      `select status, correction, transaction_id::text, telegram_update_id::float8 as telegram_update_id,
              before is not null as has_before, after is not null as has_after
       from transaction_corrections order by created_at`,
    );
  },
};

export function todayToronto(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A card's date as the owner reads it: `Nov 24`, with the year unless it is this year's (Toronto). */
export function shownDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const label = `${MONTHS[month - 1]} ${day}`;
  return year === Number(todayToronto().slice(0, 4)) ? label : `${label}, ${year}`;
}
