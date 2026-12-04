import { complete, parseJson } from "./anthropic.js";
import { conformAspects, type AspectSpec } from "../ebay/taxonomy.js";
import type { ItemAttributes } from "../types.js";

const SYSTEM = `You map a used item's known attributes onto eBay's item-specific aspects.
Only fill an aspect if the attributes clearly support a value. Leave anything you'd
have to guess OUT of the object — never invent brand, size, material, etc.
Required aspects block the listing when missing: fill each one with the closest value
the attributes support (e.g. a boucle or tweed upper is "Textile"), and leave it out only
when the attributes give no basis at all.
When an aspect lists values, use one of them exactly as written (e.g. "37.5", not "EU 37.5").
Reply with ONLY a JSON object of { "<aspect name>": "<value>" }.`;

// attributes + eBay's expected aspects -> { aspectName: [value] } for the Inventory API.
export async function fillAspects(
  attrs: ItemAttributes,
  aspects: AspectSpec[]
): Promise<Record<string, string[]>> {
  if (aspects.length === 0) return {};

  const list = aspects
    .map(
      (a) =>
        `- ${a.name}${a.required ? " (required)" : ""}` +
        (a.values.length ? ` — ${a.selectionOnly ? "allowed" : "eBay's values"}: ${a.values.slice(0, 25).join(", ")}` : "")
    )
    .join("\n");

  const raw = await complete(
    SYSTEM,
    [
      {
        role: "user",
        content:
          `Attributes: ${JSON.stringify(attrs)}\n\n` +
          `eBay aspects to fill where supported:\n${list}\n\n` +
          `Return the JSON map.`,
      },
    ],
    2000
  );

  return keepFilled(parseJson<Record<string, string>>(raw), attrs, aspects);
}

// "Size" and "US Shoe Size" are sizes; "Size Type" is not.
const SIZE_ASPECT = /\bsize\b(?!\s*type)/i;

/**
 * Keep only known aspect names with a real value, wrapped in arrays (eBay's shape).
 * With no size in the attributes, a size value is a guess (a required Size gets one anyway),
 * so it is dropped: publish then asks for it instead of sending a size the item may not be.
 */
export function keepFilled(flat: Record<string, unknown>, attrs: ItemAttributes, aspects: AspectSpec[]): Record<string, string[]> {
  const known = new Map(aspects.map((a) => [a.name.toLowerCase(), a.name]));
  const sizeKnown = Boolean(attrs.size?.trim());
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(flat)) {
    const name = known.get(k.toLowerCase());
    if (!name || typeof v !== "string" || !v.trim()) continue;
    if (!sizeKnown && SIZE_ASPECT.test(name)) continue;
    out[name] = [v.trim()];
  }
  return conformAspects(out, aspects);
}
