// Sam's own tags on items, for filtering and sorting. He also fills them into Vendoo's private Labels and public Tags.
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 30;

/** Who it is for. These alone don't say what the thing is. */
export const TOP_TAGS = ["Men", "Women", "Kids", "Unisex", "Item"];

/**
 * Always offered, broadest first: who or what it is, then the kind. Sam's scheme is a category path said in flat tags
 * (Men, Footwear, Boots); anything narrower than these he makes as he goes.
 */
export const PRESET_TAGS = [
  ...TOP_TAGS,
  "Top", "Bottom", "Dress", "Outerwear", "Footwear", "Bag", "Accessory",
  "Electronic", "Home", "Health & Beauty", "Office", "Tool", "Toy", "Outdoor", "Music", "Photography", "Collectible",
];

const key = (tag: string): string => tag.toLowerCase();
const presetRank = new Map(PRESET_TAGS.map((tag, i) => [key(tag), i]));

/** Broad tags before narrow ones, then A to Z. */
export function compareTags(a: string, b: string): number {
  return (presetRank.get(key(a)) ?? PRESET_TAGS.length) - (presetRank.get(key(b)) ?? PRESET_TAGS.length) || a.localeCompare(b);
}

/** Every tag in use. */
export function allTags(items: Iterable<{ tags?: string[] }>): string[] {
  const found = new Map<string, string>();
  for (const { tags } of items) for (const tag of tags ?? []) if (!found.has(key(tag))) found.set(key(tag), tag);
  return [...found.values()].sort(compareTags);
}

/** Tidies a list of tags. One already in use keeps its spelling, so "Shoes" and "shoes" never become two; a comma separates tags. */
export function cleanTags(value: unknown, known: string[] = []): string[] {
  if (!Array.isArray(value) || !value.every((tag) => typeof tag === "string")) throw new Error("Tags must be a list of words.");
  const spelling = new Map([...PRESET_TAGS, ...known].map((tag) => [key(tag), tag]));
  const out = new Map<string, string>();
  for (const tag of (value as string[]).flatMap((entry) => entry.split(",")).map((entry) => entry.replace(/\s+/g, " ").trim())) {
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) throw new Error(`A tag can be at most ${MAX_TAG_LENGTH} characters.`);
    if (!out.has(key(tag))) out.set(key(tag), spelling.get(key(tag)) ?? tag);
  }
  if (out.size > MAX_TAGS) throw new Error(`An item can have at most ${MAX_TAGS} tags.`);
  return [...out.values()].sort(compareTags);
}
