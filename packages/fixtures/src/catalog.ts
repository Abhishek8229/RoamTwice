import type { DestinationCatalog } from '@roamtwice/domain';
import data from './generated/catalog.json';

/**
 * Destination catalogs of real places from OpenStreetMap (© OpenStreetMap contributors, ODbL 1.0),
 * built offline by `node scripts/geodata/build.mjs --only=catalog`. Names, locations, categories
 * and opening hours come from OSM; visit lengths, travel times and prices are not in OSM and are
 * either estimated (labelled) or left unknown by the generator.
 */
export const CATALOG_ATTRIBUTION: string = data.attribution;
export const CATALOG_GENERATED_AT: string = data.generatedAt;
export const DESTINATION_CATALOGS: readonly DestinationCatalog[] =
  data.destinations as unknown as DestinationCatalog[];

export function catalogFor(id: string): DestinationCatalog | undefined {
  return DESTINATION_CATALOGS.find((d) => d.id === id);
}

/** City-centre coordinates for supported origins (Natural Earth populated places). */
export const ORIGIN_CENTRES: Readonly<Record<string, readonly [number, number]>> = {
  Delhi: [77.209, 28.6139],
  Lucknow: [80.9462, 26.8467],
  Jaipur: [75.7873, 26.9124],
};
