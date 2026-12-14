/** Vercel: вход в веб-панель, cookie-сессии, секрет планировщика, замки и бюджет времени. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasCronSecret } from "../src/app.js";
import { makeLoginToken, makeSession, readSession, useLoginToken, webhookSecret, COOKIE } from "../src/auth.js";
import { settings } from "../src/config.js";
import { Engine, type SendApi } from "../src/engine.js";
import { SOURCES, defaults } from "../src/sources/index.js";
import { MemoryStore } from "../src/store/memory.js";
import { createFetchHandler } from "../src/web.js";

const saved = { token: settings.botToken, allowed: settings.allowedUserIds, cron: settings.cronSecret };
beforeAll(() => {
  settings.botToken = "123:ABC";
  settings.allowedUserIds = new Set([42]);
});
afterAll(() => {
  settings.botToken = saved.token;
  settings.allowedUserIds = saved.allowed;
  settings.cronSecret = saved.cron;
});

const BASE = "https://parser.example.app";

describe("вход в веб-панель", () => {
  it("ссылка одноразовая, подделку и чужой ключ не принимает", async () => {
    const store = new MemoryStore();
    const t = makeLoginToken(42);
    expect(await useLoginToken(store, t)).toBe(42);
    expect(await useLoginToken(store, t)).toBeNull(); // второй раз нельзя
    const [uid, exp, nonce, sig] = makeLoginToken(42).split(".");
    expect(await useLoginToken(store, `7.${exp}.${nonce}.${sig}`)).toBeNull(); // подмена uid
    expect(await useLoginToken(store, makeLoginToken(42, -10))).toBeNull(); // устарела
    expect(uid).toBe("42");
  });

  it("сессия: подпись, выход везде", async () => {
    const store = new MemoryStore();
    const s = await makeSession(store, 42);
    expect(await readSession(store, `${COOKIE}=${s}`)).toBe(42);
    expect(await readSession(store, `${COOKIE}=${s.replace(/^42/, "43")}`)).toBeNull();
    await store.setMeta("panel_ver:42", "1");
    expect(await readSession(store, `${COOKIE}=${s}`)).toBeNull();
  });

  it("весь путь: ссылка → cookie → API → выход", async () => {
    const store = new MemoryStore();
    const engine = { runSub: async () => [0, "ок"] } as unknown as Engine;
    const h = createFetchHandler({ store, engine, botUsername: async () => "my_parser_bot" });
    const call = (path: string, init: RequestInit = {}) => h(new Request(BASE + path, init));

    expect((await call("/api/meta")).status).toBe(401);
    expect(await (await call("/api/public")).json()).toEqual({ bot: "my_parser_bot" });
    expect((await call("/")).headers.get("content-type")).toContain("text/html");

    // страница входа сама ничего не тратит, вход только по POST
    const t = makeLoginToken(42);
    expect((await call(`/login?t=${encodeURIComponent(t)}`)).status).toBe(200);
    const r = await call("/login", { method: "POST", body: new URLSearchParams({ t }), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    expect(r.status).toBe(303);
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    const jar = cookie.split(";")[0];

    const meta = await (await call("/api/meta", { headers: { cookie: jar } })).json();
    expect(meta.sources.length).toBeGreaterThan(3);
    const created = await call("/api/subs", { method: "POST", headers: { cookie: jar, "Content-Type": "application/json", origin: BASE }, body: JSON.stringify({ source: "olx", title: "Из браузера" }) });
    expect(created.status).toBe(200);
    // запись с чужого сайта отклоняется
    const evil = await call("/api/subs", { method: "POST", headers: { cookie: jar, origin: "https://evil.example" }, body: "{}" });
    expect(evil.status).toBe(403);

    // повтор той же ссылки не пускает
    expect((await call("/login", { method: "POST", body: new URLSearchParams({ t }) })).status).toBe(400);
    // чужому пользователю ссылка не поможет, даже подписанная
    expect((await call("/login", { method: "POST", body: new URLSearchParams({ t: makeLoginToken(7) }) })).status).toBe(400);

    expect((await call("/api/logout", { method: "POST", headers: { cookie: jar, origin: BASE } })).status).toBe(200);
    expect((await call("/api/meta", { headers: { cookie: jar } })).status).toBe(401);
  });
});

it("секрет планировщика и вебхука", () => {
  settings.cronSecret = "";
  expect(hasCronSecret(new Request(`${BASE}/api/cron`))).toBe(false);
  settings.cronSecret = "short";
  expect(hasCronSecret(new Request(`${BASE}/api/cron`, { headers: { authorization: "Bearer short" } }))).toBe(false); // короче 16 не принимаем
  settings.cronSecret = "0123456789abcdef-secret";
  expect(hasCronSecret(new Request(`${BASE}/api/cron`, { headers: { authorization: "Bearer 0123456789abcdef-secret" } }))).toBe(true);
  expect(hasCronSecret(new Request(`${BASE}/api/setup?key=0123456789abcdef-secret`))).toBe(true);
  expect(hasCronSecret(new Request(`${BASE}/api/cron`, { headers: { authorization: "Bearer wrong" } }))).toBe(false);
  expect(webhookSecret()).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
});

class FakeApi implements SendApi {
  messages: string[] = [];
  async sendPhoto() {}
  async sendMessage(_c: number, text: string) { this.messages.push(text); }
}

it("планировщик: замок от двойного запуска и бюджет времени", async () => {
  const store = new MemoryStore();
  await store.upsertUser(1, "D");
  const eng = new Engine(new FakeApi(), store);
  let calls = 0;
  const orig = SOURCES.olx.fetch;
  SOURCES.olx.fetch = async () => { calls++; await new Promise((r) => setTimeout(r, 30)); return []; };
  try {
    for (let i = 0; i < 5; i++) await store.addSub(1, "olx", `s${i}`, { ...defaults("olx"), ai: false }, 10);
    // две копии функции одновременно: вторая пропускает проход
    const [a, b] = await Promise.all([eng.cronRun(60), eng.cronRun(60)]);
    expect([a.skipped, b.skipped].sort()).toEqual([false, true]);
    expect(calls).toBe(5);
    // подписка уже в работе в другой копии: повторно не берём
    const sub = (await store.getSub(1))!;
    expect(await store.tryLock(`run:${sub.id}`, 60)).toBe(true);
    expect((await eng.runSub(sub))[1]).toBe("уже проверяю");
    await store.unlock(`run:${sub.id}`);
    // бюджет 0: ничего не берём, всё остаётся на следующий вызов
    for (const id of [1, 2, 3, 4, 5]) await store.markRun(id, "", true), (store.subs.get(id)!.lastRun = 0);
    const r = await eng.tick(0);
    expect(r).toEqual({ checked: 0, left: 5 });
  } finally {
    SOURCES.olx.fetch = orig;
  }
});

it("функция Vercel: планировщик и вебхук закрыты секретами", async () => {
  const { buildApp } = await import("../src/app.js");
  settings.cronSecret = "0123456789abcdef-secret";
  const app = buildApp(new MemoryStore());
  const get = (path: string, headers: Record<string, string> = {}) => app.handle(new Request(BASE + path, { headers }));
  expect((await get("/api/cron")).status).toBe(401);
  expect((await get("/api/setup")).status).toBe(401);
  const auth = { authorization: "Bearer 0123456789abcdef-secret" };
  expect(await (await get("/api/cron?wait=1", auth)).json()).toMatchObject({ ok: true, checked: 0, left: 0 });
  expect((await get("/api/cron", auth)).status).toBe(202);
  // чужой POST на вебхук без секретного заголовка Telegram отклоняется, до сети дело не доходит
  const hook = await app.handle(new Request(`${BASE}/api/telegram`, { method: "POST", body: JSON.stringify({ update_id: 1 }), headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "wrong" } }));
  expect(hook.status).toBe(401);
  expect((await get("/api/meta")).status).toBe(401);
});
