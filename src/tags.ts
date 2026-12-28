// Sam's own labels on items, for filtering and sorting. They stay on this computer: no marketplace sees them.
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 30;

const key = (tag: string): string => tag.toLowerCase();

/** Every tag in use, A to Z. */
export function allTags(items: Iterable<{ tags?: string[] }>): string[] {
  const found = new Map<string, string>();
  for (const { tags } of items) for (const tag of tags ?? []) if (!found.has(key(tag))) found.set(key(tag), tag);
  return [...found.values()].sort((a, b) => a.localeCompare(b));
}

/** Tidies a list of tags. One already in use keeps its spelling, so "Shoes" and "shoes" never become two; a comma separates tags. */
export function cleanTags(value: unknown, known: string[] = []): string[] {
  if (!Array.isArray(value) || !value.every((tag) => typeof tag === "string")) throw new Error("Tags must be a list of words.");
  const spelling = new Map(known.map((tag) => [key(tag), tag]));
  const out = new Map<string, string>();
  for (const tag of (value as string[]).flatMap((entry) => entry.split(",")).map((entry) => entry.replace(/\s+/g, " ").trim())) {
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) throw new Error(`A tag can be at most ${MAX_TAG_LENGTH} characters.`);
    if (!out.has(key(tag))) out.set(key(tag), spelling.get(key(tag)) ?? tag);
  }
  if (out.size > MAX_TAGS) throw new Error(`An item can have at most ${MAX_TAGS} tags.`);
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}
