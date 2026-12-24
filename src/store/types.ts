import type { Item, Params, SentItem, Stats, Sub, User } from "../types.js";

/** Хранилище. Основная реализация — MongoDB (mongo.ts); memory.ts для тестов и пробного запуска без базы. */
export interface Store {
  close(): Promise<void>;

  getMeta(k: string): Promise<string | null>;
  setMeta(k: string, v: string): Promise<void>;
  delMeta(k: string): Promise<void>;
  /** Замок с истечением: true, если взяли (или прежний истёк). Нужен, когда одновременно работают несколько копий функции. */
  tryLock(key: string, ttlSec: number): Promise<boolean>;
  unlock(key: string): Promise<void>;

  upsertUser(id: number, name: string): Promise<void>;
  getUser(id: number): Promise<User | null>;
  setUserFlag(id: number, flag: "quiet" | "paused", value: boolean): Promise<void>;

  addSub(userId: number, source: string, title: string, params: Params, intervalMin: number): Promise<number>;
  updateSub(id: number, userId: number, fields: Partial<Pick<Sub, "title" | "params" | "active" | "intervalMin">>): Promise<void>;
  deleteSub(id: number, userId: number): Promise<void>;
  getSub(id: number, userId?: number): Promise<Sub | null>;
  listSubs(userId: number): Promise<Sub[]>;
  dueSubs(at: number): Promise<Sub[]>;
  markRun(id: number, status: string, firstDone?: boolean): Promise<void>;

  filterUnseen(subId: number, ids: string[]): Promise<Set<string>>;
  markSeen(subId: number, ids: string[]): Promise<void>;
  prune(days?: number): Promise<void>;

  addSent(subId: number, userId: number, source: string, item: Item): Promise<number>;
  getSent(id: number, userId: number): Promise<SentItem | null>;
  setSent(id: number, userId: number, field: "saved" | "feedback", value: number | boolean): Promise<void>;
  /** Перезаписывает сохранённое объявление (например, когда узнали номер телефона). */
  setSentItem(id: number, userId: number, item: Item): Promise<void>;
  savedItems(userId: number, limit?: number): Promise<SentItem[]>;
  recentSent(userId: number, limit?: number): Promise<SentItem[]>;
  feedbackExamples(subId: number, value: -1 | 1, limit?: number): Promise<string[]>;
  stats(userId: number): Promise<Stats>;

  addMarket(key: string, itemId: string, price: number): Promise<void>;
  /** Медиана цены и число объявлений за 90 дней. */
  marketStats(key: string): Promise<{ median: number; n: number } | null>;
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
