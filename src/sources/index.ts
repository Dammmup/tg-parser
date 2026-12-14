import { ArbuzSource } from "./arbuz.js";
import type { Source } from "./base.js";
import { GoszakupSource } from "./goszakup.js";
import { HHSource } from "./hh.js";
import { KolesaSource } from "./kolesa.js";
import { KrishaSource } from "./krisha.js";
import { OlxSource } from "./olx.js";

export const SOURCES: Record<string, Source> = Object.fromEntries(
  [new OlxSource(), new KrishaSource(), new KolesaSource(), new HHSource(), new GoszakupSource(), new ArbuzSource()].map((s) => [s.key, s]),
);

/** Параметры подписки по умолчанию из описания полей. */
export const defaults = (key: string) => SOURCES[key].defaults();

export * from "./base.js";
