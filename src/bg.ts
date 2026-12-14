/** Фоновая работа после ответа. На Vercel функция живёт, пока промис не завершится (waitUntil), локально просто не ждём. */
import { waitUntil } from "@vercel/functions";

export function background(task: Promise<unknown> | (() => Promise<unknown>), label = "background task") {
  const p = (typeof task === "function" ? task() : task).catch((ex) => console.error(`${label} failed`, ex));
  waitUntil(p); // вне Vercel ничего не делает
  return p;
}
