// Which item a sale email is about. A wrong match corrupts the sales numbers, so only an unmistakable one counts as certain.
export interface Findable {
  itemId: string;
  titles: string[];
  /** Other words that describe it: brand, size, color, category. */
  words: string[];
  price: number | null;
  /** Listing addresses and eBay numbers. */
  listings: string[];
}

export interface Match {
  itemId: string;
  score: number;
  reasons: string[];
}

export interface Found {
  /** The one item it must be, or null when Sam has to say. */
  certain: string | null;
  matches: Match[];
}

const wordsOf = (text: string): string[] => text.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f'’]/g, "").match(/[\p{L}\p{N}]+(?:\.\d+)?/gu) ?? [];
const plain = (text: string): string => wordsOf(text).join(" ");

/** An address without its query or trailing slash, so a tracking link still matches. */
function address(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const { hostname, pathname } = new URL(value);
  return `${hostname.replace(/^www\./, "")}${pathname.replace(/\/+$/, "")}`.toLowerCase();
}

function overlap(a: Set<string>, b: Set<string>): number {
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared ? shared / (a.size + b.size - shared) : 0;
}

export function findItem(query: string, items: Findable[], price?: number | null): Found {
  const text = query.trim();
  const link = address(text);
  const number = /^\d{9,}$/.test(text) ? text : (link?.match(/^(?:\w+\.)?ebay\.[a-z.]+\/itm\/(?:.*\/)?(\d{9,})$/)?.[1] ?? null);
  if (link || number) {
    const hits = items.filter((item) => item.listings.some((l) => l === number || (link !== null && address(l) === link)));
    return {
      certain: hits.length === 1 ? hits[0].itemId : null,
      matches: hits.map(({ itemId }) => ({ itemId, score: 1, reasons: ["same listing"] })),
    };
  }

  const wanted = plain(text);
  const wantedWords = new Set(wordsOf(text));
  if (!wantedWords.size) return { certain: null, matches: [] };
  const exact = new Set<string>();
  const matches: Match[] = [];
  for (const item of items) {
    const reasons: string[] = [];
    let score = Math.max(0, ...item.titles.map((title) => overlap(wantedWords, new Set(wordsOf(title)))));
    if (item.titles.some((title) => plain(title) === wanted)) {
      exact.add(item.itemId);
      reasons.push("same title");
    } else {
      const known = new Set([...item.titles, ...item.words].flatMap(wordsOf));
      const shared = [...wantedWords].filter((word) => known.has(word));
      // Short searches ("lululemon leggings") share few words with a long title but are all in it.
      score = Math.max(score, (shared.length / wantedWords.size) * 0.7);
      if (shared.length) reasons.push(`shares ${shared.length} of ${wantedWords.size} words`);
    }
    if (price && item.price && Math.abs(item.price - price) < 0.01) reasons.push("same price");
    if (score >= 0.3) matches.push({ itemId: item.itemId, score: Math.round(score * 100) / 100, reasons });
  }
  matches.sort((a, b) => b.score - a.score || b.reasons.length - a.reasons.length);
  // Two items can carry one title (two sizes of a shirt), and close wording can name a different size. Neither is certain.
  return { certain: exact.size === 1 ? [...exact][0] : null, matches: matches.slice(0, 8) };
}
