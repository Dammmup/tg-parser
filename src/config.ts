/** Настройки из переменных окружения (.env). */
import { existsSync, readFileSync } from "node:fs";

function loadDotenv(path = ".env") {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
loadDotenv();

const env = (k: string, d = "") => process.env[k] ?? d;
const bool = (k: string, d = "") => ["1", "true", "yes", "on", "да"].includes(env(k, d).toLowerCase());
const ids = (k: string) =>
  new Set(
    env(k)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^-?\d+$/.test(s))
      .map(Number),
  );

export const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export const settings = {
  botToken: env("BOT_TOKEN"),
  groqApiKey: env("GROQ_API_KEY"),
  groqModel: env("GROQ_MODEL", "llama-3.3-70b-versatile"),
  allowedUserIds: ids("ALLOWED_USER_IDS"),
  // Публичный https-адрес бота: WEBAPP_URL, а на Vercel по умолчанию основной адрес проекта
  webappUrl: (env("WEBAPP_URL") || (env("VERCEL_PROJECT_PRODUCTION_URL") ? `https://${env("VERCEL_PROJECT_PRODUCTION_URL")}` : "")).replace(/\/+$/, ""),
  onVercel: Boolean(env("VERCEL")),
  // Секрет для /api/cron и /api/setup (Vercel Cron сам шлёт его в заголовке Authorization)
  cronSecret: env("CRON_SECRET"),
  // Ключ подписи входа в веб-панель; пусто = выводится из BOT_TOKEN. Смена ключа выкидывает все сессии.
  panelSecret: env("PANEL_SECRET"),
  // Сколько секунд один вызов /api/cron может проверять подписки (функция на Hobby живёт до 300 с)
  cronBudgetSec: Math.max(20, Number(env("CRON_BUDGET_SEC", "240")) || 240),
  webHost: env("WEB_HOST", "0.0.0.0"),
  webPort: Number(env("WEB_PORT", "8080")),
  mongoUri: env("MONGODB_URI"),
  mongoDb: env("MONGODB_DB", "telegram_parser"),
  defaultIntervalMin: Math.max(5, Number(env("DEFAULT_INTERVAL_MIN", "10")) || 10),
  hostDelaySec: Number(env("HOST_DELAY_SEC", "4")),
  timezone: env("TIMEZONE", "Asia/Almaty"),
  userAgent: env("USER_AGENT") || DEFAULT_UA,
  hhAccessToken: env("HH_ACCESS_TOKEN"),
  hhUserAgent: env("HH_USER_AGENT", "TelegramParser/1.0"),
  goszakupToken: env("GOSZAKUP_TOKEN"),
  enableArbuz: bool("ENABLE_ARBUZ", "true"),
  arbuzSourceUrls: env("ARBUZ_SOURCE_URLS", "https://arbuz.kz/api/v1/shop/publications-products/252416")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  get hasGroq() {
    return Boolean(this.groqApiKey);
  },
  get hasWebapp() {
    return this.webappUrl.startsWith("https://");
  },
};
