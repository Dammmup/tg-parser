/** Помощники для разбора HTML через cheerio. */
import type { AnyNode } from "domhandler";
import type { Cheerio, CheerioAPI } from "cheerio";

/** Текст элемента: все текстовые узлы через пробел, лишние пробелы схлопнуты (как get_text(" ", strip=True)). */
export function txt($: CheerioAPI, el: Cheerio<AnyNode> | undefined): string {
  if (!el || !el.length) return "";
  const parts: string[] = [];
  const walk = (nodes: AnyNode[]) => {
    for (const n of nodes) {
      if (n.type === "text") {
        const t = (n as any).data?.trim();
        if (t) parts.push(t);
      } else if ("children" in n && n.type !== "script" && n.type !== "style") walk((n as any).children);
    }
  };
  walk([el.get(0)!]);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function absUrl(base: string, href: string | undefined): string {
  try { return new URL(href ?? "", base).toString(); } catch { return ""; }
}
