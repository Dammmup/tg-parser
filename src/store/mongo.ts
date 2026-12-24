/** MongoDB-хранилище. Числовые id подписок и карточек (для коротких callback_data) берутся из коллекции counters. */
import { attachDatabasePool } from "@vercel/functions";
import { MongoClient, type Collection, type Db } from "mongodb";
import { now, type Item, type Params, type SentItem, type Stats, type Sub, type User } from "../types.js";
import { median, type Store } from "./types.js";

type Doc<T> = Omit<T, "id"> & { _id: number };
interface SeenDoc { subId: number; itemId: string; ts: number }
interface MarketDoc { key: string; itemId: string; price: number; ts: number }

export class MongoStore implements Store {
  private constructor(
    private client: MongoClient,
    private db: Db,
  ) {}

  static async connect(uri: string, dbName: string): Promise<MongoStore> {
    const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 8000, maxIdleTimeMS: 5000 });
    // на Vercel (Fluid compute) закрываем простаивающие соединения, когда функция засыпает
    if (process.env.VERCEL) attachDatabasePool(client);
    await client.connect();
    const s = new MongoStore(client, client.db(dbName));
    await s.ensureIndexes();
    return s;
  }

  private get users(): Collection<Doc<User>> { return this.db.collection("users"); }
  private get subs(): Collection<Doc<Sub>> { return this.db.collection("subs"); }
  private get seen(): Collection<SeenDoc> { return this.db.collection("seen"); }
  private get sent(): Collection<Doc<SentItem>> { return this.db.collection("sent"); }
  private get market(): Collection<MarketDoc> { return this.db.collection("market"); }
  private get meta(): Collection<{ _id: string; v: string }> { return this.db.collection("meta"); }
  private get locks(): Collection<{ _id: string; until: Date }> { return this.db.collection("locks"); }
  private get counters(): Collection<{ _id: string; seq: number }> { return this.db.collection("counters"); }

  private async ensureIndexes() {
    await Promise.all([
      this.subs.createIndex({ userId: 1 }),
      this.subs.createIndex({ active: 1, lastRun: 1 }),
      this.seen.createIndex({ subId: 1, itemId: 1 }, { unique: true }),
      this.seen.createIndex({ ts: 1 }),
      this.sent.createIndex({ userId: 1, ts: -1 }),
      this.sent.createIndex({ subId: 1, feedback: 1, ts: -1 }),
      this.market.createIndex({ key: 1, itemId: 1 }, { unique: true }),
      this.market.createIndex({ key: 1, ts: -1 }),
      this.locks.createIndex({ until: 1 }, { expireAfterSeconds: 3600 }),
    ]);
  }

  private async nextId(name: string): Promise<number> {
    const r = await this.counters.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
    return r!.seq;
  }

  private static out<T>(d: Doc<T> | null): T | null {
    if (!d) return null;
    const { _id, ...rest } = d;
    return { id: _id, ...rest } as unknown as T;
  }

  async close() { await this.client.close(); }

  async getMeta(k: string) { return (await this.meta.findOne({ _id: k }))?.v ?? null; }
  async setMeta(k: string, v: string) { await this.meta.updateOne({ _id: k }, { $set: { v } }, { upsert: true }); }
  async delMeta(k: string) { await this.meta.deleteOne({ _id: k }); }

  async tryLock(key: string, ttlSec: number) {
    const nowD = new Date();
    try {
      // занятый и не истёкший замок не подходит под фильтр, upsert упирается в _id и бросает E11000
      await this.locks.updateOne({ _id: key, until: { $lt: nowD } }, { $set: { until: new Date(nowD.getTime() + ttlSec * 1000) } }, { upsert: true });
      return true;
    } catch (ex) {
      if ((ex as { code?: number }).code === 11000) return false;
      throw ex;
    }
  }
  async unlock(key: string) { await this.locks.deleteOne({ _id: key }); }

  async upsertUser(id: number, name: string) {
    await this.users.updateOne({ _id: id }, { $set: { name }, $setOnInsert: { createdAt: now(), quiet: true, paused: false } }, { upsert: true });
  }
  async getUser(id: number) { return MongoStore.out<User>(await this.users.findOne({ _id: id })); }
  async setUserFlag(id: number, flag: "quiet" | "paused", value: boolean) { await this.users.updateOne({ _id: id }, { $set: { [flag]: value } }); }

  async addSub(userId: number, source: string, title: string, params: Params, intervalMin: number) {
    const id = await this.nextId("subs");
    await this.subs.insertOne({
      _id: id, userId, source, title: title.slice(0, 80), params, active: true, intervalMin,
      lastRun: 0, lastStatus: "", firstDone: false, createdAt: now(),
    });
    return id;
  }
  async updateSub(id: number, userId: number, f: Partial<Pick<Sub, "title" | "params" | "active" | "intervalMin">>) {
    const set: Record<string, unknown> = {};
    if (f.title !== undefined) set.title = String(f.title).slice(0, 80);
    if (f.active !== undefined) set.active = Boolean(f.active);
    if (f.intervalMin !== undefined) set.intervalMin = f.intervalMin;
    if (f.params !== undefined) { set.params = f.params; set.firstDone = false; }
    if (Object.keys(set).length) await this.subs.updateOne({ _id: id, userId }, { $set: set });
  }
  async deleteSub(id: number, userId: number) {
    const r = await this.subs.deleteOne({ _id: id, userId });
    if (r.deletedCount) await this.seen.deleteMany({ subId: id });
  }
  async getSub(id: number, userId?: number) {
    return MongoStore.out<Sub>(await this.subs.findOne(userId === undefined ? { _id: id } : { _id: id, userId }));
  }
  async listSubs(userId: number) {
    return (await this.subs.find({ userId }).sort({ _id: 1 }).toArray()).map((d) => MongoStore.out<Sub>(d)!);
  }
  async dueSubs(at: number) {
    const paused = (await this.users.find({ paused: true }, { projection: { _id: 1 } }).toArray()).map((u) => u._id);
    const docs = await this.subs
      .find({ active: true, userId: { $nin: paused }, $expr: { $lte: [{ $add: ["$lastRun", { $multiply: ["$intervalMin", 60] }] }, at] } })
      .sort({ lastRun: 1 })
      .toArray();
    return docs.map((d) => MongoStore.out<Sub>(d)!);
  }
  async markRun(id: number, status: string, firstDone?: boolean) {
    const set: Record<string, unknown> = { lastRun: now(), lastStatus: status.slice(0, 200) };
    if (firstDone !== undefined) set.firstDone = firstDone;
    await this.subs.updateOne({ _id: id }, { $set: set });
  }

  async filterUnseen(subId: number, ids: string[]) {
    if (!ids.length) return new Set<string>();
    const seen = new Set((await this.seen.find({ subId, itemId: { $in: ids } }).toArray()).map((d) => d.itemId));
    return new Set(ids.filter((i) => !seen.has(i)));
  }
  async markSeen(subId: number, ids: string[]) {
    if (!ids.length) return;
    const ts = now();
    await this.seen.bulkWrite(
      [...new Set(ids)].map((itemId) => ({ updateOne: { filter: { subId, itemId }, update: { $setOnInsert: { ts } }, upsert: true } })),
      { ordered: false },
    );
  }
  async prune(days = 60) {
    await this.seen.deleteMany({ ts: { $lt: now() - days * 86400 } });
    await this.market.deleteMany({ ts: { $lt: now() - 120 * 86400 } });
  }

  async addSent(subId: number, userId: number, source: string, item: Item) {
    const id = await this.nextId("sent");
    await this.sent.insertOne({
      _id: id, subId, userId, source, itemId: item.id, title: item.title.slice(0, 200), url: item.url,
      price: item.price, data: item, ts: now(), saved: false, feedback: 0,
    });
    return id;
  }
  async getSent(id: number, userId: number) { return MongoStore.out<SentItem>(await this.sent.findOne({ _id: id, userId })); }
  async setSent(id: number, userId: number, field: "saved" | "feedback", value: number | boolean) {
    await this.sent.updateOne({ _id: id, userId }, { $set: { [field]: field === "saved" ? Boolean(value) : Number(value) } });
  }
  async setSentItem(id: number, userId: number, item: Item) {
    await this.sent.updateOne({ _id: id, userId }, { $set: { data: item } });
  }
  async savedItems(userId: number, limit = 30) {
    return (await this.sent.find({ userId, saved: true }).sort({ ts: -1 }).limit(limit).toArray()).map((d) => MongoStore.out<SentItem>(d)!);
  }
  async recentSent(userId: number, limit = 30) {
    return (await this.sent.find({ userId }, { projection: { data: 0 } }).sort({ ts: -1 }).limit(limit).toArray()).map(
      (d) => MongoStore.out<SentItem>(d as Doc<SentItem>)!,
    );
  }
  async feedbackExamples(subId: number, value: -1 | 1, limit = 8) {
    return (await this.sent.find({ subId, feedback: value }, { projection: { title: 1 } }).sort({ ts: -1 }).limit(limit).toArray()).map((d) => d.title);
  }
  async stats(userId: number): Promise<Stats> {
    const day = now() - 86400;
    const [subs, active, sent, today, saved, by] = await Promise.all([
      this.subs.countDocuments({ userId }),
      this.subs.countDocuments({ userId, active: true }),
      this.sent.countDocuments({ userId }),
      this.sent.countDocuments({ userId, ts: { $gt: day } }),
      this.sent.countDocuments({ userId, saved: true }),
      this.sent.aggregate<{ _id: string; n: number }>([{ $match: { userId } }, { $group: { _id: "$source", n: { $sum: 1 } } }, { $sort: { n: -1 } }]).toArray(),
    ]);
    return { subs, active, sent, today, saved, bySource: Object.fromEntries(by.map((b) => [b._id, b.n])) };
  }

  async addMarket(key: string, itemId: string, price: number) {
    await this.market.updateOne({ key, itemId }, { $set: { price, ts: now() } }, { upsert: true });
  }
  async marketStats(key: string) {
    const prices = (await this.market.find({ key, ts: { $gte: now() - 90 * 86400 } }, { projection: { price: 1 } }).toArray()).map((d) => d.price);
    return prices.length ? { median: median(prices), n: prices.length } : null;
  }
}
