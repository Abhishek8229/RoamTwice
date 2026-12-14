import * as maplibregl from 'maplibre-gl';

let configured = false;
/** Point MapLibre at the worker copied into /public (bundlers rename the chunk it expects). */
export function ensureMaplibre(): typeof maplibregl {
  if (!configured && typeof window !== 'undefined') {
    maplibregl.setWorkerUrl(`${window.location.origin}/maplibre/maplibre-gl-worker.mjs`);
    configured = true;
  }
  return maplibregl;
}
