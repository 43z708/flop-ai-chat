// weather (Open-Meteo; free without a key for non-commercial use; the data is CC BY 4.0 and requires attribution).
import { tool } from 'ai';
import { z } from './schema';
import { ToolRefusal } from './errors';
import { getJSON } from './http';
import type { ToolContext } from './types';

/** WMO weather code to short English (the model translates it into the user's language) */
const WMO: Record<number, string> = {
  0: 'clear sky',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'rime fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'dense drizzle',
  56: 'freezing drizzle',
  57: 'freezing drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  66: 'freezing rain',
  67: 'freezing rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  77: 'snow grains',
  80: 'light showers',
  81: 'showers',
  82: 'violent showers',
  85: 'snow showers',
  86: 'heavy snow showers',
  95: 'thunderstorm',
  96: 'thunderstorm with hail',
  99: 'thunderstorm with heavy hail',
};
const wmo = (c: unknown) => (typeof c === 'number' ? (WMO[c] ?? `code ${c}`) : undefined);

export async function weather(
  place: string,
  days: number,
  locale: 'en' | 'ja',
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const g = await getJSON<{
    results?: Array<{ name?: string; country?: string; admin1?: string; latitude?: number; longitude?: number }>;
  }>(
    `https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: place, count: '1', language: locale })}`,
    fetchImpl,
    signal,
  );
  const p = g.results?.[0];
  if (!p || typeof p.latitude !== 'number' || typeof p.longitude !== 'number') {
    // Place-name search does not find Japanese spellings (confirmed 2026-11-13). Ask the user to re-enter it in English
    throw new ToolRefusal(
      `Place "${place}" not found. Try the place name in English, for example "Tokyo" or "Osaka".`,
      'not_found',
    );
  }
  const q = new URLSearchParams({
    latitude: String(p.latitude),
    longitude: String(p.longitude),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code',
    timezone: 'auto',
    forecast_days: String(Math.min(Math.max(days, 1), 7)),
  });
  const f = await getJSON<{
    timezone?: string;
    current?: {
      time?: string;
      temperature_2m?: number;
      apparent_temperature?: number;
      weather_code?: number;
      wind_speed_10m?: number;
      relative_humidity_2m?: number;
    };
    daily?: {
      time?: string[];
      temperature_2m_max?: number[];
      temperature_2m_min?: number[];
      precipitation_probability_max?: number[];
      weather_code?: number[];
    };
  }>(`https://api.open-meteo.com/v1/forecast?${q}`, fetchImpl, signal);
  const d = f.daily ?? {};
  return {
    place: [p.name, p.admin1, p.country].filter(Boolean).join(', '),
    timezone: f.timezone,
    current: f.current && {
      time: f.current.time,
      temperatureC: f.current.temperature_2m,
      feelsLikeC: f.current.apparent_temperature,
      condition: wmo(f.current.weather_code),
      windKmh: f.current.wind_speed_10m,
      humidityPercent: f.current.relative_humidity_2m,
    },
    daily: (d.time ?? []).map((date, i) => ({
      date,
      maxC: d.temperature_2m_max?.[i],
      minC: d.temperature_2m_min?.[i],
      precipitationChancePercent: d.precipitation_probability_max?.[i],
      condition: wmo(d.weather_code?.[i]),
    })),
    source: 'Weather data by Open-Meteo.com (CC BY 4.0)',
  };
}

export const weatherTool = (ctx: ToolContext) =>
  tool({
    description:
      'Get the current weather and a forecast (up to 7 days) for a place. Give the place name in English (for example "Tokyo", "New York").',
    inputSchema: z.object({ place: z.string().min(1).max(100), days: z.number().int().min(1).max(7).optional() }),
    execute: async ({ place, days }, { toolCallId }) =>
      ctx.traced(toolCallId, 'weather', place, async () => {
        const w = await weather(place, days ?? 3, ctx.locale, ctx.fetchImpl, ctx.signal);
        return { value: w, hits: [{ title: `${w.place} (Open-Meteo)`, url: 'https://open-meteo.com/' }] };
      }),
  });
