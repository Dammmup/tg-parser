/**
 * Arbuz.kz: большие скидки на продукты.
 * Выключен по умолчанию: магазин в robots.txt просит не опрашивать /api/.
 * Включён по умолчанию для личного пользования; нужны адреса ARBUZ_SOURCE_URLS, выключается ENABLE_ARBUZ=false
 * (адреса JSON со списками товаров arbuz.kz через запятую). Куки и чужие заголовки не подставляются.
 * Разбор ответа перенесён из «Корзинки» (food-planner/lib/adapters/arbuz.ts).
 */
import { settings } from "../config.js";
import { makeItem, type Item, type Params } from "../types.js";
import { NotConfigured, Source, SourceError, http, keywordFilter, stripHtml, toNum, words, type Field } from "./base.js";

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.replace(",", ".").replace(/[^\d.]/g, "");
    const x = s ? Number(s) : NaN;
    return Number.isFinite(x) ? x : null;
  }
  return null;
}
const fmt = (x: number) => `${Math.trunc(x).toLocaleString("en-US").replace(/,/g, " ")} ₸`;

export function parseProducts(data: any): Item[] {
  const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : Array.isArray(data?.data?.products) ? data.data.products : [];
  const items: Item[] = [];
  for (const o of list) {
    if (!o || typeof o !== "object") continue;
    const name = stripHtml(String(o.name ?? ""));
    const prices = [num(o.priceActual), num(o.priceSpecial)].filter((p): p is number => p !== null && p > 0);
    if (!name || !prices.length) continue;
    const price = Math.min(...prices);
    const prev = num(o.pricePrevious);
    const old = prev && prev > price ? prev : null;
    const badges = (Array.isArray(o.badges) ? o.badges : []).map((b: any) => String(b?.text ?? "")).join(" ");
    const m = /(\d{1,2})\s*%/.exec(`${o.discount ?? ""} ${badges}`);
    const pct = old ? Math.round((1 - price / old) * 100) : m ? Number(m[1]) : 0;
    const uri = String(o.uri ?? "");
    const img = String(o.image ?? "").replace("w=%w&h=%h", "w=400&h=400").replace("w=%w&amp;h=%h", "w=400&h=400");
    items.push(
      makeItem({
        id: String(o.id ?? name),
        title: name,
        url: uri.startsWith("/") ? `https://arbuz.kz${uri}` : "https://arbuz.kz",
        price,
        priceText: fmt(price) + (old ? ` вместо ${fmt(old)}` : ""),
        location: String(o.catalogName ?? ""),
        description: `${o.weight ?? ""} ${o.measure ?? ""}`.trim(),
        image: img.startsWith("http") ? img : "",
        extra: { oldPrice: old, discount: pct, available: o.isAvailable !== false },
      }),
    );
  }
  return items;
}

export class ArbuzSource extends Source {
  key = "arbuz";
  name = "Скидки Arbuz";
  emoji = "🛒";
  about = "Товары Arbuz.kz с очень большой скидкой. Выключен, пока ты сам его не включишь.";
  fields: Field[] = [
    { key: "min_discount", label: "Скидка от, %", type: "number", default: 40 },
    { key: "include", label: "Нужные слова", type: "list", hint: "например: кофе, сыр, курица" },
    { key: "exclude", label: "Исключить слова", type: "list", default: ["корм для", "сигарет"] },
    { key: "max_price", label: "Цена до, ₸", type: "number" },
    { key: "ai", label: "ИИ ищет «нереальные» скидки", type: "bool", default: false },
    { key: "ai_prompt", label: "Что ищу (для ИИ)", type: "textarea", default: "Скидки, которые выглядят как ошибка цены или распродажа: очень большой процент на нормальный товар." },
  ];

  enabled(): [boolean, string] {
    if (!settings.enableArbuz) return [false, "выключен: Arbuz в robots.txt просит не опрашивать /api/. Включается ENABLE_ARBUZ=true (по умолчанию включён)"];
    if (!settings.arbuzSourceUrls.length) return [false, "нет адресов ARBUZ_SOURCE_URLS"];
    return [true, ""];
  }

  async fetch(_params: Params): Promise<Item[]> {
    const [ok, why] = this.enabled();
    if (!ok) throw new NotConfigured(why);
    const out = new Map<string, Item>();
    for (const url of settings.arbuzSourceUrls) {
      let u: URL | null = null;
      try { u = new URL(url); } catch { /* ниже */ }
      if (!u || u.protocol !== "https:" || !["arbuz.kz", "www.arbuz.kz"].includes(u.host)) throw new SourceError("ARBUZ_SOURCE_URLS должен указывать на https://arbuz.kz/");
      for (const it of parseProducts(await http.getJson(url, { headers: { Accept: "application/json" } }))) if (!out.has(it.id)) out.set(it.id, it);
    }
    return [...out.values()];
  }

  filter(items: Item[], params: Params): Item[] {
    const minD = toNum(params.min_discount) ?? 0;
    items = items.filter((i) => i.extra.available && Number(i.extra.discount ?? 0) >= minD);
    items = keywordFilter(items, words(params.include), words(params.exclude));
    const mp = toNum(params.max_price);
    if (mp) items = items.filter((i) => i.price !== null && i.price <= mp);
    for (const i of items) i.badge = `🔥 −${i.extra.discount}%`;
    return items;
  }
}
