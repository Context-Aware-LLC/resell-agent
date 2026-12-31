import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { complete, parseJson, type Msg } from "./anthropic.js";
import { withSources } from "../item-fields.js";
import { ITEM_TYPES } from "../item-type.js";
import type { FieldName, ItemAttributes } from "../types.js";

function mediaType(path: string): string {
  const e = extname(path).toLowerCase();
  if (e === ".png") return "image/png";
  if (e === ".webp") return "image/webp";
  if (e === ".gif") return "image/gif";
  return "image/jpeg";
}

function imageBlock(path: string) {
  const data = readFileSync(path).toString("base64");
  return { type: "image" as const, source: { type: "base64" as const, media_type: mediaType(path), data } };
}

const REPORTED: FieldName[] = ["category", "brand", "size", "color", "material", "condition", "flaws", "measurements", "weight", "retail"];

const SYSTEM = `You are a resale cataloging assistant. Given photos of a used item and optional
seller notes, identify its attributes for listing on eBay, Poshmark, and Depop.
Grade condition honestly from visible wear.
For "flaws", list only damage a buyer would care about and that you can clearly see: a
hole, tear, obvious stain, broken or missing part, heavy pilling or heavy fading. Never list
wrinkles, creases, lint, hair, dust, loose threads, shadows, glare, uneven lighting or
ordinary light wear, and do not lower the condition for them. If a mark could be lint, a
shadow or the light, leave it out. An empty list is a normal answer.
Be conservative with SIZE: if the garment's label isn't visible, use null, never a guess.

For "brand", identify the house from the photo. First read any visible label, tag, or
engraved/embossed logo. If no mark is visible, INFER the most likely house from its
design signatures: hardware (a Coach turnlock, an Hermes H, an LV monogram), silhouette,
stitching, materials, and the item's overall style. Set "brandInferred" true when you
inferred it from design rather than a visible mark, false when you read it from a mark.
Use null only when you genuinely cannot tell. An inferred brand is a lead to verify,
never a certainty, and never an authentication.

For "productName", name the EXACT product when the piece is identifiable as a specific
model you recognise (e.g. "Embroidered Linen Midi Dress", "Jackie 1961 Small Hobo",
"Quick Sneaker"). This enables retail and comp lookups for the exact piece. Use null
unless you genuinely recognise the specific product; never invent a plausible name.

The seller's notes are facts: use every detail they give (size, measurements, flaws,
material, price paid new) in its field, ahead of your own reading or estimate.

For "dimensions", return measurements only when the seller's notes give them, as written.
Otherwise return null. Never estimate or guess a measurement, and put none in other fields.

For "shippingWeightLb", ESTIMATE the packed shipping weight in pounds: the item plus
its box or mailer and packing (shoes in their shoe box, a bag with stuffing). One
decimal, e.g. 2.5 for heels in a shoe box, 1 for a folded tee. Round up when unsure;
the seller checks it on a scale before listing.

For "resaleLow" and "resaleHigh", ALWAYS give a conservative USD secondhand asking
range for this piece in this condition, as photographed. Integers, high above low,
never 0. This is resale, not new retail. Wider if uncertain. originalRetail stays
the new-price estimate when you know one.

For "sources", say where each value came from: "notes" when the seller's notes say it,
"photo" when it is readable or plainly visible in a photo (a label, a tag, the color,
visible wear), "guess" when you estimated or inferred it. A size without a visible label
or a note is null, so it is never a "guess". Material is "photo" only from a fabric or
care label or the notes; if neither gives it, return null. Never judge it by look. Flaws are "notes" only when the notes give
every one of them. Write each value plainly: no "(per seller)", and "color" is the color's
name alone.

Reply with ONLY a JSON object, no prose, matching this shape:
{
  "brand": string|null,
  "brandInferred": boolean,
  "productName": string|null,
  "category": string,
  "itemType": ${ITEM_TYPES.map((t) => `"${t}"`).join("|")},
  "titleKeywords": string[],
  "size": string|null,
  "color": string|null,
  "material": string|null,
  "condition": "NWT"|"like-new"|"good"|"fair",
  "flaws": string[],
  "dimensions": string|null,
  "shippingWeightLb": number,
  "originalRetail": number|null,
  "resaleLow": number,
  "resaleHigh": number,
  "sources": { ${REPORTED.map((name) => `"${name}": "notes"|"photo"|"guess"`).join(", ")} }
}`;

export async function extractAttributes(
  photoPaths: string[],
  notes = "",
  imageSearchHint?: string,
  ask: typeof complete = complete
): Promise<ItemAttributes> {
  const hint = imageSearchHint
    ? `\n\nAutomated brand leads (${imageSearchHint}). ` +
      `Treat these as leads to confirm or reject against the photo, not proof; keep brandInferred true if you rely on one.`
    : "";
  const content: Msg["content"] = [
    ...photoPaths.map(imageBlock),
    {
      type: "text",
      text: `Seller notes: ${notes || "(none)"}${hint}\n\nCatalog this item as JSON.`,
    },
  ];
  const raw = await ask(SYSTEM, [{ role: "user", content }], 2500);
  const { sources, ...attrs } = parseJson<ItemAttributes & { sources?: unknown }>(raw);
  const read = withSources(attrs, sources, notes);
  // A guess reads as fact in a listing, so measurements and material must come from Sam or a label.
  if (read.sources?.measurements !== "you") read.dimensions = null;
  if (read.sources?.material === "guessed") read.material = null;
  if (!read.dimensions) delete read.sources?.measurements;
  if (!read.material) delete read.sources?.material;
  return read;
}
