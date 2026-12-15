import { afterEach, describe, expect, it } from "vitest";
import { viaRelay } from "../src/sources/base.js";
import { buildApp } from "../src/app.js";
import { MemoryStore } from "../src/store/memory.js";
import { settings } from "../src/config.js";

describe("казахстанский посредник", () => {
  afterEach(() => {
    delete process.env.FETCH_RELAY_URL;
    delete process.env.FETCH_RELAY_KEY;
  });

  it("без FETCH_RELAY_URL ходит напрямую", () => {
    expect(viaRelay("https://www.olx.kz/api/v1/offers/")).toEqual({ url: "https://www.olx.kz/api/v1/offers/", headers: {} });
  });

  it("OLX и Krisha идут через посредника с ключом", () => {
    process.env.FETCH_RELAY_URL = "https://relay.example.kz/r.php";
    process.env.FETCH_RELAY_KEY = "k".repeat(40);
    const r = viaRelay("https://www.olx.kz/api/v1/offers/?limit=5");
    expect(r.url).toBe("https://relay.example.kz/r.php?u=" + encodeURIComponent("https://www.olx.kz/api/v1/offers/?limit=5"));
    expect(r.headers).toEqual({ "X-Relay-Key": "k".repeat(40) });
    expect(viaRelay("https://krisha.kz/prodazha/").url).toContain("relay.example.kz");
  });

  it("остальные сайты не трогает", () => {
    process.env.FETCH_RELAY_URL = "https://relay.example.kz/r.php";
    for (const u of ["https://kolesa.kz/cars/", "https://arbuz.kz/", "https://api.hh.ru/vacancies", "https://notolx.kz/"]) {
      expect(viaRelay(u).url).toBe(u);
    }
  });
});

describe("long polling после buildApp", () => {
  it("buildApp не создаёт обработчик вебхука заранее, поэтому bot.start() не падает", async () => {
    const savedToken = settings.botToken;
    settings.botToken = "123:ABC";
    const app = buildApp(new MemoryStore(), { id: 1, is_bot: true, first_name: "t", username: "t_bot" } as any);
    settings.botToken = savedToken;
    // без сети: первый же вызов Telegram падает, start() сразу завершается этой ошибкой
    app.bot.api.config.use(async () => {
      throw new Error("offline");
    });
    const err = await app.bot.start().then(() => null, (e: Error) => e);
    expect(err?.message).not.toMatch(/already started the bot via webhooks/);
    expect(err?.message).toMatch(/offline/);
  });
});
