/** Общее для всех источников: HTTP с паузами, разбор цен, правила по словам, базовый класс. */
import { settings } from "../config.js";
import type { Item, Params } from "../types.js";

export class SourceError extends Error {
  /** Сайт ответил ошибкой или страница не похожа на ожидаемую. */
  // status и body заполнены, если сайт ответил кодом 4xx/5xx: по ним источник может понять причину
  constructor(msg: string, public status?: number, public body?: string) { super(msg); this.name = "SourceError"; }
}
export class BlockedError extends SourceError {
  /** Сайт показал проверку «вы не робот» или закрыл доступ. Обходить не пытаемся. */
  constructor(msg: string) { super(msg); this.name = "BlockedError"; }
}
export class NotConfigured extends SourceError {
  /** Источник выключен или нет токена. */
  constructor(msg: string) { super(msg); this.name = "NotConfigured"; }
}

const CHALLENGE_MARKERS = [
  "cf-challenge", "challenge-platform", "captcha", "проверка браузера", "checking your browser",
  "подтвердите, что вы не робот", "ddos-guard", "access denied", "qrator",
];

export function looksLikeChallenge(text: string): boolean {
  const head = text.slice(0, 20_000).toLowerCase();
  return CHALLENGE_MARKERS.some((m) => head.includes(m));
}

/**
 * Посредник с казахстанским адресом (relay/kz-relay.php на любом казахстанском PHP-хостинге).
 * OLX и Krisha отвечают 403 запросам из-за рубежа (Vercel, зарубежные VPS). Если задан FETCH_RELAY_URL,
 * запросы к ним идут через посредника; ключ FETCH_RELAY_KEY уходит в заголовке X-Relay-Key.
 */
const RELAY_HOSTS = /(^|\.)(olx|krisha)\.kz$/i;
export function viaRelay(url: string): { url: string; headers: Record<string, string> } {
  const relay = process.env.FETCH_RELAY_URL ?? "";
  if (!relay || !RELAY_HOSTS.test(new URL(url).hostname)) return { url, headers: {} };
  const key = process.env.FETCH_RELAY_KEY ?? "";
  return { url: `${relay}${relay.includes("?") ? "&" : "?"}u=${encodeURIComponent(url)}`, headers: key ? { "X-Relay-Key": key } : {} };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** HTTP-клиент: между запросами к одному сайту держит паузу HOST_DELAY_SEC. */
export class Http {
  private last = new Map<string, number>();
  private queue = new Map<string, Promise<void>>();

  private async waitTurn(host: string) {
    const prev = this.queue.get(host) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    this.queue.set(host, prev.then(() => mine));
    await prev;
    try {
      const delta = (Date.now() - (this.last.get(host) ?? 0)) / 1000;
      if (delta < settings.hostDelaySec) await sleep((settings.hostDelaySec - delta) * 1000);
      this.last.set(host, Date.now());
    } finally {
      release();
    }
  }

  async request(url: string, init: RequestInit = {}): Promise<{ status: number; text: string }> {
    const host = new URL(url).host;
    await this.waitTurn(host);
    let r: Response;
    try {
      const target = viaRelay(url);
      r = await fetch(target.url, {
        redirect: "follow",
        signal: AbortSignal.timeout(25_000),
        ...init,
        headers: { "User-Agent": settings.userAgent, "Accept-Language": "ru-RU,ru;q=0.9,kk;q=0.6,en;q=0.5", ...(init.headers ?? {}), ...target.headers },
      });
    } catch (e) {
      throw new SourceError(`${host}: сеть недоступна (${(e as Error).name})`);
    }
    const text = await r.text();
    if ([401, 403, 429].includes(r.status) || (r.status === 503 && looksLikeChallenge(text))) throw new BlockedError(`${host} ответил ${r.status}`);
    if (r.status >= 400) throw new SourceError(`${host} ответил ${r.status}`, r.status, text.slice(0, 2000));
    return { status: r.status, text };
  }

  async getText(url: string, init: RequestInit = {}): Promise<string> {
    const { text } = await this.request(url, init);
    if (looksLikeChallenge(text) && text.length < 60_000) throw new BlockedError(`${new URL(url).host} показал проверку «вы не робот»`);
    return text;
  }

  async getJson<T = any>(url: string, init: RequestInit = {}): Promise<T> {
    const { text } = await this.request(url, init);
    try {
      return JSON.parse(text) as T;
    } catch {
      if (looksLikeChallenge(text)) throw new BlockedError(`${new URL(url).host} показал проверку «вы не робот»`);
      throw new SourceError(`${new URL(url).host}: ответ не JSON`);
    }
  }
}

export const http = new Http();

// ---------- разбор цен и текста ----------

/** «1 250 000 〒» → 1250000. «Бесплатно», «Даром», «Отдам даром» → 0. */
export function parsePrice(text: unknown): number | null {
  if (text === null || text === undefined || text === "") return null;
  const t = String(text).toLowerCase();
  if (["бесплат", "даром", "тегін", "free"].some((w) => t.includes(w))) return 0;
  const m = t.match(/(\d[\d\s  ]*)/);
  if (!m) return null;
  const digits = m[1].replace(/\D/g, "");
  if (!digits) return null;
  let val = Number(digits);
  if (t.includes("млн") && val < 10_000) val *= 1_000_000;
  return val;
}

export function fmtPrice(v: number | null | undefined, text = ""): string {
  if (v === null || v === undefined) return text || "цена не указана";
  if (v === 0) return "Бесплатно";
  return `${Math.trunc(v).toLocaleString("en-US").replace(/,/g, " ")} ₸`;
}

/** Список слов из строки «a, b; c» или массива. */
export function words(v: unknown): string[] {
  if (!v) return [];
  const arr = typeof v === "string" ? v.split(/[,;\n]/) : Array.isArray(v) ? v : [];
  return arr.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
}

export function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

export const textBlob = (it: Item) => `${it.title}\n${it.description}`.toLowerCase();

/** Оставляет объявления, где есть хоть одно include (если задано) и нет ни одного exclude. */
export function keywordFilter(items: Item[], include: string[], exclude: string[], includeAny = true): Item[] {
  return items.filter((it) => {
    const blob = textBlob(it);
    if (exclude.length && exclude.some((w) => blob.includes(w))) return false;
    if (include.length) {
      const hits = include.filter((w) => blob.includes(w));
      if (includeAny && !hits.length) return false;
      if (!includeAny && hits.length < include.length) return false;
    }
    return true;
  });
}

export function priceFilter(items: Item[], min: number | null, max: number | null, keepUnknown = false): Item[] {
  return items.filter((it) => {
    if (it.price === null) return keepUnknown;
    if (min !== null && it.price < min) return false;
    if (max !== null && it.price > max) return false;
    return true;
  });
}

export function stripHtml(s: string): string {
  return (s || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export type FieldType = "choice" | "multi" | "list" | "number" | "bool" | "text" | "textarea" | "url";
export interface Field {
  key: string;
  label: string;
  type: FieldType;
  options?: Record<string, string>;
  default?: unknown;
  hint?: string;
}

/** Базовый класс источника. */
export abstract class Source {
  abstract key: string;
  abstract name: string;
  abstract emoji: string;
  abstract about: string;
  /** Поля подписки: из них строятся мастер в боте и форма в Mini App. */
  fields: Field[] = [];

  enabled(): [boolean, string] {
    return [true, ""];
  }

  abstract fetch(params: Params): Promise<Item[]>;

  /** Быстрые правила до ИИ: цена, слова. */
  filter(items: Item[], params: Params): Item[] {
    const out = keywordFilter(items, words(params.include), words(params.exclude));
    return priceFilter(out, toNum(params.min_price), toNum(params.max_price), true);
  }

  /** Что ищет пользователь, в двух словах, для ИИ. */
  aiBrief(params: Params): string {
    return String(params.ai_prompt ?? "");
  }

  /** Человеческое описание условий подписки. */
  summary(params: Params): string {
    const parts: string[] = [];
    for (const f of this.fields) {
      const v = params[f.key];
      if (v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length)) continue;
      if (f.type === "bool") parts.push(f.label);
      else if (f.type === "choice" && f.options) parts.push(`${f.label}: ${f.options[String(v)] ?? v}`);
      else if (f.type === "multi" && f.options && Array.isArray(v)) parts.push(`${f.label}: ${v.map((x) => f.options![String(x)] ?? x).join(", ")}`);
      else parts.push(`${f.label}: ${Array.isArray(v) ? v.join(", ") : v}`);
    }
    return parts.join("\n") || "без условий";
  }

  defaults(): Params {
    const d: Params = {};
    for (const f of this.fields) if (f.default !== undefined) d[f.key] = structuredClone(f.default);
    return d;
  }
}
