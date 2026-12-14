/**
 * Вход в веб-панель из обычного браузера.
 * Бот присылает владельцу одноразовую ссылку (/panel) на 15 минут. По ней браузер получает
 * подписанную cookie-сессию на 30 дней (HttpOnly, Secure, SameSite=Lax). Пароля нет: войти может
 * только тот, кому бот прислал ссылку, а бот пишет только владельцу.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { settings } from "./config.js";
import type { Store } from "./store/types.js";

export const LOGIN_TTL = 15 * 60;
export const SESSION_TTL = 30 * 86400;
export const COOKIE = "tp_session";

const b64 = (b: Buffer) => b.toString("base64url");

function key(purpose: string): Buffer {
  const base = settings.panelSecret || settings.botToken;
  return createHmac("sha256", "telegram-parser-panel").update(`${purpose}|${base}`).digest();
}

function sign(purpose: string, payload: string) {
  return b64(createHmac("sha256", key(purpose)).update(payload).digest());
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Секрет вебхука Telegram (A-Z, a-z, 0-9, _ и -), выводится из токена бота. */
export function webhookSecret(): string {
  return createHash("sha256").update(`webhook|${settings.botToken}`).digest("hex");
}

/** Одноразовая ссылка входа: uid.exp.nonce.sig */
export function makeLoginToken(uid: number, ttl = LOGIN_TTL): string {
  const payload = `${uid}.${Math.floor(Date.now() / 1000) + ttl}.${b64(randomBytes(12))}`;
  return `${payload}.${sign("login", payload)}`;
}

/** Проверяет ссылку и гасит её (второй раз не сработает). Возвращает uid или null. */
export async function useLoginToken(store: Store, token: string): Promise<number | null> {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 4) return null;
  const [uid, exp, nonce, sig] = parts;
  if (!/^\d+$/.test(uid) || !/^\d+$/.test(exp) || !same(sig, sign("login", `${uid}.${exp}.${nonce}`))) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  if (!(await store.tryLock(`login:${nonce}`, LOGIN_TTL + 60))) return null; // уже использована
  return Number(uid);
}

/** Сессия: uid.exp.ver.sig; ver растёт при «выйти везде». */
export async function makeSession(store: Store, uid: number): Promise<string> {
  const ver = (await store.getMeta(`panel_ver:${uid}`)) ?? "0";
  const payload = `${uid}.${Math.floor(Date.now() / 1000) + SESSION_TTL}.${ver}`;
  return `${payload}.${sign("session", payload)}`;
}

export async function readSession(store: Store, cookieHeader: string | null): Promise<number | null> {
  const raw = parseCookies(cookieHeader)[COOKIE];
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const [uid, exp, ver, sig] = parts;
  if (!/^\d+$/.test(uid) || !same(sig, sign("session", `${uid}.${exp}.${ver}`))) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  if (((await store.getMeta(`panel_ver:${uid}`)) ?? "0") !== ver) return null;
  return Number(uid);
}

export async function logoutEverywhere(store: Store, uid: number) {
  const ver = Number((await store.getMeta(`panel_ver:${uid}`)) ?? "0");
  await store.setMeta(`panel_ver:${uid}`, String(ver + 1));
}

export function sessionCookie(value: string, secure: boolean, maxAge = SESSION_TTL) {
  return `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function parseCookies(h: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (h ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** Ссылка входа для бота, если у бота есть публичный https-адрес. */
export function loginUrl(uid: number): string | null {
  return settings.hasWebapp ? `${settings.webappUrl}/login?t=${encodeURIComponent(makeLoginToken(uid))}` : null;
}
