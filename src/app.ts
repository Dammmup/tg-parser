/**
 * Сборка всего приложения для работы без постоянного процесса (Vercel):
 * вебхук Telegram, проверка подписок по расписанию, первичная настройка и веб-часть.
 *
 *   POST /api/telegram  — вебхук бота (Telegram шлёт секрет в заголовке)
 *   GET  /api/cron      — один проход планировщика в фоне (Vercel Cron или внешний пингер, Authorization: Bearer CRON_SECRET)
 *   GET  /api/setup     — поставить вебхук, команды и кнопку меню (?key=CRON_SECRET)
 *   остальное           — веб-панель, Mini App и их API (web.ts)
 */
import { timingSafeEqual } from "node:crypto";
import { webhookCallback, type Bot } from "grammy";
import type { BotFullInfo } from "grammy/types";
import { webhookSecret } from "./auth.js";
import { background } from "./bg.js";
import { COMMANDS, createBot } from "./bot.js";
import { settings } from "./config.js";
import { Engine } from "./engine.js";
import { MemoryStore } from "./store/memory.js";
import { MongoStore } from "./store/mongo.js";
import type { Store } from "./store/types.js";
import { createFetchHandler } from "./web.js";

export interface App {
  store: Store;
  engine: Engine;
  bot: Bot;
  handle: (req: Request) => Promise<Response>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

/** Секрет из заголовка Authorization: Bearer … или параметра ?key=… */
export function hasCronSecret(req: Request): boolean {
  const s = settings.cronSecret;
  if (!s || s.length < 16) return false;
  const auth = req.headers.get("authorization") ?? "";
  const key = new URL(req.url).searchParams.get("key") ?? "";
  return auth === `Bearer ${s}` || key === s;
}

/** Ставит вебхук, команды, описание и кнопку меню. Вызывается из /api/setup и при локальном запуске. */
export async function configureBot(bot: Bot, store: Store, opts: { webhook: boolean }) {
  await bot.init();
  await store.setMeta("bot_username", bot.botInfo.username ?? "");
  await store.setMeta("bot_info", JSON.stringify(bot.botInfo));
  await bot.api.setMyCommands(COMMANDS);
  await bot.api.setMyShortDescription("Слежу за OLX, Krisha, Kolesa, hh и госзакупом. Отбор делает ИИ.").catch(() => undefined);
  if (settings.hasWebapp) {
    await bot.api.setChatMenuButton({ menu_button: { type: "web_app", text: "Приложение", web_app: { url: `${settings.webappUrl}/webapp/` } } });
  } else {
    await bot.api.setChatMenuButton({ menu_button: { type: "commands" } });
  }
  if (opts.webhook) {
    if (!settings.hasWebapp) throw new Error("Нет публичного https-адреса: задай WEBAPP_URL");
    const url = `${settings.webappUrl}/api/telegram`;
    await bot.api.setWebhook(url, { secret_token: webhookSecret(), allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
    return { webhook: url, bot: bot.botInfo.username };
  }
  return { webhook: null, bot: bot.botInfo.username };
}

export async function openStore(): Promise<Store> {
  if (settings.mongoUri) return MongoStore.connect(settings.mongoUri, settings.mongoDb);
  // на Vercel память живёт до следующего холодного старта: без базы подписки молча пропадали бы
  if (settings.onVercel) throw new Error("не задан MONGODB_URI (на Vercel нужна MongoDB)");
  console.warn("MONGODB_URI не задан: данные хранятся в памяти и пропадут при перезапуске.");
  return new MemoryStore();
}

export function buildApp(store: Store, botInfo?: BotFullInfo): App {
  const engine = new Engine({ sendMessage: async () => undefined, sendPhoto: async () => undefined }, store);
  const bot = createBot(settings.botToken, store, engine, botInfo);
  engine.api = bot.api;
  const web = createFetchHandler({ store, engine, botUsername: () => store.getMeta("bot_username") });
  // Telegram ждёт ответ на вебхук; долгие проверки бот запускает в фоне, поэтому хватит 25 секунд
  // Обработчик вебхука создаём лениво: grammY запрещает bot.start() (long polling), если webhookCallback уже создан
  let hookFn: ((req: Request) => Promise<Response>) | undefined;
  const hook = (req: Request): Promise<Response> =>
    (hookFn ??= webhookCallback(bot, "std/http", { secretToken: webhookSecret(), timeoutMilliseconds: 25_000, onTimeout: "return" }))(req);

  const handle = async (req: Request): Promise<Response> => {
    const { pathname } = new URL(req.url);
    try {
      if (pathname === "/api/telegram") {
        if (req.method !== "POST") return json(405, { error: "POST only" });
        // секрет проверяем до grammY: иначе любой чужой POST будил бы бота запросом к Telegram
        const got = Buffer.from(req.headers.get("x-telegram-bot-api-secret-token") ?? "");
        const want = Buffer.from(webhookSecret());
        if (got.length !== want.length || !timingSafeEqual(got, want)) return json(401, { error: "unauthorized" });
        return await hook(req);
      }
      if (pathname === "/api/cron") {
        if (!hasCronSecret(req)) return json(401, { error: "Нужен CRON_SECRET" });
        // Внешние пингеры ждут ответ секунд 30, а проход может идти минуты: отвечаем сразу, работаем в фоне.
        // ?wait=1 — дождаться результата (для ручной проверки).
        const run = engine.cronRun(settings.cronBudgetSec);
        if (new URL(req.url).searchParams.get("wait") === "1") return json(200, { ok: true, ...(await run) });
        background(run.then((r) => console.info("cron", JSON.stringify(r))), "cron");
        return json(202, { ok: true, started: true });
      }
      if (pathname === "/api/setup") {
        if (!hasCronSecret(req)) return json(401, { error: "Открой /api/setup?key=<CRON_SECRET>" });
        const r = await configureBot(bot, store, { webhook: true });
        return json(200, { ok: true, ...r, message: "Готово: вебхук поставлен. Напиши боту /start." });
      }
    } catch (ex) {
      console.error(`${pathname} failed`, ex);
      return json(500, { error: (ex as Error).message.slice(0, 300) });
    }
    return web(req);
  };
  return { store, engine, bot, handle };
}

let cached: Promise<App> | null = null;

/** Одно приложение на копию функции: соединение с MongoDB переиспользуется между запросами. */
export function getApp(): Promise<App> {
  if (!cached) {
    cached = (async () => {
      if (!settings.botToken) throw new Error("Нет BOT_TOKEN в настройках проекта");
      const store = await openStore();
      let info: BotFullInfo | undefined;
      try {
        const raw = await store.getMeta("bot_info");
        const parsed = raw ? (JSON.parse(raw) as BotFullInfo) : undefined;
        // токен могли поменять на другого бота: сверяем id из токена
        if (parsed && String(parsed.id) === settings.botToken.split(":")[0]) info = parsed;
      } catch {
        info = undefined;
      }
      return buildApp(store, info);
    })();
    cached.catch(() => (cached = null)); // при ошибке следующий запрос попробует снова
  }
  return cached;
}

/** Обработчик для функции Vercel. */
export async function handleRequest(req: Request): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (pathname === "/health") return json(200, { ok: true });
  try {
    return await (await getApp()).handle(req);
  } catch (ex) {
    console.error("startup failed", ex);
    const msg = (ex as Error).message;
    return json(503, { error: `Бот не запустился: ${msg.slice(0, 200)}. Проверь переменные окружения в настройках проекта Vercel.` });
  }
}
