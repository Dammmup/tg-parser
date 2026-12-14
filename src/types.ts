/** Общие типы: находка, подписка, пользователь, отправленная карточка. */

export interface Item {
  id: string; // уникален внутри источника
  title: string;
  url: string;
  price: number | null; // в тенге; 0 = бесплатно
  priceText: string;
  location: string;
  description: string;
  image: string;
  published: string;
  extra: Record<string, unknown>;
  score?: number; // 0..100, оценка ИИ
  reason?: string; // почему подходит
  badge?: string; // «🔥 на 23% ниже рынка»
}

export type Params = Record<string, unknown>;

export interface Sub {
  id: number;
  userId: number;
  source: string;
  title: string;
  params: Params;
  active: boolean;
  intervalMin: number;
  lastRun: number; // unix, секунды
  lastStatus: string;
  firstDone: boolean;
  createdAt: number;
}

export interface User {
  id: number;
  name: string;
  createdAt: number;
  quiet: boolean; // ночью без звука
  paused: boolean; // все уведомления на паузе
}

export interface SentItem {
  id: number;
  subId: number;
  userId: number;
  source: string;
  itemId: string;
  title: string;
  url: string;
  price: number | null;
  data: Item;
  ts: number;
  saved: boolean;
  feedback: -1 | 0 | 1;
}

/** Пачка находок одного прохода: листается по страницам в одном сообщении. */
export interface Batch {
  userId: number;
  subId: number;
  title: string; // название подписки
  source: string;
  ids: number[]; // id отправленных карточек (SentItem)
  total: number; // сколько нашлось всего (ids может быть меньше, если нашлось слишком много)
  first: boolean; // первый проход подписки
}

export interface Stats {
  subs: number;
  active: number;
  sent: number;
  today: number;
  saved: number;
  bySource: Record<string, number>;
}

export const now = () => Math.floor(Date.now() / 1000);

export function makeItem(p: Partial<Item> & { id: string; title: string; url: string }): Item {
  return { price: null, priceText: "", location: "", description: "", image: "", published: "", extra: {}, ...p };
}
