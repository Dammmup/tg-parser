/** Хранилище в памяти: для тестов и пробного запуска без MongoDB (данные пропадут при перезапуске). */
import { now, type Item, type Params, type SentItem, type Stats, type Sub, type User } from "../types.js";
import { median, type Store } from "./types.js";

export class MemoryStore implements Store {
  meta = new Map<string, string>();
  users = new Map<number, User>();
  subs = new Map<number, Sub>();
  seen = new Map<string, number>();
  sent = new Map<number, SentItem>();
  market = new Map<string, { key: string; price: number; ts: number }>();
  private seq = { subs: 0, sent: 0 };

  async close() {}
  async getMeta(k: string) { return this.meta.get(k) ?? null; }
  async setMeta(k: string, v: string) { this.meta.set(k, v); }
  async delMeta(k: string) { this.meta.delete(k); }
  private locks = new Map<string, number>();
  async tryLock(key: string, ttlSec: number) {
    if ((this.locks.get(key) ?? 0) > Date.now()) return false;
    this.locks.set(key, Date.now() + ttlSec * 1000);
    return true;
  }
  async unlock(key: string) { this.locks.delete(key); }

  async upsertUser(id: number, name: string) {
    const u = this.users.get(id);
    this.users.set(id, u ? { ...u, name } : { id, name, createdAt: now(), quiet: true, paused: false });
  }
  async getUser(id: number) { return this.users.get(id) ?? null; }
  async setUserFlag(id: number, flag: "quiet" | "paused", value: boolean) {
    const u = this.users.get(id);
    if (u) u[flag] = value;
  }

  async addSub(userId: number, source: string, title: string, params: Params, intervalMin: number) {
    const id = ++this.seq.subs;
    this.subs.set(id, { id, userId, source, title: title.slice(0, 80), params: structuredClone(params), active: true, intervalMin, lastRun: 0, lastStatus: "", firstDone: false, createdAt: now() });
    return id;
  }
  async updateSub(id: number, userId: number, f: Partial<Pick<Sub, "title" | "params" | "active" | "intervalMin">>) {
    const s = this.subs.get(id);
    if (!s || s.userId !== userId) return;
    if (f.title !== undefined) s.title = String(f.title).slice(0, 80);
    if (f.active !== undefined) s.active = Boolean(f.active);
    if (f.intervalMin !== undefined) s.intervalMin = f.intervalMin;
    if (f.params !== undefined) { s.params = structuredClone(f.params); s.firstDone = false; }
  }
  async deleteSub(id: number, userId: number) {
    if (this.subs.get(id)?.userId !== userId) return;
    this.subs.delete(id);
    for (const k of this.seen.keys()) if (k.startsWith(`${id}|`)) this.seen.delete(k);
  }
  async getSub(id: number, userId?: number) {
    const s = this.subs.get(id);
    return s && (userId === undefined || s.userId === userId) ? structuredClone(s) : null;
  }
  async listSubs(userId: number) { return [...this.subs.values()].filter((s) => s.userId === userId).map((s) => structuredClone(s)); }
  async dueSubs(at: number) {
    return [...this.subs.values()]
      .filter((s) => s.active && !this.users.get(s.userId)?.paused && s.lastRun + s.intervalMin * 60 <= at)
      .sort((a, b) => a.lastRun - b.lastRun)
      .map((s) => structuredClone(s));
  }
  async markRun(id: number, status: string, firstDone?: boolean) {
    const s = this.subs.get(id);
    if (!s) return;
    s.lastRun = now();
    s.lastStatus = status.slice(0, 200);
    if (firstDone !== undefined) s.firstDone = firstDone;
  }

  async filterUnseen(subId: number, ids: string[]) { return new Set(ids.filter((i) => !this.seen.has(`${subId}|${i}`))); }
  async markSeen(subId: number, ids: string[]) { for (const i of ids) if (!this.seen.has(`${subId}|${i}`)) this.seen.set(`${subId}|${i}`, now()); }
  async prune(days = 60) { for (const [k, ts] of this.seen) if (ts < now() - days * 86400) this.seen.delete(k); }

  async addSent(subId: number, userId: number, source: string, item: Item) {
    const id = ++this.seq.sent;
    this.sent.set(id, { id, subId, userId, source, itemId: item.id, title: item.title.slice(0, 200), url: item.url, price: item.price, data: structuredClone(item), ts: now(), saved: false, feedback: 0 });
    return id;
  }
  async getSent(id: number, userId: number) { const s = this.sent.get(id); return s && s.userId === userId ? structuredClone(s) : null; }
  async setSent(id: number, userId: number, field: "saved" | "feedback", value: number | boolean) {
    const s = this.sent.get(id);
    if (!s || s.userId !== userId) return;
    if (field === "saved") s.saved = Boolean(value);
    else s.feedback = Number(value) as -1 | 0 | 1;
  }
  async setSentItem(id: number, userId: number, item: Item) {
    const s = this.sent.get(id);
    if (s && s.userId === userId) s.data = structuredClone(item);
  }
  private byUser(userId: number) { return [...this.sent.values()].filter((s) => s.userId === userId).sort((a, b) => b.ts - a.ts || b.id - a.id); }
  async savedItems(userId: number, limit = 30) { return this.byUser(userId).filter((s) => s.saved).slice(0, limit); }
  async recentSent(userId: number, limit = 30) { return this.byUser(userId).slice(0, limit); }
  async feedbackExamples(subId: number, value: -1 | 1, limit = 8) {
    return [...this.sent.values()].filter((s) => s.subId === subId && s.feedback === value).slice(-limit).map((s) => s.title);
  }
  async stats(userId: number): Promise<Stats> {
    const subs = [...this.subs.values()].filter((s) => s.userId === userId);
    const sent = this.byUser(userId);
    const bySource: Record<string, number> = {};
    for (const s of sent) bySource[s.source] = (bySource[s.source] ?? 0) + 1;
    return { subs: subs.length, active: subs.filter((s) => s.active).length, sent: sent.length, today: sent.filter((s) => s.ts > now() - 86400).length, saved: sent.filter((s) => s.saved).length, bySource };
  }
  async addMarket(key: string, itemId: string, price: number) { this.market.set(`${key}|${itemId}`, { key, price, ts: now() }); }
  async marketStats(key: string) {
    const prices = [...this.market.values()].filter((m) => m.key === key && m.ts >= now() - 90 * 86400).map((m) => m.price);
    return prices.length ? { median: median(prices), n: prices.length } : null;
  }
}
