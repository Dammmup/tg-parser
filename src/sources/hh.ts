/**
 * hh.kz: вакансии в Алматы по зарплате, а не только по словам.
 * С апреля 2026 hh отвечает 403 на поиск вакансий без авторизации, а robots.txt hh.kz
 * запрещает роботам страницы поиска. Поэтому модуль работает только с официальным
 * токеном API (dev.hh.ru → приложение → токен), и без него выключен.
 */
import { settings } from "../config.js";
import { makeItem, type Item, type Params } from "../types.js";
import { NotConfigured, Source, http, type Field } from "./base.js";

const API = "https://api.hh.ru/vacancies";
const AREAS = { "160": "Алматы", "159": "Астана", "40": "Весь Казахстан" };
const SCHEDULES = { "": "Любой", remote: "Удалённо", fullDay: "Полный день", flexible: "Гибкий", shift: "Сменный" };
const EXPERIENCE = { "": "Любой", noExperience: "Без опыта", between1And3: "1–3 года", between3And6: "3–6 лет", moreThan6: "6+ лет" };
const CUR: Record<string, string> = { KZT: "₸", RUR: "₽", USD: "$", EUR: "€" };

const n = (x: number) => x.toLocaleString("en-US").replace(/,/g, " ");

export function salaryText(s: any): [number | null, string] {
  if (!s) return [null, "з/п не указана"];
  const cur = CUR[s.currency ?? ""] ?? s.currency ?? "";
  const lo = s.from, hi = s.to;
  let t: string;
  if (lo && hi) t = `${n(lo)}–${n(hi)} ${cur}`;
  else if (lo) t = `от ${n(lo)} ${cur}`;
  else if (hi) t = `до ${n(hi)} ${cur}`;
  else return [null, "з/п не указана"];
  return [Number(lo || hi), t + (s.gross ? " до вычета" : " на руки")];
}

export function parseApi(data: any): Item[] {
  const items: Item[] = [];
  for (const v of Array.isArray(data?.items) ? data.items : []) {
    if (v?.id === undefined) continue;
    const [price, ptxt] = salaryText(v.salary);
    const desc = [v.snippet?.requirement, v.snippet?.responsibility].filter(Boolean).join(" ").replace(/<\/?highlighttext>/g, "");
    const emp = v.employer?.name ?? "";
    items.push(
      makeItem({
        id: String(v.id),
        title: String(v.name ?? ""),
        url: String(v.alternate_url ?? ""),
        price,
        priceText: ptxt,
        location: [emp, v.area?.name].filter(Boolean).join(", "),
        description: desc.slice(0, 1000),
        image: v.employer?.logo_urls?.["240"] ?? "",
        published: String(v.published_at ?? ""),
        extra: { employer: emp, schedule: v.schedule?.name ?? null, experience: v.experience?.name ?? null },
      }),
    );
  }
  return items;
}

export class HHSource extends Source {
  key = "hh";
  name = "Вакансии hh";
  emoji = "💼";
  about = "Вакансии hh.kz по зарплате и городу. ИИ сверяет с твоим описанием, даже без ключевых слов.";
  fields: Field[] = [
    { key: "area", label: "Город", type: "choice", options: AREAS, default: "160" },
    { key: "min_salary", label: "Зарплата от, ₸", type: "number", default: 500000 },
    { key: "text", label: "Запрос (необязательно)", type: "text" },
    { key: "schedule", label: "График", type: "choice", options: SCHEDULES, default: "" },
    { key: "experience", label: "Опыт", type: "choice", options: EXPERIENCE, default: "" },
    { key: "exclude", label: "Исключить слова", type: "list", default: ["сетевой маркетинг", "mlm", "без оклада"] },
    { key: "ai", label: "Фильтр ИИ", type: "bool", default: true },
    { key: "ai_prompt", label: "Обо мне (для ИИ)", type: "textarea", hint: "кто ты, что умеешь, что хочешь" },
  ];

  enabled(): [boolean, string] {
    if (!settings.hhAccessToken) return [false, "нужен токен API hh (HH_ACCESS_TOKEN): hh закрыл поиск вакансий без авторизации"];
    return [true, ""];
  }

  async fetch(params: Params): Promise<Item[]> {
    const [ok, why] = this.enabled();
    if (!ok) throw new NotConfigured(why);
    const q = new URLSearchParams({ area: String(params.area || "160"), per_page: "50", order_by: "publication_time", only_with_salary: "true", currency: "KZT" });
    if (params.min_salary) q.set("salary", String(Math.trunc(Number(params.min_salary))));
    if (params.text) q.set("text", String(params.text));
    if (params.schedule) q.set("schedule", String(params.schedule));
    if (params.experience) q.set("experience", String(params.experience));
    const headers = { Authorization: `Bearer ${settings.hhAccessToken}`, "HH-User-Agent": settings.hhUserAgent };
    return parseApi(await http.getJson(`${API}?${q}`, { headers }));
  }

  filter(items: Item[], params: Params): Item[] {
    const { min_price: _a, max_price: _b, ...rest } = params;
    return super.filter(items, rest);
  }

  aiBrief(params: Params): string {
    const about = String(params.ai_prompt ?? "");
    return about ? `Подходящая вакансия для соискателя. О соискателе: ${about}` : "";
  }
}
