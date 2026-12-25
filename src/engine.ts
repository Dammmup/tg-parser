/** Проверка подписок: скачать → правила → только новое → рынок (Kolesa) → ИИ → отправить карточки. */
import { GrammyError } from "grammy";
import * as ai from "./ai.js";
import { settings } from "./config.js";
import { BlockedError, NotConfigured, SourceError, toNum } from "./sources/base.js";
import { SOURCES } from "./sources/index.js";
import { GoneError, checkOffer, fetchPhones } from "./sources/olx.js";
import type { Store } from "./store/types.js";
import { now, type Batch, type Item, type Params, type Sub, type User } from "./types.js";
import { PAGE_SIZE, batchKb, batchText, canRevealPhone, e, itemCaption, itemKb } from "./ui.js";

export const MAX_BATCH = 50; // больше за один проход не сохраняем: остальное лучше смотреть на сайте
export const MIN_MARKET_SAMPLES = 6;
export const PHONE_PAUSE_SEC = 3600; // OLX отказал в номере (лимит или проверка): час сами не спрашиваем

/** Часть Bot API, которая нужна движку (в тестах подставляется заглушка). */
export interface SendApi {
  sendMessage(chatId: number, text: string, other?: Record<string, unknown>): Promise<unknown>;
  sendPhoto(chatId: number, photo: string, other?: Record<string, unknown>): Promise<unknown>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fmtInt = (x: number) => Math.trunc(x).toLocaleString("en-US").replace(/,/g, " ");

export function localHour(tz = settings.timezone): number {
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: tz }).format(new Date())) % 24;
  } catch {
    return new Date().getHours();
  }
}

export class Engine {
  private running = new Set<number>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    public api: SendApi,
    public store: Store,
  ) {}

  /** Возвращает [сколько отправлено, статус]. */
  async runSub(sub: Sub, manual = false): Promise<[number, string]> {
    if (this.running.has(sub.id)) return [0, "уже проверяю"];
    // замок в базе: на Vercel одновременно могут работать несколько копий функции
    const lock = `run:${sub.id}`;
    if (!(await this.store.tryLock(lock, 300))) return [0, "уже проверяю"];
    this.running.add(sub.id);
    try {
      return await this.run(sub, manual);
    } finally {
      this.running.delete(sub.id);
      await this.store.unlock(lock).catch(() => undefined);
    }
  }

  private async run(sub: Sub, _manual: boolean): Promise<[number, string]> {
    const src = SOURCES[sub.source];
    if (!src) return [0, "неизвестный источник"];
    const params = sub.params;
    const first = !sub.firstDone;
    let raw: Item[];
    try {
      raw = await src.fetch(params);
    } catch (ex) {
      const msg = (ex as Error).message;
      let status: string;
      if (ex instanceof NotConfigured) status = `выключен: ${msg}`;
      else if (ex instanceof BlockedError) {
        status = `сайт не пустил: ${msg}`;
        await this.warnOnce(sub, `🚧 <b>${e(sub.title)}</b>: ${e(msg)}. Я не обхожу такие проверки. Обычно помогает запуск бота с компьютера или сервера в Казахстане.`);
      } else if (ex instanceof SourceError) {
        status = `ошибка: ${msg}`;
        await this.warnOnce(sub, `⚠️ <b>${e(sub.title)}</b>: ${e(msg)}`);
      } else throw ex;
      await this.store.markRun(sub.id, status);
      return [0, status];
    }

    if (src.key === "kolesa") {
      for (const it of raw) if (it.price && it.extra.marketKey) await this.store.addMarket(String(it.extra.marketKey), it.id, it.price);
    }

    const candidates = src.filter(raw, params);
    const newIds = await this.store.filterUnseen(sub.id, candidates.map((i) => i.id));
    let fresh = candidates.filter((i) => newIds.has(i.id));

    if (src.key === "kolesa") fresh = await this.market(fresh, params);

    if (params.ai && fresh.length) {
      const good = await this.store.feedbackExamples(sub.id, 1);
      const bad = await this.store.feedbackExamples(sub.id, -1);
      fresh = await ai.judge(fresh, src.aiBrief(params), good, bad);
    }

    await this.store.markSeen(sub.id, raw.map((i) => i.id));
    // Одна находка приходит карточкой с фото. Несколько — одним сообщением-списком по 5 штук с листанием.
    const batch = fresh.slice(0, MAX_BATCH);
    let sent = 0;
    if (batch.length === 1) sent = (await this.sendItem(sub, batch[0])) ? 1 : 0;
    else if (batch.length > 1) sent = await this.sendBatch(sub, batch, fresh.length, first);
    if (first && batch.length <= 1) {
      await this.sendText(
        sub.userId,
        sent
          ? `✅ Подписка «${e(sub.title)}» работает. Выше свежая находка, дальше буду присылать только новое.`
          : `✅ Подписка «${e(sub.title)}» работает. Сейчас подходящего нет, пришлю, как появится.`,
      );
    }
    const status = `ок: на странице ${raw.length}, подошло ${candidates.length}, новых ${fresh.length}, отправлено ${sent}`;
    await this.store.markRun(sub.id, status, true);
    return [sent, status];
  }

  private async market(items: Item[], params: Params): Promise<Item[]> {
    const pct = toNum(params.below_market_pct) || 12;
    const out: Item[] = [];
    for (const it of items) {
      const key = it.extra.marketKey ? String(it.extra.marketKey) : "";
      const st = key ? await this.store.marketStats(key) : null;
      let deal = false;
      if (st && it.price && st.n >= MIN_MARKET_SAMPLES) {
        const diff = ((st.median - it.price) / st.median) * 100;
        if (diff >= pct) {
          deal = true;
          it.badge = `🔥 на ${diff.toFixed(0)}% ниже рынка`;
          const tip = await ai.explainDeal(it, st.median, st.n);
          it.reason = tip || `медиана похожих ${fmtInt(st.median)} ₸ по ${st.n} объявлениям`;
        } else if (diff > 3) it.badge = `на ${diff.toFixed(0)}% ниже медианы`;
        else if (diff < -10) it.badge = `на ${(-diff).toFixed(0)}% дороже медианы`;
      }
      if (params.deals_only && !deal) continue;
      out.push(it);
    }
    return out;
  }

  // ---------- отправка ----------
  silent(user: User | null): boolean {
    if (!user?.quiet) return false;
    const h = localHour();
    return h >= 23 || h < 8;
  }

  /**
   * Спрашивает у OLX об одном объявлении и дополняет его: номер телефона, «только чат» или «уже снято».
   * Номер ещё не знаем: хватает запроса телефона, он же отвечает, живо ли объявление. Иначе проверяем само объявление.
   * Отказ и сбой объявление не меняют и уходят вызывающему ошибкой.
   */
  async refreshItem(it: Item, timeoutMs: number): Promise<void> {
    const extra = { ...it.extra };
    try {
      if (canRevealPhone(it)) {
        const phones = await fetchPhones(it.id, timeoutMs);
        if (phones.length) extra.phones = phones;
        else extra.hasPhone = false;
      } else await checkOffer(it.id, timeoutMs);
      delete extra.gone; // продавец мог вернуть объявление
    } catch (ex) {
      if (!(ex instanceof GoneError)) throw ex;
      extra.gone = true;
    }
    // сам номер в логи не пишем
    console.log(`olx ${it.id}: ${extra.gone ? "снято" : extra.phones ? "живо, номер есть" : extra.hasPhone === false ? "живо, только чат" : "живо"}`);
    it.extra = extra;
  }

  /**
   * Одиночная находка приходит сразу с номером: один запрос на одну отправленную карточку, для списков так не делаем.
   * Не вышло — в карточке останется кнопка. Если OLX отказал, час не спрашиваем сами, чтобы не долбить его.
   */
  private async addPhone(it: Item): Promise<void> {
    if (!canRevealPhone(it) || Number(await this.store.getMeta("phone_pause")) > now()) return;
    try {
      await this.refreshItem(it, 8_000);
    } catch (ex) {
      console.warn(`olx ${it.id}: ${(ex as Error).message}`);
      if (ex instanceof BlockedError) await this.store.setMeta("phone_pause", String(now() + PHONE_PAUSE_SEC));
    }
  }

  async sendItem(sub: Sub, it: Item): Promise<boolean> {
    await this.addPhone(it);
    const sentId = await this.store.addSent(sub.id, sub.userId, sub.source, it);
    const silent = this.silent(await this.store.getUser(sub.userId));
    return this.sendCard(sub.userId, sub.source, sub.title, it, sentId, { silent });
  }

  /** Сохраняет пачку находок и присылает первую страницу списка. Возвращает, сколько находок в пачке. */
  async sendBatch(sub: Sub, items: Item[], total: number, first: boolean): Promise<number> {
    const ids: number[] = [];
    for (const it of items) ids.push(await this.store.addSent(sub.id, sub.userId, sub.source, it));
    const b: Batch = { userId: sub.userId, subId: sub.id, title: sub.title, source: sub.source, ids, total, first };
    await this.store.setMeta(`batch:${ids[0]}`, JSON.stringify(b));
    const silent = this.silent(await this.store.getUser(sub.userId));
    const ok = await this.withRetry(sub.userId, () =>
      this.api.sendMessage(sub.userId, batchText(b, items.slice(0, PAGE_SIZE), 0), {
        parse_mode: "HTML", reply_markup: batchKb(ids[0], b, 0), disable_notification: silent, link_preview_options: { is_disabled: true },
      }),
    );
    return ok ? ids.length : 0;
  }

  /** Карточка одной находки: фото, описание и кнопки ⭐ 👍 👎. */
  async sendCard(uid: number, source: string, subTitle: string, it: Item, sentId: number, o: { silent?: boolean; saved?: boolean; feedback?: number } = {}): Promise<boolean> {
    const markup = itemKb(it, sentId, o.saved, o.feedback);
    return this.withRetry(uid, async () => {
      if (it.image) {
        try {
          await this.api.sendPhoto(uid, it.image, { caption: itemCaption(it, source, subTitle, 1024), parse_mode: "HTML", reply_markup: markup, disable_notification: o.silent });
          return;
        } catch (ex) {
          if (!(ex instanceof GrammyError && ex.error_code === 400)) throw ex; // картинку не скачать: шлём текстом
        }
      }
      await this.api.sendMessage(uid, itemCaption(it, source, subTitle, 4000), {
        parse_mode: "HTML", reply_markup: markup, disable_notification: o.silent, link_preview_options: { is_disabled: true },
      });
    });
  }

  /** До трёх попыток с ожиданием при 429; false, если отправить не вышло. */
  private async withRetry(uid: number, send: () => Promise<unknown>): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await send();
        return true;
      } catch (ex) {
        if (ex instanceof GrammyError) {
          if (ex.error_code === 429) {
            await sleep(((ex.parameters.retry_after ?? 3) + 1) * 1000);
            continue;
          }
          console.warn(ex.error_code === 403 ? `user ${uid} blocked the bot` : `send failed: ${ex.description}`);
          return false;
        }
        console.warn(`send failed: ${(ex as Error).message}`);
        return false;
      }
    }
    return false;
  }

  async sendText(uid: number, text: string) {
    try {
      await this.api.sendMessage(uid, text, { parse_mode: "HTML" });
    } catch (ex) {
      console.warn(`send text failed: ${(ex as Error).message}`);
    }
  }

  /** Об ошибке источника пишем не чаще раза в сутки на подписку. */
  private async warnOnce(sub: Sub, text: string) {
    const k = `warn:${sub.id}`;
    const last = await this.store.getMeta(k);
    if (last && now() - Number(last) < 86400) return;
    await this.store.setMeta(k, String(now()));
    await this.sendText(sub.userId, text);
  }

  // ---------- планировщик ----------
  /**
   * Проверяет подписки, у которых подошёл срок; до 3 одновременно.
   * budgetSec: после этого срока новые подписки не берём (на Vercel функция живёт ограниченное время),
   * оставшиеся проверит следующий вызов. Возвращает, сколько проверено и сколько осталось.
   */
  async tick(budgetSec = Infinity): Promise<{ checked: number; left: number }> {
    const until = Date.now() + budgetSec * 1000;
    const due = await this.store.dueSubs(now());
    const queue = [...due];
    let checked = 0;
    const worker = async () => {
      for (let s = Date.now() < until ? queue.shift() : undefined; s; s = Date.now() < until ? queue.shift() : undefined) {
        checked++;
        try {
          await this.runSub(s);
        } catch (ex) {
          console.error(`sub ${s.id} crashed`, ex);
          await this.store.markRun(s.id, "внутренняя ошибка, смотри логи");
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { checked, left: queue.length };
  }

  /** Один проход планировщика для вызова по расписанию (Vercel Cron или внешний пингер). */
  async cronRun(budgetSec: number) {
    if (!(await this.store.tryLock("tick", budgetSec + 60))) return { checked: 0, left: 0, skipped: true };
    try {
      const r = await this.tick(budgetSec);
      const day = Math.floor(Date.now() / 86_400_000);
      if ((await this.store.getMeta("pruned_day")) !== String(day)) {
        await this.store.setMeta("pruned_day", String(day));
        await this.store.prune();
      }
      return { ...r, skipped: false };
    } finally {
      await this.store.unlock("tick").catch(() => undefined);
    }
  }

  start(everySec = 30) {
    let ticks = 0;
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.tick();
        if (++ticks % 2880 === 0) await this.store.prune(); // раз в сутки чистим старое
      } catch (ex) {
        console.error("scheduler tick failed", ex);
      }
      if (!this.stopped) this.timer = setTimeout(loop, everySec * 1000);
    };
    void loop();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
