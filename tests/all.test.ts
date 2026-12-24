/** Тесты на образцах (страницы сайтов из облака недоступны, поэтому образцы собраны по известной вёрстке). */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setClient } from "../src/ai.js";
import { settings } from "../src/config.js";
import { Engine, type SendApi } from "../src/engine.js";
import { parseInput, WIZARDS } from "../src/presets.js";
import { parseProducts } from "../src/sources/arbuz.js";
import { parsePrice } from "../src/sources/base.js";
import { parseRows } from "../src/sources/goszakup.js";
import { parseApi as hhParse } from "../src/sources/hh.js";
import { SOURCES, defaults } from "../src/sources/index.js";
import { buildUrl as kolesaUrl, parsePage as kolesaParse } from "../src/sources/kolesa.js";
import { buildUrl as krishaUrl, parsePage as krishaParse } from "../src/sources/krisha.js";
import { checkUrl as olxCheck, parseApi as olxApi, parsePage as olxPage } from "../src/sources/olx.js";
import { MemoryStore } from "../src/store/memory.js";
import { makeItem, type Item } from "../src/types.js";
import { PAUSE_LABEL, RESUME_LABEL, batchKb, batchText, homeKb, itemCaption, itemKb, replyKb, when } from "../src/ui.js";
import { checkInitData, createWebHandler } from "../src/web.js";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
setClient(null); // без Groq в тестах

it("разбирает цены", () => {
  expect(parsePrice("32 500 000 〒")).toBe(32_500_000);
  expect(parsePrice("Бесплатно")).toBe(0);
  expect(parsePrice("Отдам даром")).toBe(0);
  expect(parsePrice("24 млн 〒")).toBe(24_000_000);
  expect(parsePrice("Договорная")).toBeNull();
});

describe("OLX", () => {
  it("API и фильтр «даром»", () => {
    const items = olxApi(JSON.parse(fx("olx_api.json")));
    expect(items.map((i) => i.id)).toEqual(["101", "102", "103", "104", "105"]);
    expect(items[0].price).toBe(0);
    expect(items[0].location.startsWith("Алматы")).toBe(true);
    expect(items[0].image).toContain("640x480");
    const src = SOURCES.olx;
    expect(src.filter(items, { ...defaults("olx"), max_price: 0 }).map((i) => i.id)).toEqual(["101"]); // котёнок, Астана, шкаф за 500 и магазин отсеяны
    expect(src.filter(items, { ...defaults("olx"), max_price: 1000 }).map((i) => i.id)).toEqual(["101", "103"]);
    expect(src.filter(items, { ...defaults("olx"), max_price: 1000, pickup: true }).map((i) => i.id)).toEqual(["101", "103"]);
  });
  it("страница поиска", () => {
    const items = olxPage(fx("olx_page.html"));
    expect(items.map((i) => i.id)).toEqual(["201", "202"]);
    expect(items[0].price).toBe(0);
    expect(items[1].price).toBe(35000);
  });
  it("проверка ссылки", () => {
    expect(olxCheck("https://www.olx.kz/almaty/q-диван/")).toBeTruthy();
    expect(() => olxCheck("https://evil.example/olx.kz")).toThrow();
    expect(() => olxCheck("https://www.olx.kz/search/?q=1")).toThrow();
  });
});

it("Krisha", () => {
  const items = krishaParse(fx("krisha.html"));
  expect(items.map((i) => i.id)).toEqual(["700111", "700112"]);
  expect(items[0].price).toBe(32_500_000);
  expect(items[0].url).toBe("https://krisha.kz/a/show/700111");
  expect(items[1].price).toBe(24_000_000);
  const url = krishaUrl({ deal: "prodazha", type: "kvartiry", city: "almaty", rooms: ["2"], max_price: 40_000_000, owner_only: true });
  expect(url.startsWith("https://krisha.kz/prodazha/kvartiry/almaty/?")).toBe(true);
  expect(url).toContain("das%5Bprice%5D%5Bto%5D=40000000");
  expect(url).toContain("das%5Bwho%5D=1");
});

it("Kolesa", () => {
  const items = kolesaParse(fx("kolesa.html"));
  expect(items.map((i) => i.id)).toEqual(["180001", "180002"]);
  const a = items[0];
  expect(a.price).toBe(11_500_000);
  expect(a.extra.year).toBe(2018);
  expect(a.extra.mileage).toBe(98000);
  expect(a.location).toBe("Алматы");
  expect(a.extra.marketKey).toBe("toyota camry|2018");
  expect(items[1].extra.marketKey).toBe("toyota camry|2018");
  expect(kolesaUrl({ make: "Toyota", model: "Camry", city: "almaty", year_from: 2015 }).startsWith("https://kolesa.kz/cars/toyota/camry/almaty/?year%5Bfrom%5D=2015")).toBe(true);
});

it("hh, госзакуп, arbuz", () => {
  const v = hhParse(JSON.parse(fx("hh.json")))[0];
  expect(v.price).toBe(800000);
  expect(v.priceText).toContain("на руки");
  expect(v.description).not.toContain("highlighttext");
  const rows = parseRows([
    { id: 5, numberAnno: "123-1", nameRu: "Поставка мебели", totalSum: 1500000, publishDate: "2026-12-12" },
    { id: 6, number_anno: "124-1", name_ru: "Ремонт", total_sum: "200000" },
  ]);
  expect(rows.map((r) => r.title)).toEqual(["Поставка мебели", "Ремонт"]);
  expect(rows[1].price).toBe(200000);
  const items = parseProducts(JSON.parse(fx("arbuz.json")));
  expect(items[0].extra.discount).toBe(58);
  expect(items[2].title).toBe('Сыр "Российский"');
  expect(SOURCES.arbuz.filter(items, { min_discount: 40 }).map((i) => i.id)).toEqual(["1"]); // сыр недоступен, хлеб без скидки
});

it("мастер: ввод текстом и заголовки", () => {
  expect(parseInput("number", "15 млн")).toBe(15_000_000);
  expect(parseInput("number", "300к")).toBe(300_000);
  expect(() => parseInput("number", "много")).toThrow();
  expect(parseInput("list", "диван, Шкаф")).toEqual(["диван", "шкаф"]);
  expect(WIZARDS["krisha:flat"].title({ rooms: ["4", "5.100"], max_price: 40_000_000 })).toBe("Квартира 4+5к до 40 млн");
  expect(WIZARDS["kolesa:car"].title({ make: "lada-vaz", model: "granta", year_from: 2018 })).toBe("Lada-Vaz Granta от 2018");
});

it("цветные кнопки и карточка", () => {
  const home = homeKb().inline_keyboard.flat();
  expect(home.find((b) => b.text === "📋 Мои подписки")).toMatchObject({ style: "primary", callback_data: "subs" });
  const item = makeItem({ id: "1", title: "Диван <даром>", url: "https://www.olx.kz/d/1", price: 0, location: "Алматы", description: "x".repeat(3000), published: "2026-12-13T05:00:00Z", extra: { hasPhone: false } });
  const k = itemKb(item, 7).inline_keyboard;
  expect(k[0][0]).toMatchObject({ style: "primary", url: item.url });
  expect(k[1][0]).toMatchObject({ style: "success", callback_data: "it:7:s" });
  expect(k[1][2]).toMatchObject({ style: "danger", callback_data: "it:7:x" });
  const cap = itemCaption(item, "olx", "Даром", 1024);
  expect(cap.length).toBeLessThanOrEqual(1024);
  expect(cap).toContain("&lt;даром&gt;");
  expect(cap).toContain("13.12 10:00"); // время по Алматы (UTC+5)
  expect(when("2026-12-13 10:00")).toBe("13.12 10:00");
});

it("список находок по 5 с листанием и кнопка паузы", async () => {
  const items = Array.from({ length: 12 }, (_, i) => makeItem({ id: String(i), title: `Стул ${i + 1}`, url: `https://www.olx.kz/d/${i}`, price: 1000 * (i + 1), location: "Алматы" }));
  const b = { userId: 1, subId: 3, title: "Стулья", source: "olx", ids: items.map((_, i) => 100 + i), total: 12, first: false };
  const p0 = batchText(b, items.slice(0, 5), 0);
  expect(p0).toContain("новых <b>12</b>");
  expect(p0).toContain("Стул 5");
  expect(p0).not.toContain("Стул 6");
  expect(p0).toContain("Страница 1 из 3");
  const k0 = batchKb(100, b, 0).inline_keyboard;
  expect(k0[0].map((x) => x.text)).toEqual(["1", "2", "3", "4", "5"]);
  expect(k0[0][0]).toMatchObject({ callback_data: "op:100" });
  expect(k0[1][0]).toMatchObject({ callback_data: "noop" }); // назад некуда
  expect(k0[1][2]).toMatchObject({ callback_data: "pg:100:1" });
  const k2 = batchKb(100, b, 2).inline_keyboard;
  expect(k2[0].map((x) => x.text)).toEqual(["11", "12"]);
  expect(k2[1][0]).toMatchObject({ callback_data: "pg:100:1" });
  expect(k2[1][2]).toMatchObject({ callback_data: "noop" });
  expect(batchText(b, items.slice(10), 2)).toContain("<b>11.</b>");
  // два объявления: одна страница, без кнопок листания
  expect(batchKb(100, { ids: [1, 2] }, 0).inline_keyboard.length).toBe(1);

  const kb = replyKb(false);
  expect(kb.keyboard[0][0]).toMatchObject({ text: PAUSE_LABEL });
  expect(kb.is_persistent).toBe(true);
  expect(replyKb(true).keyboard[0][0]).toMatchObject({ text: RESUME_LABEL });

  // движок: 12 новых приходят одним сообщением, сохраняются все и открываются по номеру
  const store = new MemoryStore();
  await store.upsertUser(1, "Дамир");
  const api = new FakeApi();
  const eng = new Engine(api, store);
  SOURCES.olx.fetch = async () => items;
  const sid = await store.addSub(1, "olx", "Стулья", { ...defaults("olx"), ai: false, mode: "any", city: "", max_price: 100000 }, 10);
  const [sent] = await eng.runSub((await store.getSub(sid))!);
  expect(sent).toBe(12);
  expect(api.messages.length).toBe(1);
  expect(api.messages[0]).toContain("Страница 1 из 3");
  const saved = await store.recentSent(1, 50);
  expect(saved.length).toBe(12);
  const meta = JSON.parse((await store.getMeta(`batch:${Math.min(...saved.map((x) => x.id))}`))!);
  expect(meta.ids.length).toBe(12);
});

// ---------- подпись initData ----------
function sign(data: Record<string, string>, token: string): string {
  const check = Object.keys(data).sort().map((k) => `${k}=${data[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  return new URLSearchParams({ ...data, hash: createHmac("sha256", secret).update(check).digest("hex") }).toString();
}
const nowS = () => String(Math.floor(Date.now() / 1000));

it("проверяет initData", () => {
  const token = "123:ABC";
  const data = { auth_date: nowS(), query_id: "q", user: JSON.stringify({ id: 42, first_name: "Дамир" }) };
  expect(checkInitData(sign(data, token), token)?.id).toBe(42);
  expect(checkInitData(sign(data, token), "999:OTHER")).toBeNull();
  expect(checkInitData(sign({ ...data, auth_date: String(Number(nowS()) - 3 * 86400) }, token), token)).toBeNull();
});

// ---------- движок целиком на фальшивом сайте и фальшивом боте ----------
class FakeApi implements SendApi {
  photos: string[] = [];
  messages: string[] = [];
  async sendPhoto(_c: number, _p: string, o?: Record<string, unknown>) { this.photos.push(String(o?.caption)); }
  async sendMessage(_c: number, text: string) { this.messages.push(text); }
}

it("движок: первые находки, без повторов, новое, выгодные машины", async () => {
  const store = new MemoryStore();
  await store.upsertUser(1, "Дамир");
  const api = new FakeApi();
  const eng = new Engine(api, store);

  const pages: Item[][] = [olxApi(JSON.parse(fx("olx_api.json")))];
  SOURCES.olx.fetch = async () => pages.at(-1)!;
  const sid = await store.addSub(1, "olx", "Даром", { ...defaults("olx"), ai: false, max_price: 1000 }, 10);
  let [sent, status] = await eng.runSub((await store.getSub(sid))!);
  expect(sent).toBe(2);
  expect(status).toContain("отправлено 2");
  // две находки пришли одним списком, а не двумя карточками
  expect(api.photos.length).toBe(0);
  expect(api.messages.length).toBe(1);
  expect(api.messages[0]).toContain("работает");
  expect(api.messages[0]).toContain("<b>1.</b>");
  expect(api.messages[0]).toContain("<b>2.</b>");
  // второй проход: ничего нового
  [sent] = await eng.runSub((await store.getSub(sid))!);
  expect(sent).toBe(0);
  // появилось новое объявление
  pages.push([...pages[0], makeItem({ id: "106", title: "Комод даром", url: "https://www.olx.kz/x", price: 0, location: "Алматы", description: "самовывоз" })]);
  [sent] = await eng.runSub((await store.getSub(sid))!);
  expect(sent).toBe(1);
  expect(api.messages.at(-1)).toContain("Комод");

  // Kolesa: рынок из 8 объявлений по ~11.5 млн, новое за 8.2 млн отмечается как выгодное
  for (let n = 0; n < 8; n++) await store.addMarket("toyota camry|2018", `m${n}`, 11_000_000 + n * 100_000);
  const cars = kolesaParse(fx("kolesa.html"));
  SOURCES.kolesa.fetch = async () => cars;
  const ksid = await store.addSub(1, "kolesa", "Camry", { ...defaults("kolesa"), deals_only: true }, 10);
  [sent] = await eng.runSub((await store.getSub(ksid))!);
  expect(sent).toBe(1);
  const card = api.messages.at(-2)!;
  expect(card).toContain("8 200 000");
  expect(card).toContain("ниже рынка");
  expect(card).not.toContain("11 500 000");
});

it("ошибка сайта: одно предупреждение в сутки", async () => {
  const { BlockedError } = await import("../src/sources/base.js");
  const store = new MemoryStore();
  const api = new FakeApi();
  const eng = new Engine(api, store);
  SOURCES.krisha.fetch = async () => { throw new BlockedError("krisha.kz показал проверку «вы не робот»"); };
  const sid = await store.addSub(1, "krisha", "Квартира", defaults("krisha"), 10);
  const [, status] = await eng.runSub((await store.getSub(sid))!);
  await eng.runSub((await store.getSub(sid))!);
  expect(status).toContain("сайт не пустил");
  expect(api.messages.length).toBe(1);
  expect(api.messages[0]).toContain("не обхожу");
});

// ---------- API Mini App ----------
describe("API Mini App", () => {
  let base = "";
  const server = createServer();
  const saved = { token: settings.botToken, allowed: settings.allowedUserIds };
  beforeAll(async () => {
    settings.botToken = "123:ABC";
    settings.allowedUserIds = new Set([42]);
    const fakeEngine = { runSub: async () => [0, "ок"] } as unknown as Engine;
    server.on("request", createWebHandler(new MemoryStore(), fakeEngine));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    settings.botToken = saved.token;
    settings.allowedUserIds = saved.allowed;
  });

  it("доступ, создание, правка, статика", async () => {
    expect((await fetch(`${base}/api/meta`)).status).toBe(401);
    const good = sign({ auth_date: nowS(), user: JSON.stringify({ id: 42, first_name: "D" }) }, "123:ABC");
    const stranger = sign({ auth_date: nowS(), user: JSON.stringify({ id: 7 }) }, "123:ABC");
    expect((await fetch(`${base}/api/meta`, { headers: { "X-Telegram-Init-Data": stranger } })).status).toBe(403);
    const h = { "X-Telegram-Init-Data": good, "Content-Type": "application/json" };
    const meta = await (await fetch(`${base}/api/meta`, { headers: h })).json();
    expect(new Set(meta.sources.map((s: any) => s.key))).toEqual(new Set(["olx", "krisha", "kolesa", "hh", "goszakup", "arbuz"]));
    let r = await fetch(`${base}/api/subs`, { method: "POST", headers: h, body: JSON.stringify({ source: "olx", title: "Тест", params: { max_price: "1000", pickup: true, bogus: 1 } }) });
    const sub = await r.json();
    expect(r.status).toBe(200);
    expect(sub.params.max_price).toBe(1000);
    expect(sub.params.pickup).toBe(true);
    expect(sub.params.bogus).toBeUndefined();
    expect(sub.interval_min).toBe(settings.defaultIntervalMin);
    r = await fetch(`${base}/api/subs`, { method: "POST", headers: h, body: JSON.stringify({ source: "olx", params: { url: "https://evil.example/" } }) });
    expect(r.status).toBe(400);
    r = await fetch(`${base}/api/subs/${sub.id}`, { method: "PATCH", headers: h, body: JSON.stringify({ active: false, interval_min: 1 }) });
    const upd = await r.json();
    expect(upd.active).toBe(false);
    expect(upd.interval_min).toBe(5);
    const stats = await (await fetch(`${base}/api/stats`, { headers: h })).json();
    expect(stats).toMatchObject({ subs: 1, active: 0, today: 0, saved: 0 });
    expect((await fetch(`${base}/webapp/`)).status).toBe(200);
    expect((await fetch(`${base}/webapp/static/app.js`)).status).toBe(200);
    expect((await fetch(`${base}/webapp/static/..%2F..%2Fpackage.json`)).status).toBe(404);
  });
});
