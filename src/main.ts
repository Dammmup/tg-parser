/** Локальный запуск (компьютер, сервер, Docker): бот через long polling + планировщик + веб-сервер в одном процессе. */
import { configureBot, buildApp, openStore } from "./app.js";
import { settings } from "./config.js";
import { startWeb } from "./web.js";

async function main() {
  if (!settings.botToken) {
    console.error("Нет BOT_TOKEN. Скопируй .env.example в .env и впиши токен от @BotFather.");
    process.exit(1);
  }
  const store = await openStore();
  if (settings.mongoUri) console.info(`MongoDB: база ${settings.mongoDb}`);
  const app = buildApp(store);
  const { bot, engine } = app;

  await bot.api.deleteWebhook(); // если раньше бот жил на Vercel, вебхук мешает long polling
  await configureBot(bot, store, { webhook: false });
  if (!settings.hasWebapp) console.info("WEBAPP_URL не задан: Mini App и веб-панель по ссылке выключены, бот работает кнопками.");
  if (!settings.hasGroq) console.info("GROQ_API_KEY не задан: фильтр только по словам.");

  const server = startWeb(app.handle);
  console.info(`Веб-панель и Mini App: http://${settings.webHost}:${settings.webPort}/`);
  engine.start();

  const shutdown = async () => {
    engine.stop();
    await bot.stop();
    server.close();
    await store.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  await bot.start({ onStart: (me) => console.info(`Бот @${me.username} запущен`) });
}

main().catch((ex) => {
  console.error(ex);
  process.exit(1);
});
