/** Команды, меню, мастер создания подписки, кнопки на карточках (grammY). */
import { Bot, GrammyError, type Context, type InlineKeyboard } from "grammy";
import type { BotFullInfo } from "grammy/types";
import { settings } from "./config.js";
import { loginUrl } from "./auth.js";
import { background } from "./bg.js";
import type { Engine } from "./engine.js";
import { INSTANT, WIZARDS, parseInput } from "./presets.js";
import { checkUrl as kolesaUrl } from "./sources/kolesa.js";
import { checkUrl as krishaUrl } from "./sources/krisha.js";
import { GoneError, checkOffer, checkUrl as olxUrl, fetchPhones } from "./sources/olx.js";
import { BlockedError, SourceError, fmtPrice } from "./sources/base.js";
import { SOURCES, defaults } from "./sources/index.js";
import type { Store } from "./store/types.js";
import type { Batch, Params, SentItem } from "./types.js";
import * as ui from "./ui.js";
import { BLUE, GREEN, btn, e, kb } from "./ui.js";

export const CHECK_URL: Record<string, (u: string) => string> = { olx: olxUrl, krisha: krishaUrl, kolesa: kolesaUrl };

export const COMMANDS = [
  { command: "menu", description: "Главное меню" },
  { command: "subs", description: "Мои подписки" },
  { command: "check", description: "Проверить всё сейчас" },
  { command: "fav", description: "Избранное" },
  { command: "stats", description: "Статистика" },
  { command: "app", description: "Открыть приложение" },
  { command: "panel", description: "Веб-панель в браузере" },
  { command: "pause", description: "Пауза: не присылать находки" },
  { command: "resume", description: "Снять с паузы" },
  { command: "help", description: "Как пользоваться" },
];

/** Доступ: бот личный. ALLOWED_USER_IDS, а если не задан — владельцем становится первый /start. */
export async function isAllowed(store: Store, uid: number, register = false): Promise<boolean> {
  if (settings.allowedUserIds.size) return settings.allowedUserIds.has(uid);
  const owner = await store.getMeta("owner_id");
  if (owner === null && register) {
    await store.setMeta("owner_id", String(uid));
    console.warn(`Владелец бота: ${uid} (первый /start). Задай ALLOWED_USER_IDS, чтобы зафиксировать.`);
    return true;
  }
  return owner !== null && Number(owner) === uid;
}

interface WizState { key: string; code: string; i: number; params: Params }

const HTML_METHODS = new Set(["sendMessage", "editMessageText", "sendPhoto", "editMessageCaption"]);

export function createBot(token: string, store: Store, engine: Engine, botInfo?: BotFullInfo): Bot {
  // botInfo из базы избавляет от запроса getMe при каждом холодном старте функции
  const bot = new Bot(token, botInfo ? { botInfo } : {});
  // HTML-разметка по умолчанию во всех сообщениях
  bot.api.config.use((prev, method, payload, signal) => {
    if (HTML_METHODS.has(method) && payload && !(payload as any).parse_mode) (payload as any).parse_mode = "HTML";
    return prev(method, payload, signal);
  });

  // Состояние мастера храним в базе: на Vercel каждое сообщение может попасть в новую копию функции
  const wiz = {
    get: async (uid: number): Promise<WizState | undefined> => {
      const raw = await store.getMeta(`wiz:${uid}`);
      return raw ? (JSON.parse(raw) as WizState) : undefined;
    },
    set: (uid: number, st: WizState) => store.setMeta(`wiz:${uid}`, JSON.stringify(st)),
    delete: (uid: number) => store.delMeta(`wiz:${uid}`),
  };
  const noPreview = { link_preview_options: { is_disabled: true } };

  bot.use(async (ctx, next) => {
    const user = ctx.from;
    if (!user) return;
    const isStart = Boolean(ctx.message?.text?.startsWith("/start"));
    if (await isAllowed(store, user.id, isStart)) {
      await store.upsertUser(user.id, user.first_name ?? "");
      return next();
    }
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "🔒 Это личный бот", show_alert: true });
    else if (ctx.message) await ctx.reply("🔒 Это личный бот. Доступ есть только у владельца.");
  });

  async function editOrSend(ctx: Context, text: string, markup?: InlineKeyboard) {
    const other = { reply_markup: markup, ...noPreview };
    if (ctx.callbackQuery?.message) {
      try {
        await ctx.editMessageText(text, other);
        return;
      } catch (ex) {
        if (ex instanceof GrammyError && ex.description.includes("message is not modified")) return;
      }
    }
    await ctx.reply(text, other);
  }

  async function showHome(ctx: Context) {
    const st = await store.stats(ctx.from!.id);
    await editOrSend(ctx, ui.homeText(ctx.from!.first_name || "друг", st), ui.homeKb());
  }

  async function createSub(ctx: Context, key: string, title: string, params: Params) {
    const uid = ctx.from!.id;
    const id = await store.addSub(uid, key, title, params, settings.defaultIntervalMin);
    const sub = (await store.getSub(id, uid))!;
    await editOrSend(ctx, `🎉 <b>Готово!</b> Подписка создана, сейчас проверю первый раз.\n\n${ui.subText(sub)}`, ui.subKb(sub));
    background(() => engine.runSub(sub), "first run");
  }

  // ---------- веб-панель в браузере ----------
  async function sendPanelLink(ctx: Context) {
    const url = loginUrl(ctx.from!.id);
    if (!url) return ctx.reply("🖥 Веб-панель работает, когда у бота есть адрес https (на Vercel он есть сам, локально нужен WEBAPP_URL).");
    await ctx.reply(
      "🖥 <b>Вход в веб-панель</b>\n\nКнопка ниже откроет панель в браузере. Ссылка одноразовая, действует 15 минут, никому её не пересылай. " +
        "На компьютере удобнее нажать её в Telegram Desktop, тогда вход останется в твоём браузере на 30 дней.",
      { reply_markup: kb([btn("🔐 Открыть панель", undefined, { url, style: GREEN })]) },
    );
  }
  bot.command("panel", sendPanelLink);
  bot.callbackQuery("panel", async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendPanelLink(ctx);
  });

  // ---------- главное меню ----------
  /** Пауза для всех подписок: понятный текст и кнопка над полем ввода. */
  async function setPaused(ctx: Context, paused: boolean) {
    await store.setUserFlag(ctx.from!.id, "paused", paused);
    await ctx.reply(ui.pauseText(paused), { reply_markup: ui.replyKb(paused) });
  }

  bot.command(["start", "menu", "new"], async (ctx) => {
    await wiz.delete(ctx.from!.id);
    if (ctx.match === "panel") return sendPanelLink(ctx);
    if (ctx.message?.text.startsWith("/start")) {
      // кнопки над полем ввода: пауза, меню, подписки
      const user = await store.getUser(ctx.from!.id);
      await ctx.reply("Кнопки внизу всегда под рукой: ⏸ пауза для всех находок, 🏠 меню и 📋 подписки.", { reply_markup: ui.replyKb(Boolean(user?.paused)) });
    }
    await showHome(ctx);
  });
  bot.hears(ui.PAUSE_LABEL, (ctx) => setPaused(ctx, true));
  bot.hears(ui.RESUME_LABEL, (ctx) => setPaused(ctx, false));
  bot.hears(ui.MENU_LABEL, async (ctx) => {
    await wiz.delete(ctx.from!.id);
    await showHome(ctx);
  });
  bot.hears(ui.SUBS_LABEL, async (ctx) => {
    const subs = await store.listSubs(ctx.from!.id);
    await ctx.reply(ui.subsText(subs), { reply_markup: ui.subsKb(subs) });
  });
  bot.callbackQuery("home", async (ctx) => {
    await wiz.delete(ctx.from.id);
    await showHome(ctx);
    await ctx.answerCallbackQuery();
  });
  bot.callbackQuery("noop", (ctx) => ctx.answerCallbackQuery());

  bot.command("help", (ctx) =>
    ctx.reply(
      "ℹ️ <b>Как пользоваться</b>\n\n" +
        "1. Выбери сайт в /menu и нажми готовый вариант, или вставь ссылку на поиск с сайта.\n" +
        "2. Я проверяю подписки по расписанию и присылаю только новое.\n" +
        "3. Жми 👍 или 👎 под находкой: ИИ запомнит и будет точнее.\n\n" +
        "<b>Команды</b>\n" +
        "/menu — главное меню\n/subs — мои подписки\n/check — проверить всё сейчас\n" +
        "/fav — избранное\n/stats — статистика\n/pause и /resume — остановить или возобновить уведомления\n" +
        "/app — открыть приложение\n/panel — ссылка на веб-панель в браузере\n/cancel — отменить ввод",
      { reply_markup: kb(ui.appBtn(), [btn("🏠 В меню", "home", { style: BLUE })]) },
    ),
  );

  bot.command("app", (ctx) =>
    settings.hasWebapp
      ? ctx.reply("📱 Приложение с плитками, формами и лентой находок:", { reply_markup: kb(ui.appBtn()) })
      : ctx.reply("📱 Приложение ещё не подключено: в .env нужен WEBAPP_URL с адресом https. Инструкция в README."),
  );

  bot.command("cancel", async (ctx) => {
    await wiz.delete(ctx.from!.id);
    await ctx.reply("Отменил.", { reply_markup: kb([btn("🏠 В меню", "home")]) });
  });

  // ---------- источник, пресеты, мастер ----------
  bot.callbackQuery(/^src:(\w+)$/, async (ctx) => {
    const key = ctx.match[1];
    if (SOURCES[key]) await editOrSend(ctx, ui.sourceText(key), ui.sourceKb(key));
    await ctx.answerCallbackQuery();
  });

  async function askStep(ctx: Context, st: WizState) {
    const w = WIZARDS[`${st.key}:${st.code}`];
    const step = w.steps[st.i];
    const opts = step.opts ?? [];
    const rows = [];
    for (let j = 0; j < opts.length; j += 3) rows.push(opts.slice(j, j + 3).map(([label], k) => btn(label, `wz:${j + k}`)));
    rows.push([btn("✖️ Отмена", "home")]);
    await editOrSend(ctx, `<i>Шаг ${st.i + 1} из ${w.steps.length}</i>\n${step.q}`, kb(...rows));
  }

  async function nextStep(ctx: Context, st: WizState, value: unknown) {
    const w = WIZARDS[`${st.key}:${st.code}`];
    const step = w.steps[st.i];
    st.params[step.key] = value;
    if (step.key === "queries" && st.key === "olx") st.params.include = [];
    if (st.i + 1 < w.steps.length) {
      st.i++;
      await askStep(ctx, st);
      return;
    }
    await wiz.delete(ctx.from!.id);
    await createSub(ctx, st.key, w.title(st.params) || SOURCES[st.key].name, st.params);
  }

  bot.callbackQuery(/^pre:(\w+):(\w+)$/, async (ctx) => {
    const [, key, code] = ctx.match;
    const src = SOURCES[key];
    if (!src) return ctx.answerCallbackQuery();
    const [ok, why] = src.enabled();
    if (!ok) return ctx.answerCallbackQuery({ text: `Пока выключен: ${why}`.slice(0, 190), show_alert: true });
    const inst = INSTANT[`${key}:${code}`];
    if (inst) {
      await ctx.answerCallbackQuery({ text: "Создаю…" });
      await createSub(ctx, key, inst[0], { ...defaults(key), ...structuredClone(inst[1]) });
      return;
    }
    const w = WIZARDS[`${key}:${code}`];
    if (!w) return ctx.answerCallbackQuery();
    const st: WizState = { key, code, i: 0, params: { ...defaults(key), ...structuredClone(w.base) } };
    await wiz.set(ctx.from.id, st);
    await askStep(ctx, st);
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^wz:(\d+)$/, async (ctx) => {
    const st = await wiz.get(ctx.from.id);
    await ctx.answerCallbackQuery();
    if (!st) return;
    const opt = WIZARDS[`${st.key}:${st.code}`].steps[st.i].opts?.[Number(ctx.match[1])];
    if (opt) await nextStep(ctx, st, structuredClone(opt[1]));
  });

  // ---------- подписки ----------
  bot.command("subs", async (ctx) => {
    const subs = await store.listSubs(ctx.from!.id);
    await ctx.reply(ui.subsText(subs), { reply_markup: ui.subsKb(subs) });
  });
  bot.callbackQuery("subs", async (ctx) => {
    const subs = await store.listSubs(ctx.from.id);
    await editOrSend(ctx, ui.subsText(subs), ui.subsKb(subs));
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^sub:(\d+)(?::(\w)(?::(\d+))?)?$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const act = ctx.match[2] ?? "";
    const uid = ctx.from.id;
    let sub = await store.getSub(id, uid);
    if (!sub) return ctx.answerCallbackQuery({ text: "Подписка не найдена", show_alert: true });
    if (act === "p") {
      await store.updateSub(id, uid, { active: false });
      await ctx.answerCallbackQuery({ text: `⏸ «${sub.title}» приостановлена. Остальные подписки работают как раньше.`, show_alert: true });
    } else if (act === "r") {
      await store.updateSub(id, uid, { active: true });
      await ctx.answerCallbackQuery({ text: `▶️ «${sub.title}» снова проверяется` });
    } else if (act === "c") {
      await ctx.answerCallbackQuery({ text: "🔍 Проверяю…" });
      const s0 = sub;
      // проверка может идти дольше, чем Telegram ждёт ответа на вебхук, поэтому в фоне
      background(async () => {
        const [sent, status] = await engine.runSub(s0, true);
        await ctx.reply(sent ? `🔍 «${e(s0.title)}»: прислал ${sent} новых.` : `🔍 «${e(s0.title)}»: ${e(status)}`);
      }, "manual check");
    } else if (act === "i" && ctx.match[3]) {
      await store.updateSub(id, uid, { intervalMin: Math.max(5, Number(ctx.match[3])) });
      await ctx.answerCallbackQuery({ text: "⏱ Сохранил" });
    } else if (act === "i") {
      await editOrSend(ctx, `⏱ Как часто проверять «${e(sub.title)}»?`, ui.intervalKb(id, sub.intervalMin));
      return ctx.answerCallbackQuery();
    } else if (act === "d") {
      await editOrSend(ctx, `🗑 Удалить подписку «${e(sub.title)}»? Находки в избранном останутся.`, ui.confirmDeleteKb(id));
      return ctx.answerCallbackQuery();
    } else if (act === "D") {
      await store.deleteSub(id, uid);
      await ctx.answerCallbackQuery({ text: "🗑 Удалена" });
      const subs = await store.listSubs(uid);
      return editOrSend(ctx, ui.subsText(subs), ui.subsKb(subs));
    } else await ctx.answerCallbackQuery();
    sub = await store.getSub(id, uid);
    if (sub) await editOrSend(ctx, ui.subText(sub), ui.subKb(sub));
  });

  bot.command("check", async (ctx) => {
    const subs = (await store.listSubs(ctx.from!.id)).filter((s) => s.active);
    if (!subs.length) return ctx.reply("Активных подписок нет. /menu, чтобы создать.");
    const note = await ctx.reply(`🔍 Проверяю ${subs.length} подписок…`);
    background(async () => {
      let total = 0;
      for (const s of subs) total += (await engine.runSub(s, true))[0];
      await ctx.api.editMessageText(note.chat.id, note.message_id, `✅ Проверил ${subs.length} подписок, новых находок: <b>${total}</b>.`);
    }, "check all");
  });

  // ---------- карточки находок ----------
  bot.callbackQuery(/^it:(\d+):(\w)$/, async (ctx) => {
    const sentId = Number(ctx.match[1]);
    const act = ctx.match[2];
    const uid = ctx.from.id;
    if (!(await store.getSent(sentId, uid))) return ctx.answerCallbackQuery();
    const answers: Record<string, [string, "saved" | "feedback", number | boolean]> = {
      s: ["⭐ В избранном", "saved", true],
      u: ["Убрал из избранного", "saved", false],
      g: ["👍 Учту", "feedback", 1],
      x: ["👎 Учту, похожие не пришлю", "feedback", -1],
    };
    const a = answers[act];
    if (a) await store.setSent(sentId, uid, a[1], a[2]);
    await ctx.answerCallbackQuery(a ? { text: a[0] } : {});
    const row = (await store.getSent(sentId, uid))!;
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: ui.itemKb(row.data, sentId, row.saved, row.feedback) });
    } catch {
      /* сообщение старое или не изменилось */
    }
  });

  // ---------- телефон продавца ----------
  /**
   * Спрашивает у OLX об одном объявлении и запоминает ответ: номер телефона, «только чат» или «уже снято».
   * Номер ещё не знаем: хватает запроса телефона, он же отвечает, живо ли объявление. Иначе проверяем само объявление.
   */
  async function refresh(row: SentItem, timeoutMs: number): Promise<void> {
    const extra = { ...row.data.extra };
    try {
      if (ui.canRevealPhone(row.data)) {
        const phones = await fetchPhones(row.data.id, timeoutMs);
        if (phones.length) extra.phones = phones;
        else extra.hasPhone = false;
      } else await checkOffer(row.data.id, timeoutMs);
      delete extra.gone; // продавец мог вернуть объявление
    } catch (ex) {
      if (!(ex instanceof GoneError)) throw ex;
      extra.gone = true;
    }
    // сам номер в логи не пишем
    console.log(`olx ${row.data.id}: ${extra.gone ? "снято" : extra.phones ? "живо, номер есть" : extra.hasPhone === false ? "живо, только чат" : "живо"}`);
    row.data.extra = extra;
    await store.setSentItem(row.id, row.userId, row.data);
  }

  bot.callbackQuery(/^ph:(\d+)$/, async (ctx) => {
    const sentId = Number(ctx.match[1]);
    const uid = ctx.from.id;
    const row = await store.getSent(sentId, uid);
    if (!row) return ctx.answerCallbackQuery({ text: "Объявление не найдено", show_alert: true });
    const lock = `ph:${sentId}`;
    if (!(await store.tryLock(lock, 40))) return ctx.answerCallbackQuery({ text: "Уже спрашиваю номер" });
    await ctx.answerCallbackQuery({ text: "📞 Спрашиваю номер у OLX…" });
    background(async () => {
      try {
        if (ui.canRevealPhone(row.data)) await refresh(row, 20_000);
      } catch (ex) {
        if (!(ex instanceof SourceError)) throw ex;
        await ctx.reply(
          ex instanceof BlockedError
            ? "📞 OLX сейчас не показывает номера боту: лимит или проверка. Открой объявление и нажми там «Показать телефон»."
            : "📞 Не получилось узнать номер. Попробуй ещё раз или открой объявление и нажми там «Показать телефон».",
        );
        return;
      } finally {
        await store.unlock(lock).catch(() => undefined);
      }
      const sub = await store.getSub(row.subId, uid);
      const title = sub?.title ?? row.title;
      const fresh = (await store.getSent(sentId, uid)) ?? row;
      const markup = { reply_markup: ui.itemKb(fresh.data, sentId, fresh.saved, fresh.feedback) };
      try {
        if (ctx.callbackQuery.message?.photo) await ctx.editMessageCaption({ caption: ui.itemCaption(fresh.data, row.source, title, 1024), ...markup });
        else await ctx.editMessageText(ui.itemCaption(fresh.data, row.source, title, 4000), { ...markup, ...noPreview });
      } catch {
        await ctx.reply(ui.isGoneItem(fresh.data) ? "🚫 Объявление уже снято с OLX." : ui.phoneLine(fresh.data) || "📞 Номера нет."); // карточку уже не изменить: пришлём номер отдельно
      }
    }, "show phone");
  });

  // ---------- список находок: листание и открытие карточки ----------
  async function getBatch(id: number, uid: number): Promise<Batch | null> {
    const raw = await store.getMeta(`batch:${id}`);
    if (!raw) return null;
    const b = JSON.parse(raw) as Batch;
    return b.userId === uid ? b : null;
  }

  bot.callbackQuery(/^pg:(\d+):(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const uid = ctx.from.id;
    const b = await getBatch(id, uid);
    if (!b) return ctx.answerCallbackQuery({ text: "Этот список уже недоступен", show_alert: true });
    const page = Math.min(Math.max(0, Number(ctx.match[2])), ui.pageCount(b) - 1);
    const ids = b.ids.slice(page * ui.PAGE_SIZE, (page + 1) * ui.PAGE_SIZE);
    const items = [];
    for (const sid of ids) {
      const row = await store.getSent(sid, uid);
      if (row) items.push(row.data);
    }
    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageText(ui.batchText(b, items, page), { reply_markup: ui.batchKb(id, b, page), ...noPreview });
    } catch {
      /* та же страница */
    }
  });

  bot.callbackQuery(/^op:(\d+)$/, async (ctx) => {
    const sentId = Number(ctx.match[1]);
    const uid = ctx.from.id;
    const row = await store.getSent(sentId, uid);
    if (!row) return ctx.answerCallbackQuery({ text: "Объявление не найдено", show_alert: true });
    await ctx.answerCallbackQuery();
    background(async () => {
      // человек сам открыл это объявление: узнаём, живо ли оно, и номер; не вышло — карточка придёт как есть
      if (ui.isOlxItem(row.data)) await refresh(row, 8_000).catch((ex) => console.warn(`olx ${row.data.id}: ${(ex as Error).message}`));
      const sub = await store.getSub(row.subId, uid);
      await engine.sendCard(uid, row.source, sub?.title ?? row.title, row.data, sentId, { saved: row.saved, feedback: row.feedback });
    }, "open card");
  });

  async function favView(uid: number): Promise<[string, InlineKeyboard]> {
    const items = await store.savedItems(uid);
    const text = !items.length
      ? "⭐ <b>Избранное пусто.</b>\nЖми «⭐ Сохранить» под находкой, и она появится здесь."
      : ["⭐ <b>Избранное</b>\n", ...items.slice(0, 20).map((it) => `${SOURCES[it.source]?.emoji ?? "•"} <a href="${e(it.url).replace(/"/g, "&quot;")}">${e(it.title.slice(0, 70))}</a> · ${e(fmtPrice(it.price))}`)].join("\n");
    return [text, kb(ui.appBtn("📱 Все находки в приложении", "#feed", BLUE), [btn("⬅️ В меню", "home")])];
  }
  bot.command("fav", async (ctx) => {
    const [text, markup] = await favView(ctx.from!.id);
    await ctx.reply(text, { reply_markup: markup, ...noPreview });
  });
  bot.callbackQuery("fav", async (ctx) => {
    const [text, markup] = await favView(ctx.from.id);
    await editOrSend(ctx, text, markup);
    await ctx.answerCallbackQuery();
  });

  // ---------- настройки и статистика ----------
  bot.callbackQuery(/^set(?::(quiet|pause))?$/, async (ctx) => {
    const uid = ctx.from.id;
    let user = await store.getUser(uid);
    if (ctx.match[1] === "quiet") await store.setUserFlag(uid, "quiet", !user?.quiet);
    if (ctx.match[1] === "pause") await store.setUserFlag(uid, "paused", !user?.paused);
    user = await store.getUser(uid);
    await editOrSend(ctx, ui.settingsText(user), ui.settingsKb(user));
    await ctx.answerCallbackQuery();
    if (ctx.match[1] === "pause") await ctx.reply(ui.pauseText(Boolean(user?.paused)), { reply_markup: ui.replyKb(Boolean(user?.paused)) });
  });

  bot.command(["pause", "resume"], async (ctx) => {
    await setPaused(ctx, ctx.message!.text.startsWith("/pause"));
  });

  async function statsText(uid: number) {
    const s = await store.stats(uid);
    const by = Object.entries(s.bySource).filter(([k]) => SOURCES[k]).map(([k, n]) => `${SOURCES[k].emoji} ${SOURCES[k].name}: ${n}`).join("\n") || "пока пусто";
    return (
      "📊 <b>Статистика</b>\n\n" +
      `📋 Подписок: ${s.active} активных из ${s.subs}\n` +
      `📬 Находок всего: ${s.sent}, за сутки: ${s.today}\n⭐ В избранном: ${s.saved}\n\n<b>По сайтам</b>\n${by}`
    );
  }
  bot.command("stats", async (ctx) => ctx.reply(await statsText(ctx.from!.id), { reply_markup: kb([btn("⬅️ В меню", "home")]) }));
  bot.callbackQuery("stats", async (ctx) => {
    await editOrSend(ctx, await statsText(ctx.from.id), kb([btn("⬅️ В меню", "home")]));
    await ctx.answerCallbackQuery();
  });

  // ---------- текст: ответ мастеру или ссылка на поиск ----------
  bot.on("message:text", async (ctx) => {
    const t = ctx.message.text.trim();
    const st = await wiz.get(ctx.from.id);
    if (st) {
      if (t.startsWith("/")) {
        await wiz.delete(ctx.from.id);
        return ctx.reply("Мастер отменён.");
      }
      const step = WIZARDS[`${st.key}:${st.code}`].steps[st.i];
      if (!step.text) return ctx.reply("Выбери вариант кнопкой выше 👆");
      let value: unknown;
      try {
        value = parseInput(step.text, t);
        if (step.text === "url") value = CHECK_URL[st.key](String(value));
      } catch (ex) {
        return ctx.reply(`🙈 ${e((ex as Error).message)}`);
      }
      return nextStep(ctx, st, value);
    }
    // ссылка без мастера: подписываемся на неё
    for (const [key, host] of [["olx", "olx.kz"], ["krisha", "krisha.kz"], ["kolesa", "kolesa.kz"]] as const) {
      if (t.startsWith("https://") && (t.split("/")[2] ?? "").includes(host)) {
        let url: string;
        try {
          url = CHECK_URL[key](t);
        } catch (ex) {
          return ctx.reply(`🙈 ${e(ex instanceof SourceError ? ex.message : String(ex))}`);
        }
        const params: Params = { ...defaults(key), url };
        if (key === "olx") Object.assign(params, { mode: "search", exclude: [], ai: false, max_price: null });
        return createSub(ctx, key, `${SOURCES[key].name}: мой поиск`, params);
      }
    }
    await ctx.reply("Не понял 🙂 Открой /menu или пришли ссылку на поиск OLX, Krisha или Kolesa.", { reply_markup: kb([btn("🏠 Меню", "home", { style: GREEN })]) });
  });

  bot.catch((err) => console.error("bot error", err.error));
  return bot;
}
