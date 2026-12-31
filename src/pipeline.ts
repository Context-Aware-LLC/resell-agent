import { extractAttributes } from "./brain/extract.js";
import { resolvePrice, compareByPlatform } from "./brain/price.js";
import { generateGeneral, generateListing } from "./brain/listing.js";
import { GUI_PLATFORMS } from "./gui-validation.js";
import { mapDepopFields } from "./brain/market-fields.js";
import { fillAspects } from "./brain/aspects.js";
import { getActiveComps, getSoldComps } from "./ebay/browse.js";
import { getPoshmarkComps } from "./poshmark.js";
import { getThredupComps } from "./thredup.js";
import { getRealRealComps } from "./therealreal.js";
import { getMercariComps } from "./mercari.js";
import { suggestCategory, getRequiredAspects } from "./ebay/taxonomy.js";
import { getImageGuess } from "./imagesearch.js";
import { getGoogleVisionGuess } from "./google-vision.js";
import { getBingVisualGuess } from "./bing-visual.js";
import { matchBrand } from "./brandvision.js";
import { withLookups } from "./item-fields.js";
import { getRetail } from "./retail.js";
import { findNewPrice, holdUnderNew } from "./new-price.js";
import { validPackageWeightLb } from "./publish.js";
import type { Comp, ItemAttributes, DraftBundle, Platform } from "./types.js";

type CompSource = (attributes: ItemAttributes) => Promise<Comp[]>;

export interface PipelineCompSources {
  getActiveComps: CompSource;
  getSoldComps: CompSource;
  getPoshmarkComps: CompSource;
  getThredupComps: CompSource;
  getRealRealComps: CompSource;
  getMercariComps: CompSource;
}

const defaultCompSources: PipelineCompSources = {
  getActiveComps,
  getSoldComps,
  getPoshmarkComps,
  getThredupComps,
  getRealRealComps,
  getMercariComps,
};

/** eBay is the only source that needs eBay credentials and is opt-in per draft. */
export function usesEbay(platforms: readonly Platform[]): boolean {
  return platforms.includes("ebay");
}

/**
 * Gather only the selected draft's relevant sources. In particular, the two
 * eBay requests are never invoked for copy/paste-only Poshmark/Depop drafts.
 */
export async function gatherComps(
  attributes: ItemAttributes,
  platforms: readonly Platform[],
  sources: PipelineCompSources = defaultCompSources
): Promise<Comp[]> {
  const includeEbay = usesEbay(platforms);
  const [active, sold, poshmark, thredup, realreal, mercari] = await Promise.all([
    includeEbay ? sources.getActiveComps(attributes) : Promise.resolve([]),
    includeEbay ? sources.getSoldComps(attributes) : Promise.resolve([]),
    sources.getPoshmarkComps(attributes),
    sources.getThredupComps(attributes),
    sources.getRealRealComps(attributes),
    sources.getMercariComps(attributes),
  ]);
  return [...sold, ...active, ...poshmark, ...thredup, ...realreal, ...mercari];
}

// photos + notes  ->  attributes  ->  comps  ->  price  ->  listings.
// Read-only end to end. Nothing gets posted here.
export async function buildDraft(
  photoPaths: string[],
  notes: string,
  platforms: Platform[] = [...GUI_PLATFORMS],
  imageUrl?: string,
  /** `general`: also write the marketplace-neutral text (the GUI's item page). One more model call. */
  options: { general?: boolean } = {}
): Promise<DraftBundle> {
  // Optional brand leads fed into the vision step (all gated, null when off):
  // local CLIP, official Google Vision web detection, unofficial URL scrape.
  const [urlGuess, googleGuess, bingGuess, clip] = await Promise.all([
    imageUrl ? getImageGuess(imageUrl) : Promise.resolve(null),
    getGoogleVisionGuess(photoPaths[0]),
    getBingVisualGuess(photoPaths[0]),
    matchBrand(photoPaths[0]),
  ]);
  const leads = [
    bingGuess ? `Bing reverse-image: "${bingGuess.label}"` : null,
    googleGuess ? `Google reverse-image: "${googleGuess.label}"` : null,
    urlGuess ? `reverse-image search: "${urlGuess}"` : null,
    clip ? `visual brand match: ${clip.brand} (${Math.round(clip.score * 100)}%)` : null,
  ].filter(Boolean);
  const read = await extractAttributes(photoPaths, notes, leads.join("; ") || undefined);

  const [comps, listed, found] = await Promise.all([
    gatherComps(read, platforms),
    getRetail(read),
    findNewPrice(read),
  ]);
  // The price it sells for new is the better "original retail" than any search snippet.
  const retail = found
    ? [{ retailer: new URL(found.url).hostname.replace(/^www\./, ""), price: found.price, currency: "USD", url: found.url }]
    : listed;
  const attributes = withLookups(read, retail);

  const price = holdUnderNew(resolvePrice(comps, attributes, retail), found);
  const comparison = compareByPlatform(comps);

  const [general, ...listings] = await Promise.all([
    options.general ? generateGeneral(attributes) : undefined,
    ...platforms.map((p) => generateListing(attributes, price, p)),
  ]);

  // Enrich the eBay listing with a resolved category + item specifics so `post`
  // needs no manual --category and buyers get eBay's search-weighted aspects.
  const ebay = listings.find((l) => l.platform === "ebay");
  if (ebay) {
    const weight = validPackageWeightLb(attributes.shippingWeightLb);
    if (weight !== undefined) ebay.packageWeightLb = weight;
    const cat = await suggestCategory(ebay.title);
    if (cat) {
      ebay.categoryId = cat.categoryId;
      ebay.itemSpecifics = await fillAspects(attributes, await getRequiredAspects(cat.categoryId));
    }
  }

  const depop = listings.find((l) => l.platform === "depop");
  if (depop) depop.marketFields = { depop: await mapDepopFields(attributes) };

  return { attributes, price, comps, comparison, retail, listings, ...(general ? { general } : {}) };
}
