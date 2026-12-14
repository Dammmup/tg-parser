/**
 * Госзакупки (goszakup.gov.kz) через официальный API OWS v3.
 * Токен выдаёт Минфин РК по заявке (goszakup.gov.kz → Разработчикам → OWS).
 * Без токена модуль выключен. Названия полей в API встречаются и в camelCase, и в snake_case,
 * поэтому разбор понимает оба варианта.
 */
import { settings } from "../config.js";
import { makeItem, type Item, type Params } from "../types.js";
import { NotConfigured, Source, SourceError, http, toNum, type Field } from "./base.js";

const GQL = "https://ows.goszakup.gov.kz/v3/graphql";
const REST = "https://ows.goszakup.gov.kz/v3/trd-buy";

const QUERY_CAMEL = `
query($limit: Int, $filter: TrdBuyFiltersInput!) {
  TrdBuy(limit: $limit, filters: $filter) {
    id numberAnno nameRu totalSum publishDate endDate refBuyStatusId refTradeMethodsId orgNameRu customerNameRu
  }
}`;
const QUERY_SNAKE = `
query($limit: Int, $filter: TrdBuyFiltersInput!) {
  trd_buy(limit: $limit, filters: $filter) {
    id number_anno name_ru total_sum publish_date end_date ref_buy_status_id ref_trade_methods_id org_name_ru
  }
}`;

function g(o: any, ...names: string[]): any {
  for (const k of names) if (o?.[k] !== null && o?.[k] !== undefined && o?.[k] !== "") return o[k];
  return null;
}

export function parseRows(rows: any[]): Item[] {
  const items: Item[] = [];
  for (const r of rows ?? []) {
    const rid = g(r, "id");
    if (rid === null) continue;
    const num = g(r, "numberAnno", "number_anno") ?? String(rid);
    const total = toNum(g(r, "totalSum", "total_sum"));
    const end = g(r, "endDate", "end_date") ?? "";
    const org = g(r, "orgNameRu", "org_name_ru", "customerNameRu", "customer_name_ru") ?? "";
    items.push(
      makeItem({
        id: String(rid),
        title: String(g(r, "nameRu", "name_ru") ?? `Объявление ${num}`),
        url: `https://goszakup.gov.kz/ru/announce/index/${rid}`,
        price: total,
        priceText: total ? `${Math.trunc(total).toLocaleString("en-US").replace(/,/g, " ")} ₸` : "сумма не указана",
        location: String(org),
        description: `№ ${num}` + (end ? `, приём заявок до ${String(end).slice(0, 16)}` : ""),
        published: String(g(r, "publishDate", "publish_date") ?? ""),
        extra: { number: num, end, status: g(r, "refBuyStatusId", "ref_buy_status_id") },
      }),
    );
  }
  return items;
}

export class GoszakupSource extends Source {
  key = "goszakup";
  name = "Госзакуп";
  emoji = "🏛";
  about = "Новые объявления госзакупок по словам и сумме.";
  fields: Field[] = [
    { key: "name", label: "Слово в названии", type: "text", hint: "например: мебель, ремонт, ноутбук" },
    { key: "include", label: "Ещё нужные слова", type: "list" },
    { key: "exclude", label: "Исключить слова", type: "list" },
    { key: "min_price", label: "Сумма от, ₸", type: "number" },
    { key: "max_price", label: "Сумма до, ₸", type: "number" },
    { key: "days", label: "За сколько дней смотреть", type: "number", default: 2 },
    { key: "ai", label: "Фильтр ИИ", type: "bool", default: false },
    { key: "ai_prompt", label: "Что ищу (для ИИ)", type: "textarea" },
  ];

  enabled(): [boolean, string] {
    if (!settings.goszakupToken) return [false, "нужен токен OWS от Минфина (GOSZAKUP_TOKEN)"];
    return [true, ""];
  }

  async fetch(params: Params): Promise<Item[]> {
    const [ok, why] = this.enabled();
    if (!ok) throw new NotConfigured(why);
    const headers = { Authorization: `Bearer ${settings.goszakupToken}`, "Content-Type": "application/json" };
    // дата в часовом поясе Алматы (UTC+5)
    const since = new Date(Date.now() + 5 * 3600_000 - Number(params.days || 2) * 86400_000).toISOString().slice(0, 10);
    const name = String(params.name ?? "").trim();
    let lastErr = "";
    for (const [query, root, fDate, fName] of [[QUERY_CAMEL, "TrdBuy", "publishDate", "nameRu"], [QUERY_SNAKE, "trd_buy", "publish_date", "name_ru"]] as const) {
      const filter: Record<string, unknown> = { [fDate]: [since, ""] };
      if (name) filter[fName] = `*${name}*`;
      let data: any;
      try {
        const r = await http.request(GQL, { method: "POST", headers, body: JSON.stringify({ query, variables: { limit: 100, filter } }) });
        data = JSON.parse(r.text);
      } catch (e) {
        if (e instanceof SourceError && e.name === "BlockedError") throw e;
        lastErr = (e as Error).message;
        continue;
      }
      if (data?.errors?.length) {
        lastErr = String(data.errors[0]?.message ?? "ошибка GraphQL");
        continue;
      }
      return parseRows(data?.data?.[root] ?? []);
    }
    // запасной путь: REST, свежие объявления, фильтруем у себя
    try {
      const data = await http.getJson(REST, { headers });
      let items = parseRows(data?.items ?? []);
      if (name) items = items.filter((i) => i.title.toLowerCase().includes(name.toLowerCase()));
      return items;
    } catch (e) {
      throw new SourceError(`Госзакуп: ${lastErr || (e as Error).message}`);
    }
  }
}
