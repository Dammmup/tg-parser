/** Кнопки, плитки и карточки. Цвета кнопок Telegram: style "success" (зелёная), "danger" (красная), "primary" (синяя). */
import { InlineKeyboard, Keyboard } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import { settings } from "./config.js";
import { SOURCES } from "./sources/index.js";
import { fmtPrice } from "./sources/base.js";
import { now, type Batch, type Item, type Stats, type Sub, type User } from "./types.js";

type Style = "success" | "danger" | "primary";
export const GREEN: Style = "success", RED: Style = "danger", BLUE: Style = "primary";
type Btn = InlineKeyboardButton;

export function btn(text: string, cb?: string, o: { url?: string; style?: Style; app?: string } = {}): Btn {
  const base = { text, ...(o.style ? { style: o.style } : {}) };
  if (o.url) return { ...base, url: o.url } as Btn;
  if (o.app !== undefined) return { ...base, web_app: { url: `${settings.webappUrl}/webapp/${o.app}` } } as Btn;
  return { ...base, callback_data: cb || "noop" } as Btn;
}

/** Клавиатура из рядов; null и пустые ряды пропускаются. */
export function kb(...rows: (Btn | (Btn | null)[] | null | undefined)[]): InlineKeyboard {
  const out: Btn[][] = [];
  for (const r of rows) {
    if (!r) continue;
    const row = (Array.isArray(r) ? r : [r]).filter((x): x is Btn => Boolean(x));
    if (row.length) out.push(row);
  }
  return InlineKeyboard.from(out);
}

export const appBtn = (text = "📱 Открыть приложение", path = "", style: Style | undefined = GREEN) =>
  settings.hasWebapp ? btn(text, undefined, { app: path, style }) : null;

/** Экранирование для parse_mode HTML. */
export const e = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------- главное меню ----------
export function homeText(name: string, st: Partial<Stats>): string {
  return (
    `👋 <b>Привет, ${e(name)}!</b>\n` +
    "Я слежу за сайтами и присылаю только то, что тебе нужно. Отбор делает ИИ на Groq.\n\n" +
    `📋 Подписок: <b>${st.active ?? 0}</b> активных из ${st.subs ?? 0}\n` +
    `📬 Находок за сутки: <b>${st.today ?? 0}</b> · ⭐ в избранном: ${st.saved ?? 0}\n\n` +
    "Выбери, что искать:"
  );
}

const TILE_LABELS: Record<string, string> = { olx: "🛋 OLX даром", krisha: "🏠 Krisha", kolesa: "🚗 Kolesa", hh: "💼 Вакансии", goszakup: "🏛 Госзакуп", arbuz: "🛒 Скидки" };

export function homeKb(): InlineKeyboard {
  const tiles = Object.entries(TILE_LABELS).map(([key, label]) => btn(SOURCES[key].enabled()[0] ? label : `${label} 🔒`, `src:${key}`));
  return kb(
    tiles.slice(0, 2), tiles.slice(2, 4), tiles.slice(4, 6),
    [btn("📋 Мои подписки", "subs", { style: BLUE }), btn("⭐ Избранное", "fav")],
    [btn("⚙️ Настройки", "set"), btn("📊 Статистика", "stats")],
    appBtn(),
    settings.hasWebapp ? [btn("🖥 Веб-панель в браузере", "panel")] : null,
  );
}

// ---------- экран источника ----------
export const PRESETS: Record<string, [string, string, Style | undefined][]> = {
  olx: [["🎁 Даром в Алматы", "free", GREEN], ["🍫 До 1 000 ₸", "choco", undefined], ["🛋 Только мебель даром", "furniture", undefined], ["✏️ Свой поиск", "custom", undefined]],
  krisha: [["🏢 Квартира", "flat", undefined], ["🏡 Дом", "house", undefined], ["🌳 Участок", "land", undefined], ["🔑 Аренда квартиры", "rent", undefined]],
  kolesa: [["🚗 Марка и модель", "car", undefined], ["🔥 Только выгодные", "deal", GREEN]],
  hh: [["💼 Вакансии по зарплате", "job", GREEN]],
  goszakup: [["🏛 По слову и сумме", "tender", GREEN]],
  arbuz: [["🔥 Скидки от 40%", "d40", GREEN], ["💥 Скидки от 60%", "d60", undefined]],
};

const hasUrlField = (key: string) => SOURCES[key].fields.some((f) => f.key === "url");

export function sourceText(key: string): string {
  const s = SOURCES[key];
  const [ok, why] = s.enabled();
  const status = ok ? "🟢 Работает" : `🔒 Пока выключен: ${e(why)}`;
  const tip = hasUrlField(key) ? "\n\n🔗 Можно вставить ссылку на поиск с сайта: я буду следить за ней со всеми твоими фильтрами." : "";
  return `${s.emoji} <b>${e(s.name)}</b>\n${e(s.about)}\n\n${status}${tip}\n\nС чего начнём?`;
}

export function sourceKb(key: string): InlineKeyboard {
  const rows: (Btn | (Btn | null)[] | null)[] = [];
  const pre = PRESETS[key] ?? [];
  for (let i = 0; i < pre.length; i += 2) rows.push(pre.slice(i, i + 2).map(([label, code, st]) => btn(label, `pre:${key}:${code}`, { style: st })));
  if (hasUrlField(key)) rows.push([btn("🔗 Вставить ссылку поиска", `pre:${key}:url`)]);
  rows.push(appBtn("🧩 Тонкая настройка в приложении", `#new/${key}`, BLUE));
  rows.push([btn("⬅️ Назад", "home")]);
  return kb(...rows);
}

// ---------- подписки ----------
export function ago(ts: number): string {
  if (!ts) return "ещё не проверял";
  const d = now() - ts;
  if (d < 90) return "только что";
  if (d < 3600) return `${Math.floor(d / 60)} мин назад`;
  if (d < 86400) return `${Math.floor(d / 3600)} ч назад`;
  return `${Math.floor(d / 86400)} дн назад`;
}

export function subsText(subs: Sub[]): string {
  if (!subs.length) return "📋 <b>Подписок пока нет.</b>\nВыбери сайт в меню, и я начну искать.";
  const lines = ["📋 <b>Твои подписки</b>\n"];
  for (const s of subs) {
    const src = SOURCES[s.source];
    lines.push(`${s.active ? "🟢" : "⏸"} ${src?.emoji ?? "•"} <b>${e(s.title)}</b> · каждые ${s.intervalMin} мин · ${ago(s.lastRun)}`);
  }
  return lines.join("\n");
}

export function subsKb(subs: Sub[]): InlineKeyboard {
  const rows: (Btn | (Btn | null)[] | null)[] = subs.slice(0, 30).map((s) => [btn(`${s.active ? "🟢" : "⏸"} ${SOURCES[s.source]?.emoji ?? ""} ${s.title}`.slice(0, 60), `sub:${s.id}`)]);
  rows.push([btn("➕ Новая подписка", "home", { style: GREEN })]);
  rows.push(appBtn("📱 Управлять в приложении", "#subs", BLUE));
  return kb(...rows);
}

export function subText(s: Sub): string {
  const src = SOURCES[s.source];
  const status = s.active ? "🟢 активна" : "⏸ на паузе";
  const last = s.lastStatus ? `\n🩺 ${e(s.lastStatus)}` : "";
  return (
    `${src.emoji} <b>${e(s.title)}</b>\n${src.name} · ${status}\n` +
    `⏱ каждые ${s.intervalMin} мин · проверено ${ago(s.lastRun)}${last}\n\n` +
    `<blockquote expandable>${e(src.summary(s.params).slice(0, 900))}</blockquote>`
  );
}

export function subKb(s: Sub): InlineKeyboard {
  const id = s.id;
  const toggle = s.active ? btn("⏸ Приостановить эту", `sub:${id}:p`) : btn("▶️ Включить эту", `sub:${id}:r`, { style: GREEN });
  return kb(
    [toggle, btn("🔍 Проверить сейчас", `sub:${id}:c`, { style: BLUE })],
    [btn("⏱ Как часто", `sub:${id}:i`), btn("🗑 Удалить", `sub:${id}:d`, { style: RED })],
    appBtn("✏️ Изменить условия", `#sub/${id}`, undefined),
    [btn("⬅️ К подпискам", "subs")],
  );
}

export const INTERVALS = [5, 10, 15, 30, 60, 180];

export function intervalKb(id: number, cur: number): InlineKeyboard {
  const row = INTERVALS.map((m) => btn(`${m === cur ? "✅ " : ""}${m < 60 ? `${m} мин` : `${m / 60} ч`}`, `sub:${id}:i:${m}`));
  return kb(row.slice(0, 3), row.slice(3), [btn("⬅️ Назад", `sub:${id}`)]);
}

export const confirmDeleteKb = (id: number) => kb([btn("🗑 Да, удалить", `sub:${id}:D`, { style: RED }), btn("Отмена", `sub:${id}`)]);

// ---------- карточка находки ----------
export function when(published: string): string {
  if (!published) return "";
  published = published.replace(" ", "T");
  const hasTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(published);
  const d = new Date(published);
  if (!/^\d{4}-\d{2}-\d{2}/.test(published) || Number.isNaN(d.getTime())) return published.slice(0, 40);
  const fmt = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: hasTz ? settings.timezone : "UTC" });
  // дата без часового пояса считается местной и показывается как есть
  const local = hasTz ? d : new Date(`${published}Z`);
  const p = Object.fromEntries(fmt.formatToParts(local).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month} ${p.hour}:${p.minute}`;
}

/** Номера, которые уже известны: из текста объявления или после «Показать телефон». */
export const itemPhones = (item: Item): string[] => (Array.isArray(item.extra?.phones) ? item.extra.phones.map(String) : []);

/** Объявление с OLX, о котором можно спросить сам OLX. */
export const isOlxItem = (item: Item): boolean => /^\d+$/.test(item.id) && /^https:\/\/([\w-]+\.)*olx\.kz\//i.test(item.url);

/** При последнем открытии OLX ответил, что объявления больше нет. */
export const isGoneItem = (item: Item): boolean => item.extra?.gone === true;

/** Есть ли смысл спрашивать у OLX номер: объявление с OLX, номера ещё нет, и продавец не скрыл его совсем. */
export function canRevealPhone(item: Item): boolean {
  return isOlxItem(item) && !isGoneItem(item) && !itemPhones(item).length && item.extra?.hasPhone !== false;
}

/** Строка о связи с продавцом; пусто, если источник ничего о номере не говорит. */
export function phoneLine(item: Item, short = false): string {
  if (isGoneItem(item)) return short ? "🚫 уже снято" : "";
  const phones = itemPhones(item);
  if (phones.length) return `📞 ${e(phones.join(", "))}`;
  if (item.extra?.hasPhone === false) return short ? "💬 только чат" : "💬 Продавец не указал номер, связь только через чат OLX";
  if (item.extra?.hasPhone === true && short) return "📞 номер в карточке";
  return "";
}

export function itemCaption(item: Item, sourceKey: string, subTitle: string, limit = 1024): string {
  const src = SOURCES[sourceKey];
  const lines = [`${src.emoji} <b>${e(item.title.slice(0, 200))}</b>`];
  if (isGoneItem(item)) lines.push("🚫 <b>Уже снято:</b> этого объявления на OLX больше нет");
  lines.push(`💰 <b>${e(fmtPrice(item.price, item.priceText))}</b>` + (item.badge ? `  ${e(item.badge)}` : ""));
  if (item.location) lines.push(`📍 ${e(item.location.slice(0, 120))}`);
  const phone = phoneLine(item);
  if (phone) lines.push(phone);
  const w = when(item.published);
  if (w) lines.push(`🕒 ${e(w)}`);
  if (item.reason) lines.push(`🤖 ${e(item.reason)}${item.score !== undefined ? ` · ${item.score}/100` : ""}`);
  const tail = `\n<i>#${sourceKey} · «${e(subTitle.slice(0, 40))}»</i>`;
  const room = limit - lines.join("\n").length - tail.length - 40;
  if (item.description && room > 60) lines.push(`\n<blockquote expandable>${e(item.description.slice(0, room))}</blockquote>`);
  let out = lines.join("\n") + tail;
  if (out.length > limit) out = lines.slice(0, -1).join("\n") + tail; // экранирование могло раздуть описание
  return out;
}

export function itemKb(item: Item, sentId: number, saved = false, feedback = 0): InlineKeyboard {
  const save = saved ? btn("✅ Сохранено", `it:${sentId}:u`) : btn("⭐ Сохранить", `it:${sentId}:s`, { style: GREEN });
  const fb =
    feedback === -1 ? [btn("👎 Учту, похожие не пришлю", "noop")]
    : feedback === 1 ? [btn("👍 Учту, ищу похожие", "noop")]
    : [btn("👍 В точку", `it:${sentId}:g`), btn("👎 Не то", `it:${sentId}:x`, { style: RED })];
  return kb(
    canRevealPhone(item) ? [btn("📞 Показать телефон", `ph:${sentId}`, { style: GREEN })] : null,
    item.url.startsWith("http") && !isGoneItem(item) ? [btn("🔗 Открыть объявление", undefined, { url: item.url, style: BLUE })] : null,
    [save, ...fb],
  );
}

// ---------- настройки ----------
export function settingsText(user: Pick<User, "quiet" | "paused"> | null): string {
  const srcs = Object.values(SOURCES).map((s) => {
    const [ok, why] = s.enabled();
    return `${ok ? "🟢" : "🔒"} ${s.emoji} ${s.name}` + (ok ? "" : `: ${e(why)}`);
  });
  const groq = settings.hasGroq ? "🟢 подключён" : "🔒 нет ключа GROQ_API_KEY, работаю только по словам";
  return (
    "⚙️ <b>Настройки</b>\n\n" +
    `🤖 Groq: ${groq}\n` +
    `🌙 Ночью (23:00–08:00) без звука: <b>${user?.quiet ? "да" : "нет"}</b>\n` +
    `🔔 Уведомления: <b>${user?.paused ? "на паузе" : "включены"}</b>\n\n` +
    "<b>Источники</b>\n" + srcs.join("\n")
  );
}

export function settingsKb(user: Pick<User, "quiet" | "paused"> | null): InlineKeyboard {
  const quiet = user?.quiet ? btn("🌙 Ночью без звука: вкл", "set:quiet") : btn("🔔 Ночью со звуком", "set:quiet");
  const pause = user?.paused ? btn("▶️ Снять с паузы", "set:pause", { style: GREEN }) : btn("⏸ Пауза: не присылать находки", "set:pause", { style: RED });
  return kb([quiet], [pause], [btn("⬅️ В меню", "home")]);
}

// ---------- список находок с листанием ----------
export const PAGE_SIZE = 5;
export const pageCount = (b: Pick<Batch, "ids">) => Math.max(1, Math.ceil(b.ids.length / PAGE_SIZE));

/** Одна страница списка находок. items — объявления этой страницы, по порядку. */
export function batchText(b: Batch, items: Item[], page: number): string {
  const src = SOURCES[b.source];
  const pages = pageCount(b);
  const head = b.first
    ? `✅ Подписка «${e(b.title)}» работает. Нашёл подходящих: <b>${b.ids.length}</b>. Дальше пришлю только новое.`
    : `🆕 ${src?.emoji ?? ""} «${e(b.title)}»: новых <b>${b.ids.length}</b>`;
  const more = b.total > b.ids.length ? `\n<i>Нашлось ${b.total}, показываю первые ${b.ids.length}. Остальное смотри на сайте или сузь условия.</i>` : "";
  const rows = items.map((it, i) => {
    const n = page * PAGE_SIZE + i + 1;
    const title = e(it.title.slice(0, 120));
    const link = it.url.startsWith("http") ? `<a href="${e(it.url).replace(/"/g, "&quot;")}">${title}</a>` : title;
    const meta = [`💰 ${e(fmtPrice(it.price, it.priceText))}`, it.badge ? e(it.badge) : "", it.location ? `📍 ${e(it.location.slice(0, 60))}` : "", phoneLine(it, true)].filter(Boolean).join(" · ");
    const why = it.reason ? `\n🤖 ${e(it.reason.slice(0, 140))}` : "";
    return `<b>${n}.</b> ${link}\n${meta}${why}`;
  });
  const foot = `\n\n<i>Страница ${page + 1} из ${pages}. Нажми номер, чтобы открыть карточку с фото, телефоном и кнопками ⭐ 👍 👎.</i>`;
  let out = `${head}${more}\n\n${rows.join("\n\n")}${foot}`;
  if (out.length > 4000) out = out.slice(0, 3990) + "…"; // страховка от лимита 4096
  return out;
}

/** Кнопки страницы: номера находок и листание ◀️ ▶️. */
export function batchKb(batchId: number, b: Pick<Batch, "ids">, page: number): InlineKeyboard {
  const pages = pageCount(b);
  const ids = b.ids.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  const nums = ids.map((id, i) => btn(String(page * PAGE_SIZE + i + 1), `op:${id}`));
  const nav =
    pages > 1
      ? [
          page > 0 ? btn("◀️ Назад", `pg:${batchId}:${page - 1}`) : btn("·", "noop"),
          btn(`${page + 1}/${pages}`, "noop"),
          page < pages - 1 ? btn("Вперёд ▶️", `pg:${batchId}:${page + 1}`, { style: BLUE }) : btn("·", "noop"),
        ]
      : null;
  return kb(nums, nav);
}

// ---------- нижняя клавиатура над полем ввода ----------
export const PAUSE_LABEL = "⏸ Пауза: не присылать находки";
export const RESUME_LABEL = "▶️ Снять с паузы";
export const MENU_LABEL = "🏠 Меню";
export const SUBS_LABEL = "📋 Мои подписки";

export function replyKb(paused: boolean): Keyboard {
  return new Keyboard().text(paused ? RESUME_LABEL : PAUSE_LABEL).row().text(MENU_LABEL).text(SUBS_LABEL).resized().persistent();
}

export function pauseText(paused: boolean): string {
  return paused
    ? "⏸ <b>Пауза включена.</b> Я перестал проверять сайты и присылать находки по всем подпискам. " +
        "Подписки, настройки и избранное сохранены.\n\nЧтобы снова получать новое, нажми «▶️ Снять с паузы» внизу."
    : "▶️ <b>Пауза снята.</b> Снова проверяю подписки по расписанию и присылаю новые находки.";
}
