/**
 * OLX.kz: бесплатные вещи и любые поиски.
 * Данные берутся из открытого JSON-поиска OLX (/api/v1/offers/, robots.txt его не закрывает)
 * или со страницы поиска, ссылку на которую пользователь вставил сам (данные встроены в страницу).
 */
import { extractPhones, normalizePhone } from "../phones.js";
import { makeItem, type Item, type Params } from "../types.js";
import { BlockedError, Source, SourceError, http, keywordFilter, priceFilter, stripHtml, toNum, words, type Field } from "./base.js";

const API = "https://www.olx.kz/api/v1/offers/";

/** Слова, после которых объявление точно не «бесплатная вещь»: животные, просьбы, услуги. */
export const DEFAULT_EXCLUDE = [
  "в хорошие руки", "в добрые руки", "нуждается в тепле", "ищет дом", "ищем дом", "ищет хозяина", "ищет семью",
  "котен", "котён", "котик", "кошк", "кошеч", "щен", "собак", "собачк", "пёсик", "песик", "попуга", "хомяк",
  "кролик", "морская свинка", "черепах", "стерилиз", "кастрир", "привит", "лоток приучен", "приют", "передержк",
  "приму в дар", "приму даром", "приму бесплатно", "заберу", "возьму даром", "возьму бесплатно", "ищу", "куплю",
  "услуг", "вывоз мусора", "грузоперевоз", "подработ", "ваканс",
];
export const DEFAULT_QUERIES = ["отдам даром", "бесплатно", "даром", "за шоколадку", "отдам"];
const DEFAULT_AI =
  "Бесплатные или почти бесплатные (за шоколадку) вещи, которые можно забрать самовывозом: мебель, техника, " +
  "предметы для дома, стройматериалы, детские вещи. НЕ подходят: животные, просьбы что-то отдать, услуги, работа, " +
  "продажа за нормальные деньги.";

const photo = (link: string) => (link ? link.replace("{width}", "640").replace("{height}", "480") : "");
const isFreeText = (s: string) => /даром|бесплат/i.test(s);

/**
 * Контакты: номера, которые продавец сам написал в тексте (ищем до обрезки описания), и есть ли номер
 * под кнопкой «Показать телефон». hasPhone=false значит, что продавец номер не указал и отвечает только в чате.
 */
function contactExtra(title: unknown, description: unknown, contact: any): Record<string, unknown> {
  const phones = extractPhones(`${title ?? ""}\n${stripHtml(String(description ?? ""))}`);
  return {
    ...(phones.length ? { phones } : {}),
    ...(typeof contact?.phone === "boolean" ? { hasPhone: contact.phone } : {}),
  };
}

/** Разбор ответа /api/v1/offers/. */
export function parseApi(data: any): Item[] {
  const items: Item[] = [];
  for (const o of Array.isArray(data?.data) ? data.data : []) {
    try {
      if (o?.id === undefined) continue;
      let price: number | null = null;
      let priceText = "";
      for (const p of o.params ?? []) {
        if (p?.key !== "price") continue;
        const v = p.value ?? {};
        const ptype = String(v.type ?? "");
        priceText = String(v.label ?? "");
        if (ptype === "free" || ptype === "exchange" || isFreeText(priceText)) {
          price = ptype !== "exchange" ? 0 : null;
          priceText = priceText || (ptype === "free" ? "Бесплатно" : "Обмен");
        } else price = toNum(v.value);
      }
      const city = o.location?.city?.name ?? "";
      const district = o.location?.district?.name ?? "";
      items.push(
        makeItem({
          id: String(o.id),
          title: String(o.title ?? "").trim(),
          url: String(o.url ?? ""),
          price,
          priceText,
          location: [city, district].filter(Boolean).join(", "),
          description: stripHtml(String(o.description ?? "")).slice(0, 1500),
          image: o.photos?.[0]?.link ? photo(o.photos[0].link) : "",
          published: String(o.last_refresh_time ?? o.created_time ?? ""),
          extra: { business: Boolean(o.business), categoryId: o.category?.id ?? null, ...contactExtra(o.title, o.description, o.contact) },
        }),
      );
    } catch {
      continue;
    }
  }
  return items;
}

const STATE_RE = /window\.__PRERENDERED_STATE__\s*=\s*("(?:[^"\\]|\\.)*")\s*;/s;

/** Разбор страницы поиска olx.kz: данные лежат в window.__PRERENDERED_STATE__. */
export function parsePage(page: string): Item[] {
  const m = STATE_RE.exec(page);
  if (!m) throw new SourceError("OLX: на странице нет данных поиска (возможно, поменялась вёрстка)");
  const state = JSON.parse(JSON.parse(m[1]));
  const ads: any[] = state?.listing?.listing?.ads ?? [];
  const items: Item[] = [];
  for (const a of ads) {
    if (a?.id === undefined) continue;
    const pr = a.price ?? {};
    const display = String(pr.displayValue ?? "");
    let price: number | null;
    if (pr.free || isFreeText(display)) price = 0;
    else if (pr.exchange) price = null;
    else price = toNum(pr.regularPrice?.value);
    const loc = a.location ?? {};
    items.push(
      makeItem({
        id: String(a.id),
        title: String(a.title ?? "").trim(),
        url: String(a.url ?? ""),
        price,
        priceText: display,
        location: [loc.cityName, loc.districtName].filter(Boolean).join(", "),
        description: stripHtml(String(a.description ?? "")).slice(0, 1500),
        image: typeof a.photos?.[0] === "string" ? photo(a.photos[0]) : "",
        published: String(a.lastRefreshTime ?? a.createdTime ?? ""),
        extra: { business: Boolean(a.isBusiness), ...contactExtra(a.title, a.description, a.contact) },
      }),
    );
  }
  return items;
}

/** Объявления на OLX больше нет: продавец снял его, вышел срок или его убрала модерация. */
export class GoneError extends SourceError {
  constructor() { super("объявление уже снято с OLX"); this.name = "GoneError"; }
}

/**
 * Точно ли OLX говорит, что объявления нет. Проверено на живых ответах 25.12.2026:
 * карточка снятого объявления отвечает 410 или 404 с телом «[]», запрос телефона отвечает 400 «Ad is not active».
 * Любой другой отказ (403, лимит, таймаут, пустой 404 от посредника, 400 с другой причиной) снятием не считаем.
 */
export function isGone(ex: unknown): boolean {
  if (!(ex instanceof SourceError) || ex.body === undefined) return false;
  const body = ex.body.trim();
  if (ex.status === 404 || ex.status === 410) return body === "[]";
  return ex.status === 400 && /"detail"\s*:\s*"Ad is not active"/i.test(body);
}

async function offerJson(id: string, path: string, timeoutMs: number): Promise<any> {
  if (!/^\d+$/.test(id)) throw new SourceError("OLX: неверный номер объявления");
  try {
    return await http.getJson(`${API}${id}/${path}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (ex) {
    throw isGone(ex) ? new GoneError() : ex;
  }
}

/** Живо ли объявление. Снятое даёт GoneError, непонятный ответ даёт SourceError. */
export async function checkOffer(id: string, timeoutMs = 8_000): Promise<void> {
  const status = (await offerJson(id, "", timeoutMs))?.data?.status;
  if (status !== "active") throw new SourceError(`OLX: непонятный статус объявления (${String(status).slice(0, 40)})`);
}

/** Разбор ответа limited-phones: {"data":{"phones":["870 123 45678"]}}. Пустой список: продавец номер не указал. */
export function parsePhones(data: any): string[] {
  if (!Array.isArray(data?.data?.phones)) throw new SourceError("OLX: непонятный ответ на запрос телефона");
  const raw: unknown[] = data.data.phones;
  const out = raw.map((p) => normalizePhone(String(p)) ?? String(p).replace(/[^\d+ ()-]/g, "").trim().slice(0, 20));
  return [...new Set(out.filter((p) => /\d{5}/.test(p.replace(/\D/g, ""))))].slice(0, 3);
}

/**
 * Номер из-под кнопки «Показать телефон»: тот же запрос, что делает сама кнопка на сайте, вход не нужен.
 * OLX прячет номера от автоматического сбора, поэтому спрашиваем только об одном объявлении за раз: о том, чью карточку
 * сейчас отправляем человеку (одиночная находка, открытие из списка, кнопка), и никогда обо всём списке находок.
 * Отказ OLX (лимит, проверка, 4xx) не обходим и не повторяем: ошибка уходит вызывающему.
 */
export async function fetchPhones(id: string, timeoutMs = 20_000): Promise<string[]> {
  return parsePhones(await offerJson(id, "limited-phones/", timeoutMs));
}

export function checkUrl(url: string): string {
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new SourceError("Нужна ссылка на поиск olx.kz (https://www.olx.kz/...)"); }
  if (u.protocol !== "https:" || !(u.host === "olx.kz" || u.host.endsWith(".olx.kz")))
    throw new SourceError("Нужна ссылка на поиск olx.kz (https://www.olx.kz/...)");
  if (u.pathname.includes("/search/") || u.pathname.includes("/account"))
    throw new SourceError("Эту страницу OLX просит роботов не открывать. Возьми ссылку вида olx.kz/list/... или olx.kz/<город>/...");
  return url.trim();
}

export class OlxSource extends Source {
  key = "olx";
  name = "OLX";
  emoji = "🛋";
  about = "Бесплатные вещи «даром» и «за шоколадку», или любой поиск по OLX.kz.";
  fields: Field[] = [
    { key: "mode", label: "Режим", type: "choice", options: { free: "Даром и почти даром", search: "Обычный поиск" }, default: "free" },
    { key: "queries", label: "Запросы", type: "list", hint: "через запятую", default: DEFAULT_QUERIES },
    { key: "url", label: "Ссылка на поиск OLX", type: "url", hint: "необязательно: вставь ссылку с сайта со своими фильтрами" },
    { key: "city", label: "Город", type: "text", default: "Алматы" },
    { key: "max_price", label: "Цена до, ₸", type: "number", default: 0 },
    { key: "min_price", label: "Цена от, ₸", type: "number" },
    { key: "include", label: "Нужные слова", type: "list", hint: "хотя бы одно, например: диван, шкаф, стол" },
    { key: "exclude", label: "Исключить слова", type: "list", default: DEFAULT_EXCLUDE },
    { key: "pickup", label: "Только самовывоз", type: "bool", default: false },
    { key: "private_only", label: "Только частные лица", type: "bool", default: true },
    { key: "ai", label: "Фильтр ИИ", type: "bool", default: true },
    { key: "ai_prompt", label: "Что ищу (для ИИ)", type: "textarea", default: DEFAULT_AI },
  ];

  async fetch(params: Params): Promise<Item[]> {
    if (params.url) return parsePage(await http.getText(checkUrl(String(params.url))));
    let queries = words(params.queries);
    if (!queries.length) queries = (params.mode ?? "free") === "free" ? DEFAULT_QUERIES : [""];
    const maxPrice = toNum(params.max_price);
    const out = new Map<string, Item>();
    const errors: string[] = [];
    for (const q of queries.slice(0, 6)) {
      const qp = new URLSearchParams({ offset: "0", limit: "40", sort_by: "created_at:desc" });
      if (q) qp.set("query", q);
      if (maxPrice !== null && maxPrice > 0) qp.set("filter_float_price:to", String(Math.trunc(maxPrice)));
      if (params.category_id) qp.set("category_id", String(params.category_id));
      try {
        const data = await http.getJson(`${API}?${qp}`, { headers: { Accept: "application/json" } });
        for (const it of parseApi(data)) if (!out.has(it.id)) out.set(it.id, it);
      } catch (e) {
        if (e instanceof BlockedError) throw e;
        if (e instanceof SourceError) { errors.push(e.message); continue; }
        throw e;
      }
    }
    if (!out.size && errors.length) throw new SourceError(errors[0]);
    return [...out.values()];
  }

  filter(items: Item[], params: Params): Item[] {
    const city = String(params.city ?? "").trim().toLowerCase();
    if (city) items = items.filter((i) => !i.location || i.location.toLowerCase().includes(city));
    if (params.private_only ?? true) items = items.filter((i) => !i.extra.business);
    const exclude = params.exclude !== undefined && params.exclude !== null ? words(params.exclude) : DEFAULT_EXCLUDE;
    items = keywordFilter(items, words(params.include), exclude);
    if (params.pickup) items = keywordFilter(items, ["самовывоз", "забрать", "заберите", "вывезти", "вынести"], []);
    let maxPrice = toNum(params.max_price);
    if ((params.mode ?? "free") === "free" && maxPrice === null) maxPrice = 0;
    return priceFilter(items, toNum(params.min_price), maxPrice, false);
  }

  aiBrief(params: Params): string {
    return String(params.ai_prompt || ((params.mode ?? "free") === "free" ? DEFAULT_AI : ""));
  }
}
