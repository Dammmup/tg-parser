/** Готовые подписки в один тап и пошаговые мастера для бота. */
import { words } from "./sources/base.js";
import type { Params } from "./types.js";

const M = 1_000_000;
export const FURNITURE = ["диван", "шкаф", "стол", "стул", "кровать", "комод", "тумб", "кресл", "полк", "матрас", "мебел", "стеллаж", "гардероб"];

/** Готовые подписки: [заголовок, параметры поверх значений по умолчанию]. */
export const INSTANT: Record<string, [string, Params]> = {
  "olx:free": ["Даром в Алматы", { mode: "free", max_price: 0 }],
  "olx:choco": ["До 1 000 ₸ в Алматы", { mode: "free", max_price: 1000 }],
  "olx:furniture": ["Мебель даром", { mode: "free", max_price: 0, include: FURNITURE, ai_prompt: "Бесплатная мебель самовывозом. Не животные, не просьбы, не услуги." }],
  "arbuz:d40": ["Скидки Arbuz от 40%", { min_discount: 40 }],
  "arbuz:d60": ["Скидки Arbuz от 60%", { min_discount: 60 }],
};

export type InputKind = "number" | "list" | "url" | "text";
export interface Step {
  key: string;
  q: string;
  opts?: [string, unknown][];
  text?: InputKind;
}
export interface Wizard {
  base: Params;
  steps: Step[];
  title: (p: Params) => string;
}

const cap = (s: unknown) => String(s ?? "").replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const mln = (p: Params) => (p.max_price ? ` до ${Math.floor(Number(p.max_price) / M)} млн` : "");
const rooms = (p: Params) => ((p.rooms as string[] | undefined) ?? []).map((r) => r.split(".")[0]).join("+") || "любая";

const carSteps: Step[] = [
  { key: "make", q: "🚗 Марка латиницей, как в адресе сайта: <i>toyota</i>, <i>hyundai</i>, <i>lada-vaz</i>", text: "text" },
  { key: "model", q: "Модель: <i>camry</i>, <i>accent</i>. Или «Любая».", opts: [["Любая", ""]], text: "text" },
  { key: "year_from", q: "📅 Год от?", opts: [["2010", 2010], ["2015", 2015], ["2018", 2018], ["2020", 2020], ["Любой", null]], text: "number" },
  { key: "max_price", q: "💰 Бюджет до?", opts: [["5 млн", 5 * M], ["8 млн", 8 * M], ["12 млн", 12 * M], ["20 млн", 20 * M], ["Любой", null]], text: "number" },
];

export const WIZARDS: Record<string, Wizard> = {
  "olx:custom": {
    base: { mode: "search", exclude: ["куплю", "ищу"], ai: false },
    steps: [
      { key: "queries", q: "🔎 Что ищем на OLX? Напиши, например: <i>велосипед, коляска</i>", text: "list" },
      { key: "max_price", q: "💰 До какой цены?", opts: [["Даром", 0], ["до 5 000 ₸", 5000], ["до 20 000 ₸", 20000], ["до 100 000 ₸", 100000], ["Любая", null]], text: "number" },
    ],
    title: (p) => `OLX: ${((p.queries as string[]) ?? []).join(", ")}`.slice(0, 60),
  },
  "olx:url": {
    base: { mode: "search", exclude: [], ai: false, max_price: null },
    steps: [{ key: "url", q: "🔗 Открой поиск на olx.kz, настрой фильтры и пришли ссылку из адресной строки.", text: "url" }],
    title: () => "OLX: мой поиск",
  },
  "krisha:flat": {
    base: { deal: "prodazha", type: "kvartiry" },
    steps: [
      { key: "rooms", q: "🛏 Сколько комнат?", opts: [["1", ["1"]], ["2", ["2"]], ["3", ["3"]], ["4+", ["4", "5.100"]], ["Любые", []]] },
      { key: "max_price", q: "💰 Бюджет до? Можно написать число.", opts: [["25 млн", 25 * M], ["40 млн", 40 * M], ["60 млн", 60 * M], ["100 млн", 100 * M], ["Любой", null]], text: "number" },
      { key: "owner_only", q: "👤 Только от хозяев?", opts: [["Да", true], ["Неважно", false]] },
    ],
    title: (p) => `Квартира ${rooms(p)}к${mln(p)}`,
  },
  "krisha:rent": {
    base: { deal: "arenda", type: "kvartiry" },
    steps: [
      { key: "rooms", q: "🛏 Сколько комнат?", opts: [["1", ["1"]], ["2", ["2"]], ["3", ["3"]], ["Любые", []]] },
      { key: "max_price", q: "💰 До скольких в месяц?", opts: [["200 тыс", 200000], ["300 тыс", 300000], ["450 тыс", 450000], ["Любая", null]], text: "number" },
      { key: "owner_only", q: "👤 Только от хозяев?", opts: [["Да", true], ["Неважно", false]] },
    ],
    title: (p) => `Аренда ${rooms(p)}к` + (p.max_price ? ` до ${Math.floor(Number(p.max_price) / 1000)} тыс` : ""),
  },
  "krisha:house": {
    base: { deal: "prodazha", type: "doma-dachi" },
    steps: [
      { key: "city", q: "📍 Где?", opts: [["Алматы", "almaty"], ["Алматинская обл.", "almatinskaja-oblast"]] },
      { key: "max_price", q: "💰 Бюджет до?", opts: [["50 млн", 50 * M], ["80 млн", 80 * M], ["150 млн", 150 * M], ["Любой", null]], text: "number" },
    ],
    title: (p) => `Дом${mln(p)}`,
  },
  "krisha:land": {
    base: { deal: "prodazha", type: "uchastkov" },
    steps: [
      { key: "city", q: "📍 Где?", opts: [["Алматы", "almaty"], ["Алматинская обл.", "almatinskaja-oblast"]] },
      { key: "max_price", q: "💰 Бюджет до?", opts: [["10 млн", 10 * M], ["20 млн", 20 * M], ["40 млн", 40 * M], ["Любой", null]], text: "number" },
      { key: "min_area", q: "📐 Сколько соток минимум?", opts: [["4", 4], ["6", 6], ["10", 10], ["Неважно", null]], text: "number" },
    ],
    title: (p) => `Участок${mln(p)}`,
  },
  "krisha:url": {
    base: {},
    steps: [{ key: "url", q: "🔗 Открой поиск на krisha.kz, настрой фильтры и пришли ссылку.", text: "url" }],
    title: () => "Krisha: мой поиск",
  },
  "kolesa:car": {
    base: {},
    steps: carSteps,
    title: (p) => `${cap(p.make)} ${cap(p.model)}`.trim() + (p.year_from ? ` от ${p.year_from}` : ""),
  },
  "kolesa:deal": {
    base: { deals_only: true },
    steps: carSteps,
    title: (p) => `🔥 ${`${cap(p.make)} ${cap(p.model)}`.trim()} ниже рынка`,
  },
  "kolesa:url": {
    base: {},
    steps: [{ key: "url", q: "🔗 Открой поиск на kolesa.kz, настрой фильтры и пришли ссылку.", text: "url" }],
    title: () => "Kolesa: мой поиск",
  },
  "hh:job": {
    base: { area: "160", ai: true },
    steps: [
      { key: "min_salary", q: "💵 Зарплата от?", opts: [["300 тыс", 300000], ["500 тыс", 500000], ["800 тыс", 800000], ["1,2 млн", 1_200_000]], text: "number" },
      { key: "ai_prompt", q: "🧑‍💻 Пара строк о себе: что умеешь и чего хочешь. ИИ подберёт вакансии даже без точных слов.", opts: [["Пропустить", ""]], text: "text" },
    ],
    title: (p) => `Вакансии Алматы от ${Math.floor(Number(p.min_salary || 0) / 1000)} тыс`,
  },
  "goszakup:tender": {
    base: {},
    steps: [
      { key: "name", q: "🏛 Какое слово искать в названии закупки? Например: <i>мебель</i>", text: "text" },
      { key: "min_price", q: "💰 Сумма от?", opts: [["Любая", null], ["1 млн", M], ["10 млн", 10 * M], ["100 млн", 100 * M]], text: "number" },
    ],
    title: (p) => `Госзакуп: ${p.name ?? ""}`.slice(0, 60),
  },
};

/** Разбор ответа, набранного текстом: «15 млн», «300к», «a, b». Бросает Error с понятным текстом. */
export function parseInput(kind: InputKind, raw: string): unknown {
  const text = raw.trim();
  if (kind === "number") {
    const t = text.toLowerCase().replace(/\s/g, "").replace(",", ".");
    const mult = t.includes("млн") ? M : t.includes("тыс") || t.endsWith("к") || t.endsWith("k") ? 1000 : 1;
    const num = t.replace(/[^\d.]/g, "");
    if (!num || !Number.isFinite(Number(num))) throw new Error("Нужно число, например 15000000 или «15 млн»");
    return Math.trunc(Number(num) * mult);
  }
  if (kind === "list") return words(text);
  if (kind === "url") {
    if (!text.startsWith("https://")) throw new Error("Нужна ссылка, которая начинается с https://");
    return text;
  }
  return text.slice(0, 300);
}
