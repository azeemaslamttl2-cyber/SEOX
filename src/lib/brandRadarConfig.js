/**
 * Pure Brand Radar setup helpers (no React, no browser globals) so the "do not call the paid provider
 * without a real target" rule can be unit-tested.
 */

// Kept exported for compatibility only. It is a demo brand and must never be used as an implicit target.
export const DEFAULT_BRAND_RADAR_CONFIG = {
  brand: "PlayStation",
  domain: "playstation.com",
  competitors: ["Xbox", "Nintendo"],
  location_code: 2840,
  language_code: "en",
};

const DEFAULT_LOCATION_CODE = DEFAULT_BRAND_RADAR_CONFIG.location_code;
const DEFAULT_LANGUAGE_CODE = DEFAULT_BRAND_RADAR_CONFIG.language_code;

export function normalizeBrandInput(input) {
  const value = String(input || "").trim();
  if (!value) return { name: "", domain: "" };
  const withoutProtocol = value.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  const host = withoutProtocol.split(/[/?#]/)[0];
  const looksLikeDomain = /\.[a-z]{2,}$/i.test(host);
  if (!looksLikeDomain) return { name: value, domain: "" };
  const firstLabel = host.split(".")[0] || value;
  const name = firstLabel
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return { name, domain: host.toLowerCase() };
}

/**
 * Normalises a setup. Only location and language have defaults; brand, domain and competitors are never
 * filled in from the demo brand, so an empty setup stays empty.
 */
export function normalizeConfig(config) {
  const parsedBrand = normalizeBrandInput(config?.brand || config?.domain || "");
  const competitors = Array.isArray(config?.competitors) ? config.competitors : String(config?.competitors || "").split(",");

  return {
    brand: String(config?.brand || parsedBrand.name || "").trim(),
    domain: String(config?.domain || parsedBrand.domain || "").trim(),
    competitors: competitors.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 9),
    location_code: Number(config?.location_code || config?.location || DEFAULT_LOCATION_CODE),
    language_code: String(config?.language_code || config?.language || DEFAULT_LANGUAGE_CODE).trim() || "en",
  };
}

/** True when the setup names a brand or a domain, i.e. there is something to look up. */
export function hasBrandRadarTarget(config) {
  const normalized = normalizeConfig(config);
  return Boolean(normalized.brand || normalized.domain);
}

/**
 * The setup the user explicitly saved in this browser tab, or null. Never the demo brand.
 * `storage` is a sessionStorage-like object (omitted or unreadable gives null).
 */
export function readExplicitBrandRadarConfig(storage, key) {
  try {
    const stored = JSON.parse(storage?.getItem?.(key) || "null");
    if (!stored) return null;
    const normalized = normalizeConfig(stored);
    return hasBrandRadarTarget(normalized) ? normalized : null;
  } catch {
    return null;
  }
}
