/**
 * Веб-часть: Mini App внутри Telegram и веб-панель в обычном браузере (одна и та же страница webapp/).
 * Обработчик в стиле Fetch API (Request → Response): так он работает и в функции Vercel, и в локальном node:http.
 * Доступ к API: подпись Telegram (initData) из Mini App или cookie-сессия веб-панели (см. auth.ts).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { logoutEverywhere, makeSession, readSession, sessionCookie, useLoginToken } from "./auth.js";
import { background } from "./bg.js";
import { isAllowed, CHECK_URL } from "./bot.js";
import { settings } from "./config.js";
import type { Engine } from "./engine.js";
import { SourceError } from "./sources/base.js";
import { SOURCES, defaults } from "./sources/index.js";
import type { Store } from "./store/types.js";
import type { Params, SentItem, Stats, Sub } from "./types.js";

// Папка webapp/ рядом с src/ или dist/; в функции Vercel она лежит в корне проекта (includeFiles в vercel.json)
export const WEBAPP_DIR =
  [resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "webapp"), resolve(process.cwd(), "webapp")].find((d) => existsSync(join(d, "index.html"))) ??
  resolve(process.cwd(), "webapp");
const MAX_AGE = 24 * 3600;
const MAX_BODY = 256 * 1024;
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

export interface TgUser { id: number; first_name?: string; [k: string]: unknown }

/** Проверка по документации Telegram: secret = HMAC_SHA256(key "WebAppData", bot_token). */
export function checkInitData(initData: string, botToken: string, maxAge = MAX_AGE): TgUser | null {
  if (!initData || !botToken) return null;
  const pairs = new URLSearchParams(initData);
  const theirs = pairs.get("hash") ?? "";
  if (!theirs) return null;
  pairs.delete("hash");
  const check = [...pairs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const ours = createHmac("sha256", secret).update(check).digest("hex");
  if (ours.length !== theirs.length || !timingSafeEqual(Buffer.from(ours), Buffer.from(theirs))) return null;
  if (Date.now() / 1000 - Number(pairs.get("auth_date") ?? 0) > maxAge) return null;
  try {
    const user = JSON.parse(pairs.get("user") ?? "{}");
    return user && typeof user === "object" && "id" in user ? (user as TgUser) : null;
  } catch {
    return null;
  }
}

/** Оставляем только известные поля нужных типов. */
export function cleanParams(source: string, raw: unknown): Params {
  const src = SOURCES[source];
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Params) : {};
  const out: Params = {};
  for (const f of src.fields) {
    if (!(f.key in r)) continue;
    const v = r[f.key];
    if (v === "" || v === null || v === undefined) {
      out[f.key] = f.type === "number" ? null : f.type === "list" || f.type === "multi" ? [] : "";
      continue;
    }
    switch (f.type) {
      case "number": {
        const n = Number(v);
        if (Number.isFinite(n)) out[f.key] = n;
        break;
      }
      case "bool":
        out[f.key] = Boolean(v);
        break;
      case "list":
      case "multi": {
        const items = Array.isArray(v) ? v : String(v).split(",");
        out[f.key] = items.map((x) => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 60);
        break;
      }
      case "choice":
        if (f.options && String(v) in f.options) out[f.key] = String(v);
        break;
      case "url": {
        const check = CHECK_URL[source];
        if (!check) throw new SourceError("у этого источника нет ссылок");
        out[f.key] = check(String(v));
        break;
      }
      default:
        out[f.key] = String(v).slice(0, 1500);
    }
  }
  return out;
}

// Mini App (webapp/app.js) ждёт поля в snake_case
export const apiSub = (s: Sub) => ({ id: s.id, source: s.source, title: s.title, params: s.params, active: s.active, interval_min: s.intervalMin, last_run: s.lastRun, last_status: s.lastStatus, created_at: s.createdAt });
export const apiSent = (s: SentItem) => ({ id: s.id, sub_id: s.subId, source: s.source, title: s.title, url: s.url, price: s.price, ts: s.ts, saved: s.saved, feedback: s.feedback });
export const apiStats = (s: Stats) => ({ subs: s.subs, active: s.active, sent: s.sent, today: s.today, saved: s.saved, by_source: s.bySource });

class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });

const html = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...headers } });

async function readJson(req: Request): Promise<any> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BODY) throw new HttpError(413, "Слишком большой запрос");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, "Слишком большой запрос");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Неверные данные: не JSON");
  }
}

async function serveStatic(rel: string): Promise<Response> {
  const file = normalize(join(WEBAPP_DIR, rel));
  if (!file.startsWith(WEBAPP_DIR + "/") && file !== WEBAPP_DIR) return json(404, { error: "not found" });
  try {
    const data = await readFile(file);
    return new Response(data, { status: 200, headers: { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": rel === "index.html" ? "no-cache" : "public, max-age=300" } });
  } catch {
    return json(404, { error: "not found" });
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function loginPage(token: string) {
  // GET только показывает кнопку: ссылки иногда открывают сканеры и превью, а ссылка одноразовая
  return html(200, `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Вход в панель</title>
<link rel="stylesheet" href="/webapp/static/style.css"></head><body class="login">
<form method="post" action="/login" class="login__box"><div class="login__emoji">🔐</div><h1>Вход в веб-панель</h1>
<p>Ссылка одноразовая и действует 15 минут.</p><input type="hidden" name="t" value="${esc(token)}">
<button class="btn btn--green" type="submit">Войти</button></form></body></html>`);
}

function loginFail() {
  return html(400, `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Вход в панель</title>
<link rel="stylesheet" href="/webapp/static/style.css"></head><body class="login"><div class="login__box"><div class="login__emoji">⌛</div>
<h1>Ссылка не подошла</h1><p>Она уже использована или устарела. Отправь боту /panel, он пришлёт новую.</p><a class="btn" href="/">На главную</a></div></body></html>`);
}

export interface WebDeps {
  store: Store;
  engine: Engine;
  /** Имя бота для кнопки «Получить ссылку» на странице входа. */
  botUsername?: () => Promise<string | null>;
}

export function createFetchHandler({ store, engine, botUsername }: WebDeps) {
  async function api(req: Request, path: string, method: string, uid: number): Promise<unknown> {
    let m: RegExpMatchArray | null;
    if (path === "/api/meta" && method === "GET") {
      const sources = Object.values(SOURCES).map((s) => {
        const [enabled, why] = s.enabled();
        return { key: s.key, name: s.name, emoji: s.emoji, about: s.about, enabled, why, fields: s.fields, defaults: defaults(s.key) };
      });
      const u = await store.getUser(uid);
      return { sources, groq: settings.hasGroq, user: u ? { id: u.id, name: u.name, quiet: u.quiet, paused: u.paused } : {}, default_interval: settings.defaultIntervalMin, on_vercel: settings.onVercel };
    }
    if (path === "/api/subs" && method === "GET") return (await store.listSubs(uid)).map(apiSub);
    if (path === "/api/subs" && method === "POST") {
      const body = await readJson(req);
      const source = String(body.source ?? "");
      if (!SOURCES[source]) throw new HttpError(400, "Неверные данные: source");
      const params = { ...defaults(source), ...cleanParams(source, body.params) };
      const title = (String(body.title ?? "").trim() || SOURCES[source].name).slice(0, 80);
      const interval = Math.max(5, Math.trunc(Number(body.interval_min) || settings.defaultIntervalMin));
      const id = await store.addSub(uid, source, title, params, interval);
      const sub = (await store.getSub(id, uid))!;
      background(() => engine.runSub(sub), "first run");
      return apiSub(sub);
    }
    if ((m = path.match(/^\/api\/subs\/(\d+)$/))) {
      const id = Number(m[1]);
      if (method === "DELETE") {
        await store.deleteSub(id, uid);
        return { ok: true };
      }
      if (method === "PATCH") {
        const sub = await store.getSub(id, uid);
        if (!sub) throw new HttpError(404, "Подписка не найдена");
        const body = await readJson(req);
        const f: Partial<Pick<Sub, "title" | "params" | "active" | "intervalMin">> = {};
        if ("title" in body) f.title = String(body.title).trim().slice(0, 80) || sub.title;
        if ("active" in body) f.active = Boolean(body.active);
        if ("interval_min" in body) f.intervalMin = Math.max(5, Math.trunc(Number(body.interval_min) || 5));
        if ("params" in body) f.params = { ...sub.params, ...cleanParams(sub.source, body.params) };
        await store.updateSub(id, uid, f);
        return apiSub((await store.getSub(id, uid))!);
      }
    }
    if ((m = path.match(/^\/api\/subs\/(\d+)\/check$/)) && method === "POST") {
      const sub = await store.getSub(Number(m[1]), uid);
      if (!sub) throw new HttpError(404, "Подписка не найдена");
      const [sent, status] = await engine.runSub(sub, true);
      return { sent, status };
    }
    if (path === "/api/feed" && method === "GET") return (await store.recentSent(uid, 60)).map(apiSent);
    if ((m = path.match(/^\/api\/sent\/(\d+)\/save$/)) && method === "POST") {
      const body = await readJson(req);
      await store.setSent(Number(m[1]), uid, "saved", Boolean(body.saved));
      return { ok: true };
    }
    if (path === "/api/stats" && method === "GET") return apiStats(await store.stats(uid));
    if (path === "/api/user" && method === "PATCH") {
      const body = await readJson(req);
      for (const flag of ["quiet", "paused"] as const) if (flag in body) await store.setUserFlag(uid, flag, Boolean(body[flag]));
      const u = await store.getUser(uid);
      return u ? { id: u.id, name: u.name, quiet: u.quiet, paused: u.paused } : {};
    }
    throw new HttpError(404, "not found");
  }

  /** Кто зашёл: Mini App (подпись Telegram) или веб-панель (cookie). */
  async function whoIs(req: Request): Promise<{ uid: number; name: string; via: "telegram" | "panel" } | null> {
    const init = req.headers.get("x-telegram-init-data");
    if (init) {
      const user = checkInitData(init, settings.botToken);
      return user ? { uid: Number(user.id), name: String(user.first_name ?? ""), via: "telegram" } : null;
    }
    const uid = await readSession(store, req.headers.get("cookie"));
    return uid ? { uid, name: (await store.getUser(uid))?.name ?? "", via: "panel" } : null;
  }

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method.toUpperCase();
    const secure = url.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
    try {
      if (path === "/" || path === "/panel" || path === "/webapp" || path === "/webapp/") return serveStatic("index.html");
      if (path === "/health") return json(200, { ok: true });
      if (path.startsWith("/webapp/static/")) return serveStatic(decodeURIComponent(path.slice("/webapp/static/".length)));
      if (path === "/login" && method === "GET") return loginPage(url.searchParams.get("t") ?? "");
      if (path === "/login" && method === "POST") {
        const form = new URLSearchParams(await req.text());
        const uid = await useLoginToken(store, form.get("t") ?? "");
        if (!uid || !(await isAllowed(store, uid))) return loginFail();
        const value = await makeSession(store, uid);
        return new Response(null, { status: 303, headers: { Location: "/#home", "Set-Cookie": sessionCookie(value, secure), "Cache-Control": "no-store" } });
      }
      if (!path.startsWith("/api/")) return json(404, { error: "not found" });

      // Публично: только имя бота для страницы входа
      if (path === "/api/public" && method === "GET") return json(200, { bot: botUsername ? await botUsername() : null });

      // Запись из чужого сайта не пройдёт: cookie SameSite=Lax, а Origin, если есть, должен совпадать
      const origin = req.headers.get("origin");
      if (method !== "GET" && origin && origin !== url.origin) return json(403, { error: "Чужой источник запроса" });

      const who = await whoIs(req);
      if (!who) return json(401, { error: "Нужен вход", login: true });
      if (!(await isAllowed(store, who.uid))) return json(403, { error: "Это личный бот" });
      if (path === "/api/logout" && method === "POST") {
        if (who.via === "panel") await logoutEverywhere(store, who.uid);
        return json(200, { ok: true }, { "Set-Cookie": sessionCookie("", secure, 0) });
      }
      if (who.via === "telegram") await store.upsertUser(who.uid, who.name);
      return json(200, await api(req, path, method, who.uid));
    } catch (ex) {
      if (ex instanceof HttpError) return json(ex.status, { error: ex.message });
      if (ex instanceof SourceError) return json(400, { error: ex.message });
      console.error("web error", ex);
      return json(500, { error: "Внутренняя ошибка" });
    }
  };
}

/** Переходник Fetch-обработчика к node:http (локальный запуск и тесты). */
export function toNodeHandler(handler: (req: Request) => Promise<Response>) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      if (req.method !== "GET" && req.method !== "HEAD") {
        for await (const c of req) {
          size += (c as Buffer).length;
          if (size > MAX_BODY * 2) { res.writeHead(413).end(); return; }
          chunks.push(c as Buffer);
        }
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      const proto = headers.get("x-forwarded-proto") ?? "http";
      const request = new Request(`${proto}://${headers.get("host") ?? "localhost"}${req.url ?? "/"}`, {
        method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const r = await handler(request);
      const out: Record<string, string | string[]> = {};
      r.headers.forEach((v, k) => { out[k] = v; });
      const cookies = r.headers.getSetCookie?.() ?? [];
      if (cookies.length) out["set-cookie"] = cookies;
      res.writeHead(r.status, out);
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (ex) {
      console.error("node adapter error", ex);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  };
}

/** Совместимость: node-обработчик только веб-части (тесты, локальный запуск). */
export function createWebHandler(store: Store, engine: Engine) {
  return toNodeHandler(createFetchHandler({ store, engine }));
}

export function startWeb(handler: (req: Request) => Promise<Response>, host = settings.webHost, port = settings.webPort): Server {
  const server = createServer(toNodeHandler(handler));
  server.listen(port, host);
  return server;
}
