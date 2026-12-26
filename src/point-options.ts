import { reject } from "./api/app";

export const EXTRA_HAZARDS = ["pluvial_flood", "storm_surge", "tsunami"] as const;
export const POINT_GROUPS = [
  ...EXTRA_HAZARDS,
  "flood_duration",
  "flood_collapse",
  "landslide",
  "liquefaction",
  "terrain",
] as const;
export const MAX_POINT_BATCH = 50;

export const pointInclude = (value: unknown): ReadonlySet<string> => {
  if (value === undefined) return new Set();
  if (typeof value !== "string")
    return reject("invalid_request", "include must be a comma-separated string");
  const names = value.split(",").map((name) => name.trim());
  for (const name of names) {
    if (!POINT_GROUPS.some((group) => group === name)) {
      return reject("invalid_request", `Unknown include group: ${name}`);
    }
  }
  return new Set(names);
};
