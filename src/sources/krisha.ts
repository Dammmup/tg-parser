/**
 * Krisha.kz: квартиры, дома, участки по сохранённому поиску.
 * Публичного API нет, поэтому читаем страницу поиска (её robots.txt не закрывает).
 * С ноября 2026 Krisha показывает проверку «вы не робот» запросам не из Казахстана;
 * бот её не обходит, а пишет об этом. Лучше всего запускать его на машине в Казахстане.
 */
import * as cheerio from "cheerio";
import { makeItem, type Item, type Params } from "../types.js";
import { Source, SourceError, http, parsePrice, type Field } from "./base.js";
import { absUrl, txt } from "./html.js";

const BASE = "https://krisha.kz";
export const DEALS: Record<string, string> = { prodazha: "Продажа", arenda: "Аренда" };
export const TYPES: Record<string, string> = { kvartiry: "Квартиры", "doma-dachi": "Дома и дачи", uchastkov: "Участки", "kommercheskaya-nedvizhimost": "Коммерческая" };
export const CITIES: Record<string, string> = { almaty: "Алматы", astana: "Астана", shymkent: "Шымкент", "almatinskaja-oblast": "Алматинская обл." };

export function checkUrl(url: string): string {
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new SourceError("Нужна ссылка на поиск krisha.kz"); }
  if (u.protocol !== "https:" || !["krisha.kz", "www.krisha.kz", "m.krisha.kz"].includes(u.host)) throw new SourceError("Нужна ссылка на поиск krisha.kz");
  return url.trim();
}

export function buildUrl(p: Params): string {
  if (p.url) return checkUrl(String(p.url));
  const pick = (v: unknown, opts: Record<string, string>, d: string) => (typeof v === "string" && v in opts ? v : d);
  const deal = pick(p.deal, DEALS, "prodazha");
  const typ = pick(p.type, TYPES, "kvartiry");
  const city = pick(p.city, CITIES, "almaty");
  const q = new URLSearchParams();
  for (const r of Array.isArray(p.rooms) ? p.rooms : []) q.append("das[live.rooms][]", String(r));
  if (p.min_price) q.append("das[price][from]", String(Math.trunc(Number(p.min_price))));
  if (p.max_price) q.append("das[price][to]", String(Math.trunc(Number(p.max_price))));
  if (p.min_area) q.append(typ === "uchastkov" ? "das[land.square][from]" : "das[live.square][from]", String(p.min_area));
  if (p.owner_only) q.append("das[who]", "1");
  q.append("sort_by", "add_date-desc");
  return `${BASE}/${deal}/${typ}/${city}/?${q}`;
}

export function parsePage(page: string): Item[] {
  const $ = cheerio.load(page);
  const cards = $("div.a-card[data-id]").length ? $("div.a-card[data-id]") : $("[data-id].a-card");
  if (!cards.length) {
    if (!page.includes("/a/show/")) throw new SourceError("Krisha: на странице нет объявлений (возможно, поменялась вёрстка или пустой поиск)");
    return [];
  }
  const items: Item[] = [];
  cards.each((_, el) => {
    const c = $(el);
    const cid = c.attr("data-id");
    let link = c.find("a.a-card__title").first();
    if (!link.length) link = c.find("a[href*='/a/show/']").first();
    if (!cid || !link.length) return;
    const priceText = txt($, c.find(".a-card__price").first());
    const img = c.find("img").first();
    const imgSrc = img.attr("src") || img.attr("data-src") || "";
    const stats = c.find(".a-card__stats-item").toArray().map((s) => txt($, $(s)));
    items.push(
      makeItem({
        id: String(cid),
        title: txt($, link),
        url: absUrl(BASE, link.attr("href")),
        price: parsePrice(priceText),
        priceText,
        location: txt($, c.find(".a-card__subtitle").first()),
        description: txt($, c.find(".a-card__text-preview").first()).slice(0, 800),
        image: imgSrc.startsWith("http") ? imgSrc : "",
        published: stats.at(-1) ?? "",
        extra: { owner: c.find(".owners__label, .a-card__owner, .label--yellow").length > 0 },
      }),
    );
  });
  return items;
}

export class KrishaSource extends Source {
  key = "krisha";
  name = "Krisha";
  emoji = "🏠";
  about = "Новые квартиры, дома и участки по твоему запросу на Krisha.kz.";
  fields: Field[] = [
    { key: "deal", label: "Сделка", type: "choice", options: DEALS, default: "prodazha" },
    { key: "type", label: "Что ищем", type: "choice", options: TYPES, default: "kvartiry" },
    { key: "city", label: "Город", type: "choice", options: CITIES, default: "almaty" },
    { key: "rooms", label: "Комнат", type: "multi", options: { "1": "1", "2": "2", "3": "3", "4": "4", "5.100": "5+" } },
    { key: "min_price", label: "Цена от, ₸", type: "number" },
    { key: "max_price", label: "Цена до, ₸", type: "number" },
    { key: "min_area", label: "Площадь от (м² или соток)", type: "number" },
    { key: "owner_only", label: "Только от хозяев", type: "bool", default: false },
    { key: "url", label: "Ссылка на поиск Krisha", type: "url", hint: "необязательно: вставь ссылку с сайта, все фильтры возьмутся из неё" },
    { key: "include", label: "Нужные слова", type: "list" },
    { key: "exclude", label: "Исключить слова", type: "list", default: ["переуступка", "общежит"] },
    { key: "ai", label: "Фильтр ИИ", type: "bool", default: false },
    { key: "ai_prompt", label: "Что ищу (для ИИ)", type: "textarea" },
  ];

  async fetch(params: Params): Promise<Item[]> {
    return parsePage(await http.getText(buildUrl(params)));
  }
}
