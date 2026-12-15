import type { LngLat } from '@roamtwice/domain';
import { GROUP_CANDIDATES, GROUP_PROMPT, JAIPUR_PLAN, SAMPLE_TRIPS } from '@roamtwice/fixtures';
import type { GlobeRoute } from '@/components/map/Globe';

/*
 * Landing data, built on the server (app/page.tsx) and passed to the client component as props,
 * so the sample fixtures (plans, OSM route geometry) stay out of the landing page's client bundle.
 */

const ROUTES: GlobeRoute[] = [
  ...JAIPUR_PLAN.routes
    .filter((r) => r.id === 'r-delhi-jaipur-rail' || r.id === 'r-agra-jaipur-road')
    .map((r) => ({
      id: r.id,
      coordinates: r.coordinates,
      color: r.mode === 'train' ? '#ffc145' : '#5aa9ff',
      schematic: r.geometrySource !== 'osm',
    })),
  {
    id: 'dl-rk',
    coordinates: [
      [77.2197, 28.643],
      [78.2676, 30.0869],
    ],
    color: '#4ad6a7',
    schematic: true,
  },
  {
    id: 'lk-rk',
    coordinates: [
      [80.9462, 26.8467],
      [78.2676, 30.0869],
    ],
    color: '#4ad6a7',
    schematic: true,
  },
  {
    id: 'jp-rk',
    coordinates: [
      [75.7878, 26.9196],
      [78.2676, 30.0869],
    ],
    color: '#c38bff',
    schematic: true,
  },
  {
    id: 'dl-ms',
    coordinates: [
      [77.2197, 28.643],
      [78.0644, 30.4598],
    ],
    color: '#ff6b4a',
    schematic: true,
  },
  {
    id: 'dl-ks',
    coordinates: [
      [77.2197, 28.643],
      [77.315, 32.01],
    ],
    color: '#ff8fc7',
    schematic: true,
  },
];

export interface Dest {
  id: string;
  name: string;
  lngLat: LngLat;
  zoom: number;
  blurb: string;
  href: string;
  cta: string;
  sample?: boolean;
}

const DESTS: Dest[] = [
  {
    id: 'jaipur',
    name: 'Jaipur',
    lngLat: [75.81, 26.925],
    zoom: 12.6,
    blurb: 'Five friends, three origins, an 18:30 train home.',
    href: '/play/jaipur',
    cta: 'Play the weekend',
    sample: true,
  },
  {
    id: 'rishikesh-sample',
    name: 'Rishikesh',
    lngLat: [78.33, 30.12],
    zoom: 11,
    blurb: 'River weekend where rain can close rafting.',
    href: '/play/rishikesh',
    cta: 'Play the river weekend',
    sample: true,
  },
  ...GROUP_CANDIDATES.filter((c) => c.id !== 'rishikesh').map((c) => ({
    id: c.id,
    name: c.name,
    lngLat: c.lngLat,
    zoom: 9.5,
    blurb: `${c.region} · compare for a group from Delhi, Lucknow and Jaipur`,
    href: '/discover',
    cta: 'Compare for my group',
  })),
];

export interface LandingData {
  routes: GlobeRoute[];
  dests: Dest[];
  sampleCount: number;
  groupPrompt: string;
}

export function landingData(): LandingData {
  return {
    routes: ROUTES,
    dests: DESTS,
    sampleCount: Object.keys(SAMPLE_TRIPS).length,
    groupPrompt: GROUP_PROMPT,
  };
}
