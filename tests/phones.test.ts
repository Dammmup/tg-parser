/** Номера телефонов: текст объявления, данные OLX, кнопка «Показать телефон» и открытие карточки из списка. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBot } from "../src/bot.js";
import { settings } from "../src/config.js";
import { Engine } from "../src/engine.js";
import { SOURCES, defaults } from "../src/sources/index.js";
import { extractPhones, normalizePhone } from "../src/phones.js";
import { BlockedError, SourceError } from "../src/sources/base.js";
import { fetchPhones, isGone, parseApi, parsePhones } from "../src/sources/olx.js";
import { MemoryStore } from "../src/store/memory.js";
import { makeItem } from "../src/types.js";
import { batchText, canRevealPhone, itemCaption, itemKb } from "../src/ui.js";

describe("номера в тексте", () => {
  it("разные записи одного номера", () => {
    for (const t of ["+7 701 123-45-67", "8 (701) 123 45 67", "87011234567", "тел.7011234567", "+7(701)123.45.67"]) expect(extractPhones(t)).toEqual(["+77011234567"]);
    expect(extractPhones("Звонить 87011234567 или +7 747 765 43 21, 8 701 123 45 67")).toEqual(["+77011234567", "+77477654321"]);
  });
  it("цены, размеры и id не номера", () => {
    for (const t of ["7 700 000 тг", "Цена 87 000 000", "размер 700 800 12 60", "160х200, 2026 г.", "ID: 404379675", "870112345678901", "карта 4400 7011 2345 6789", "12.87011234567"]) expect(extractPhones(t)).toEqual([]);
    expect(normalizePhone("+1 202 555 01 23")).toBeNull();
  });
});

describe("данные OLX", () => {
  const offer = (o: object) => parseApi({ data: [{ id: 1, url: "https://www.olx.kz/d/obyavlenie/a-ID1.html", title: "Диван", description: "", ...o }] })[0];
  it("номер из текста находится до обрезки описания", () => {
    const it0 = offer({ description: "x".repeat(3000) + "<br>тел 8 701 123 45 67", contact: { phone: true, chat: true } });
    expect(it0.description.length).toBe(1500);
    expect(it0.extra).toMatchObject({ phones: ["+77011234567"], hasPhone: true });
    expect(itemCaption(it0, "olx", "Даром")).toContain("📞 +77011234567");
    expect(canRevealPhone(it0)).toBe(false);
  });
  it("номер под кнопкой и только чат", () => {
    const hidden = offer({ contact: { phone: true } }), chat = offer({ contact: { phone: false } });
    expect(itemKb(hidden, 5).inline_keyboard[0][0]).toMatchObject({ callback_data: "ph:5" });
    expect(itemCaption(chat, "olx", "Даром")).toContain("только через чат OLX");
    expect(JSON.stringify(itemKb(chat, 5))).not.toContain("ph:5");
    const b = { userId: 1, subId: 1, title: "t", source: "olx", ids: [1, 2], total: 2, first: false };
    expect(batchText(b, [hidden, chat], 0)).toMatch(/номер в карточке[\s\S]*только чат/);
  });
  it("у других сайтов кнопки нет", () => {
    expect(canRevealPhone(makeItem({ id: "1", title: "a", url: "https://krisha.kz/a/show/1" }))).toBe(false);
    expect(canRevealPhone(makeItem({ id: "1", title: "a", url: "https://notolx.kz/1" }))).toBe(false);
  });
  it("снятым считается только прямой ответ OLX", () => {
    const inactive = '{"error":{"status":400,"title":"Bad Request","detail":"Ad is not active"}}';
    for (const [s, b] of [[410, "[]"], [404, "[]"], [400, inactive]] as const) expect(isGone(new SourceError("x", s, b))).toBe(true);
    // пустой 404 от посредника с неверным ключом, другая причина 400, ошибка сервера, таймаут, блокировка
    for (const [s, b] of [[404, ""], [404, "<html>404</html>"], [400, '{"error":{"detail":"Captcha required"}}'], [500, "[]"], [502, inactive]] as const) expect(isGone(new SourceError("x", s, b))).toBe(false);
    expect(isGone(new SourceError("сеть недоступна"))).toBe(false);
    expect(isGone(new BlockedError("403"))).toBe(false);
  });
  it("ответ limited-phones", async () => {
    expect(parsePhones({ data: { phones: ["870 112 34567", "870 112 34567"] } })).toEqual(["+77011234567"]);
    expect(parsePhones({ data: { phones: [] } })).toEqual([]);
    expect(() => parsePhones({ error: "x" })).toThrow();
    await expect(fetchPhones("1/../x")).rejects.toThrow();
  });
});

describe("бот", () => {
  const delay = settings.hostDelaySec;
  let calls: { method: string; payload: any }[], store: MemoryStore, bot: ReturnType<typeof createBot>, hits: string[], answer: () => Response, engine: Engine;
  beforeEach(async () => {
    settings.hostDelaySec = 0;
    settings.allowedUserIds.add(1);
    calls = []; hits = [];
    answer = () => new Response(JSON.stringify({ data: { phones: ["870 112 34567"] } }));
    vi.stubGlobal("fetch", async (u: string) => { hits.push(String(u)); return answer(); });
    store = new MemoryStore();
    engine = new Engine(null as any, store);
    bot = createBot("1:x", store, engine, { id: 9, is_bot: true, first_name: "b", username: "b" } as any);
    engine.api = bot.api as any;
    bot.api.config.use((async (_p: any, method: string, payload: any) => { calls.push({ method, payload }); return { ok: true, result: true }; }) as any);
    await store.addSent(1, 1, "olx", makeItem({ id: "404", title: "Матрас", url: "https://www.olx.kz/d/obyavlenie/m-ID4.html", extra: { hasPhone: true } }));
  });
  afterEach(() => { settings.hostDelaySec = delay; settings.allowedUserIds.delete(1); vi.unstubAllGlobals(); });

  const press = async (data: string, until: (m: string) => boolean) => {
    const from = { id: 1, is_bot: false, first_name: "Д" };
    await bot.handleUpdate({ update_id: 1, callback_query: { id: "1", from, chat_instance: "1", data, message: { message_id: 3, date: 1, chat: { id: 1, type: "private", first_name: "Д" }, text: "x" } } } as any);
    await vi.waitFor(() => expect(calls.some((c) => until(c.method))).toBe(true));
  };

  it("кнопка: один запрос, номер в карточке и в базе, второй раз OLX не спрашиваем", async () => {
    await press("ph:1", (m) => m === "editMessageText");
    expect(hits).toEqual(["https://www.olx.kz/api/v1/offers/404/limited-phones/"]);
    const edit = calls.find((c) => c.method === "editMessageText")!.payload;
    expect(edit.text).toContain("📞 +77011234567");
    expect(JSON.stringify(edit.reply_markup)).not.toContain("ph:1");
    expect((await store.getSent(1, 1))!.data.extra.phones).toEqual(["+77011234567"]);
    calls.length = 0;
    answer = () => new Response(JSON.stringify({ data: { status: "active" } }));
    await press("op:1", (m) => m === "sendMessage");
    expect(hits.slice(1)).toEqual(["https://www.olx.kz/api/v1/offers/404/"]); // телефон уже знаем, проверяем только само объявление
    expect(calls.find((c) => c.method === "sendMessage")!.payload.text).toContain("📞 +77011234567");
  });
  const inactive = () => new Response('{"error":{"status":400,"title":"Bad Request","detail":"Ad is not active"}}', { status: 400 });
  it("снятое объявление: «уже снято» при открытии, без ссылки и кнопки телефона; вернулось — пометка пропадает", async () => {
    answer = inactive;
    await press("op:1", (m) => m === "sendMessage");
    const p = calls.find((c) => c.method === "sendMessage")!.payload;
    expect(p.text).toContain("Уже снято");
    expect(JSON.stringify(p.reply_markup)).not.toMatch(/ph:1|olx\.kz/);
    const data = (await store.getSent(1, 1))!.data;
    expect(batchText({ userId: 1, subId: 1, title: "t", source: "olx", ids: [1], total: 1, first: false }, [data], 0)).toContain("🚫 уже снято");
    calls.length = 0;
    answer = () => new Response(JSON.stringify({ data: { status: "active" } }));
    await press("op:1", (m) => m === "sendMessage");
    expect(calls.find((c) => c.method === "sendMessage")!.payload.text).not.toContain("Уже снято");
  });
  it("кнопка телефона у снятого и у объявления без номера", async () => {
    answer = inactive;
    await press("ph:1", (m) => m === "editMessageText");
    expect(calls.find((c) => c.method === "editMessageText")!.payload.text).toContain("Уже снято");
    await store.addSent(1, 1, "olx", makeItem({ id: "405", title: "Стол", url: "https://www.olx.kz/d/obyavlenie/s-ID5.html" }));
    calls.length = 0;
    answer = () => new Response('{"data":{"phones":[]}}');
    await press("ph:2", (m) => m === "editMessageText");
    expect(calls.find((c) => c.method === "editMessageText")!.payload.text).toContain("только через чат OLX");
  });
  describe("новая находка", () => {
    const orig = SOURCES.olx.fetch;
    afterEach(() => { SOURCES.olx.fetch = orig; });
    const offer = (id: string) => makeItem({ id, title: "Стул", url: `https://www.olx.kz/d/obyavlenie/s-ID${id}.html`, price: 0, extra: { hasPhone: true } });
    const run = async (...ids: string[]) => {
      calls.length = 0; hits.length = 0;
      SOURCES.olx.fetch = async () => ids.map(offer);
      const sid = await store.addSub(1, "olx", "Стулья", { ...defaults("olx"), ai: false, city: "" }, 10);
      await engine.runSub((await store.getSub(sid))!);
      return calls.filter((c) => c.method === "sendMessage").map((c) => c.payload);
    };
    it("одиночная приходит сразу с номером, без кнопки", async () => {
      const [card] = await run("501");
      expect(card.text).toContain("📞 +77011234567");
      expect(JSON.stringify(card.reply_markup)).not.toContain('"ph:');
      expect(hits.length).toBe(1);
    });
    it("для списка номера не собираем", async () => {
      const [list] = await run("501", "502", "503");
      expect(list.text).toContain("номер в карточке");
      expect(hits).toEqual([]);
    });
    it("OLX отказал: карточка с кнопкой, и час сами не спрашиваем", async () => {
      answer = () => new Response("{}", { status: 429 });
      expect(JSON.stringify((await run("501"))[0].reply_markup)).toContain('"ph:');
      expect(hits.length).toBe(1);
      expect(JSON.stringify((await run("502"))[0].reply_markup)).toContain('"ph:');
      expect(hits).toEqual([]);
    });
    it("разовый сбой: карточка с кнопкой, следующую находку спрашиваем как обычно", async () => {
      const ok = answer;
      answer = () => new Response("oops", { status: 500 });
      expect(JSON.stringify((await run("501"))[0].reply_markup)).toContain('"ph:');
      answer = ok;
      expect((await run("502"))[0].text).toContain("📞 +77011234567");
    });
  });
  it("посредник, блокировка и сбой не превращаются в «уже снято»", async () => {
    for (const r of [() => new Response("", { status: 404 }), () => new Response("{}", { status: 403 }), () => new Response("oops", { status: 400 }), () => { throw new Error("timeout"); }]) {
      answer = r; calls.length = 0;
      await press("op:1", (m) => m === "sendMessage");
      expect(calls.find((c) => c.method === "sendMessage")!.payload.text).not.toContain("Уже снято");
    }
    expect((await store.getSent(1, 1))!.data.extra.gone).toBeUndefined();
  });
  it("открытие из списка сразу с номером", async () => {
    await press("op:1", (m) => m === "sendMessage");
    expect(calls.find((c) => c.method === "sendMessage")!.payload.text).toContain("📞 +77011234567");
  });
  it("OLX отказал: понятный ответ, без повторов, карточка всё равно открывается с кнопкой", async () => {
    answer = () => new Response("{}", { status: 429 });
    await press("ph:1", (m) => m === "sendMessage");
    expect(calls.find((c) => c.method === "sendMessage")!.payload.text).toContain("лимит или проверка");
    expect(hits.length).toBe(1);
    calls.length = 0;
    await press("op:1", (m) => m === "sendMessage");
    expect(JSON.stringify(calls.find((c) => c.method === "sendMessage")!.payload.reply_markup)).toContain("ph:1");
  });
});
