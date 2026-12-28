// What each crosslister calls things. Adding a site is an entry here and its address in manifest.json.
// labels: names its form may give a field, best first. words: the site's own options for one of our values.
export const SITES = [
  {
    name: "Vendoo",
    host: /(^|\.)vendoo\.co$/,
    labels: {
      title: ["title", "listing title", "item title"],
      description: ["description", "item description"],
      price: ["price", "listing price"],
      brand: ["brand"],
      category: ["category"],
      condition: ["condition", "item condition"],
      size: ["size"],
      color: ["primary color", "color", "colour"],
      material: ["material", "fabric"],
      flaws: ["flaws", "condition notes", "condition description"],
      measurements: ["measurements"],
      weight: ["package weight", "shipping weight", "weight"],
      labels: ["labels", "label", "add labels", "add label", "select labels"],
      tags: ["tags", "tag", "add tags", "add tag", "select tags"],
      retail: ["original price", "original retail price", "retail price", "msrp"],
    },
    words: {
      condition: {
        NWT: ["New With Tags/Box", "New With Tags"],
        "like-new": ["Pre-Owned - Excellent", "Like New"],
        good: ["Pre-Owned - Good", "Good"],
        fair: ["Pre-Owned - Fair", "Fair"],
      },
    },
  },
];
