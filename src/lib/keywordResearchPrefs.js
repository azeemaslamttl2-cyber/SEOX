// Which country Keyword Research starts with. Pure apart from the injectable storage.
import { DATAFORSEO_LOCATIONS } from "./keywordTools.js";

export const DEFAULT_COUNTRY_CODE = String(DATAFORSEO_LOCATIONS.find((item) => item.country === "Pakistan").code);

const key = (projectId) => `seox:kw-research:country:${projectId || ""}`;
const browserStorage = () => (typeof window === "undefined" ? null : window.localStorage);
const supported = (code) => DATAFORSEO_LOCATIONS.some((item) => String(item.code) === String(code));

/** The country the user picked themselves for this project, or "". */
export function readCountryChoice(projectId, storage = browserStorage()) {
  try {
    const value = storage?.getItem(key(projectId)) || "";
    return supported(value) ? value : "";
  } catch {
    return "";
  }
}

export function writeCountryChoice(projectId, code, storage = browserStorage()) {
  try {
    storage?.setItem(key(projectId), String(code));
  } catch {
    // Private mode or a full quota: the choice simply lasts for this visit.
  }
}

/** Own choice, else the country of the project's last saved search, else Pakistan. */
export function pickCountry({ choice, saved }) {
  if (supported(choice)) return String(choice);
  return supported(saved) ? String(saved) : DEFAULT_COUNTRY_CODE;
}
