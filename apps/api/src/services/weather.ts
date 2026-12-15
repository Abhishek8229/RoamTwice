import type { Redis } from 'ioredis';
import type { Env } from '../env';

/**
 * Daily weather for a trip (F10). Three modes:
 *  - live: Open-Meteo forecast API (no key; free for non-commercial use — check terms before
 *    commercial use). Only dates within the provider's 16-day horizon get a forecast.
 *  - fixture: deterministic synthetic values for local development and tests, labelled simulated.
 *  - disabled: no weather at all.
 * Forecasts are never presented as certain; each day says where it came from and when.
 */
export interface DayWeather {
  readonly date: string;
  readonly summary: string;
  readonly rainProbability: number | null;
  readonly tMaxC: number | null;
  readonly tMinC: number | null;
  readonly label: 'provider_reported' | 'simulated' | 'unknown';
  readonly source: string;
  readonly retrievedAt: string;
}

const CODES: [number, string][] = [
  [0, 'Clear'],
  [3, 'Partly cloudy'],
  [48, 'Fog'],
  [57, 'Drizzle'],
  [67, 'Rain'],
  [77, 'Snow'],
  [82, 'Rain showers'],
  [86, 'Snow showers'],
  [99, 'Thunderstorm'],
];
interface Daily {
  time: string[];
  weather_code: number[];
  precipitation_probability_max: (number | null)[];
  temperature_2m_max: number[];
  temperature_2m_min: number[];
}

const describe = (code: number) => CODES.find(([max]) => code <= max)?.[1] ?? 'Unsettled';

export async function tripWeather(
  env: Env,
  redis: Redis,
  at: readonly [number, number],
  dates: readonly string[],
  now = new Date(),
): Promise<{ mode: Env['WEATHER_MODE']; days: DayWeather[] }> {
  let retrievedAt = now.toISOString();
  if (env.WEATHER_MODE === 'disabled') return { mode: 'disabled', days: [] };
  if (env.WEATHER_MODE === 'fixture')
    return {
      mode: 'fixture',
      days: dates.map((date, i) => {
        const seed = [...date].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
        const rain = (seed % 9) * 10;
        return {
          date,
          summary: rain >= 60 ? 'Rain showers' : rain >= 30 ? 'Partly cloudy' : 'Clear',
          rainProbability: rain,
          tMaxC: 18 + ((seed >> 3) % 12),
          tMinC: 6 + ((seed >> 5) % 8) + (i % 2),
          label: 'simulated',
          source: 'RoamTwice sample weather (WEATHER_MODE=fixture)',
          retrievedAt,
        };
      }),
    };

  const horizon = new Date(now.getTime() + 15 * 864e5).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const wanted = dates.filter((d) => d >= today && d <= horizon);
  const unknown = (date: string, why: string): DayWeather => ({
    date,
    summary: why,
    rainProbability: null,
    tMaxC: null,
    tMinC: null,
    label: 'unknown',
    source: 'Open-Meteo',
    retrievedAt,
  });
  if (!wanted.length)
    return {
      mode: 'live',
      days: dates.map((d) =>
        unknown(d, d < today ? 'In the past' : 'Too far ahead for a forecast'),
      ),
    };
  const [lng, lat] = at;
  const key = `weather:v2:${lat.toFixed(2)}:${lng.toFixed(2)}:${wanted[0]}:${wanted.at(-1)}`;
  let daily: Daily | null = null;
  const cached = await redis.get(key).catch(() => null);
  if (cached) {
    // Report when the provider was actually asked, not when the cache was read.
    const hit = JSON.parse(cached) as { daily?: Daily; retrievedAt: string };
    daily = hit.daily ?? null;
    retrievedAt = hit.retrievedAt;
  } else {
    const url = new URL(env.OPEN_METEO_URL);
    url.search = new URLSearchParams({
      latitude: lat.toFixed(4),
      longitude: lng.toFixed(4),
      daily: 'weather_code,precipitation_probability_max,temperature_2m_max,temperature_2m_min',
      timezone: 'auto',
      start_date: wanted[0]!,
      end_date: wanted.at(-1)!,
    }).toString();
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (r.ok) {
        daily = ((await r.json()) as { daily: Daily }).daily;
        await redis
          .set(key, JSON.stringify({ daily, retrievedAt }), 'EX', 3 * 3600)
          .catch(() => undefined);
      }
    } catch {
      daily = null;
    }
  }
  return {
    mode: 'live',
    days: dates.map((date) => {
      const i = daily?.time.indexOf(date) ?? -1;
      if (!daily || i < 0)
        return unknown(
          date,
          date < today
            ? 'In the past'
            : date > horizon
              ? 'Too far ahead for a forecast'
              : 'Forecast unavailable right now',
        );
      return {
        date,
        summary: describe(daily.weather_code[i]!),
        rainProbability: daily.precipitation_probability_max[i] ?? null,
        tMaxC: daily.temperature_2m_max[i] ?? null,
        tMinC: daily.temperature_2m_min[i] ?? null,
        label: 'provider_reported',
        source: 'Open-Meteo forecast',
        retrievedAt,
      };
    }),
  };
}
