/**
 * Kolesa.kz: машины по фильтру и сравнение цены с рынком.
 * Рынок считаем сами: бот запоминает цены всех объявлений этой модели и года, которые видел
 * за 90 дней, и сравнивает новое объявление с медианой. Чем дольше работает подписка, тем точнее оценка.
 */
import * as cheerio from "cheerio";
import { makeItem, type Item, type Params } from "../types.js";
import { Source, SourceError, http, parsePrice, type Field } from "./base.js";
import { absUrl, txt } from "./html.js";

const BASE = "https://kolesa.kz";
export const CITIES: Record<string, string> = { almaty: "Алматы", astana: "Астана", shymkent: "Шымкент", "": "Весь Казахстан" };
const YEAR_RE = /\b(19[89]\d|20[0-3]\d)\b/;
const MILEAGE_RE = /(\d[\d\s ]*)\s*км/;

export const slug = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");

export function checkUrl(url: string): string {
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new SourceError("Нужна ссылка на поиск kolesa.kz"); }
  if (u.protocol !== "https:" || !["kolesa.kz", "www.kolesa.kz", "m.kolesa.kz"].includes(u.host)) throw new SourceError("Нужна ссылка на поиск kolesa.kz");
  return url.trim();
}

export function buildUrl(p: Params): string {
  if (p.url) return checkUrl(String(p.url));
  let path = "/cars/";
  const make = slug(p.make), model = slug(p.model);
  if (make) {
    path += `${make}/`;
    if (model) path += `${model}/`;
  }
  const city = p.city ?? "almaty";
  if (city) path += `${slug(city)}/`;
  const q = new URLSearchParams();
  for (const [from, k] of [["year_from", "year[from]"], ["year_to", "year[to]"], ["min_price", "price[from]"], ["max_price", "price[to]"]] as const)
    if (p[from]) q.append(k, String(Math.trunc(Number(p[from]))));
  q.append("sort_by", "add_date-desc");
  return `${BASE}${path}?${q}`;
}

export function marketKey(title: string, year: number | null): string {
  const base = title.toLowerCase().replace(/[^a-zа-яё0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  return `${base}|${year ?? 0}`;
}

export function parsePage(page: string): Item[] {
  const $ = cheerio.load(page);
  const cards = $("div.a-card[data-id]").length ? $("div.a-card[data-id]") : $("[data-id].a-card");
  if (!cards.length) {
    if (!page.includes("/a/show/")) throw new SourceError("Kolesa: на странице нет объявлений (возможно, поменялась вёрстка или пустой поиск)");
    return [];
  }
  const items: Item[] = [];
  cards.each((_, el) => {
    const c = $(el);
    const cid = c.attr("data-id");
    let link = c.find("a.a-card__link").first();
    if (!link.length) link = c.find(".a-card__title a").first();
    if (!link.length) link = c.find("a[href*='/a/show/']").first();
    if (!cid || !link.length) return;
    const title = txt($, c.find(".a-card__title").first()) || txt($, link);
    const desc = txt($, c.find(".a-card__description").first());
    const priceText = txt($, c.find(".a-card__price").first());
    const ym = YEAR_RE.exec(desc) ?? YEAR_RE.exec(title);
    const year = ym ? Number(ym[1]) : null;
    const km = MILEAGE_RE.exec(desc);
    const mileage = km ? Number(km[1].replace(/\D/g, "")) : null;
    const params = c.find(".a-card__param").toArray().map((x) => txt($, $(x)));
    const date = txt($, c.find(".a-card__param--date").first());
    const city = params.find((x) => x && x !== date && !/\d/.test(x)) ?? "";
    const img = c.find("img").first();
    const imgSrc = img.attr("src") || img.attr("data-src") || "";
    const titleClean = title.replace(/\s+\d{4}\s*г\.?$/, "").trim();
    items.push(
      makeItem({
        id: String(cid),
        title,
        url: absUrl(BASE, link.attr("href")),
        price: parsePrice(priceText),
        priceText,
        location: city,
        description: desc.slice(0, 800),
        image: imgSrc.startsWith("http") ? imgSrc : "",
        published: date,
        extra: { year, mileage, marketKey: marketKey(titleClean, year) },
      }),
    );
  });
  return items;
}

export class KolesaSource extends Source {
  key = "kolesa";
  name = "Kolesa";
  emoji = "🚗";
  about = "Машины по фильтру. Может присылать только те, что заметно дешевле рынка.";
  fields: Field[] = [
    { key: "make", label: "Марка (латиницей, как в адресе)", type: "text", hint: "toyota" },
    { key: "model", label: "Модель", type: "text", hint: "camry" },
    { key: "city", label: "Город", type: "choice", options: CITIES, default: "almaty" },
    { key: "year_from", label: "Год от", type: "number" },
    { key: "year_to", label: "Год до", type: "number" },
    { key: "min_price", label: "Цена от, ₸", type: "number" },
    { key: "max_price", label: "Цена до, ₸", type: "number" },
    { key: "max_mileage", label: "Пробег до, км", type: "number" },
    { key: "deals_only", label: "Только выгодные (ниже рынка)", type: "bool", default: false },
    { key: "below_market_pct", label: "Ниже рынка на, %", type: "number", default: 12 },
    { key: "url", label: "Ссылка на поиск Kolesa", type: "url", hint: "необязательно: вставь ссылку с сайта" },
    { key: "include", label: "Нужные слова", type: "list" },
    { key: "exclude", label: "Исключить слова", type: "list", default: ["на запчасти", "аварийн", "не на ходу", "битый", "без документов", "в рассрочку"] },
    { key: "ai", label: "Фильтр ИИ", type: "bool", default: false },
    { key: "ai_prompt", label: "Что ищу (для ИИ)", type: "textarea" },
  ];

  async fetch(params: Params): Promise<Item[]> {
    return parsePage(await http.getText(buildUrl(params)));
  }

  filter(items: Item[], params: Params): Item[] {
    items = super.filter(items, params);
    if (params.max_mileage) {
      const lim = Number(params.max_mileage);
      items = items.filter((i) => i.extra.mileage === null || i.extra.mileage === undefined || Number(i.extra.mileage) <= lim);
    }
    return items;
  }
}
