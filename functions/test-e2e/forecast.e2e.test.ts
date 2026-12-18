/**
 * End-to-end suite for the deployed `forecast` function.
 *
 * Unlike the unit suite in `test/`, nothing here is mocked except the
 * OpenWeather HTTP call:
 *
 * - The function is the BUILT artifact (`lib/index.js`) loaded with Node's
 *   native `require`, exactly as Cloud Functions loads it — so CJS/ESM interop
 *   breakage in a dependency surfaces here even though Vitest would paper over
 *   it when transpiling `src/`.
 * - Firestore is the real firebase-admin SDK talking to the Firestore emulator
 *   (users read, day-cache write/read with real Timestamps).
 * - Test setup and assertions go through the emulator's REST API, not the SDK
 *   under test, so a broken SDK cannot agree with itself.
 *
 * This is the functional check for firebase-admin / @google-cloud/firestore /
 * firebase-functions / ical-generator / zod bumps and lockfile maintenance.
 *
 * Run from the repo root: `npm run test:e2e` (wraps `firebase emulators:exec`
 * with an offline-only `demo-` project).
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type { Request, Response } from 'firebase-functions/v2/https'

import { openWeatherData, userRecord } from '../test/fixtures/open-weather'

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST
const projectId = process.env.GCLOUD_PROJECT
const builtEntry = fileURLToPath(new URL('../lib/index.js', import.meta.url))

const realFetch = globalThis.fetch
const openWeatherCalls: URL[] = []

let forecast: (req: Request, res: Response) => Promise<void>

// ---- Firestore emulator REST helpers (independent of the SDK under test) ----

const docsUrl = () =>
  `http://${emulatorHost}/v1/projects/${projectId}/databases/(default)/documents`

// "Bearer owner" bypasses security rules in the emulator.
const ownerHeaders = {
  Authorization: 'Bearer owner',
  'Content-Type': 'application/json',
}

const clearFirestore = async () => {
  const res = await realFetch(
    `http://${emulatorHost}/emulator/v1/projects/${projectId}` +
      '/databases/(default)/documents',
    { method: 'DELETE' },
  )
  expect(res.ok).toBe(true)
}

const seedUser = async (uid: string, record = userRecord) => {
  const res = await realFetch(`${docsUrl()}/users/${uid}`, {
    method: 'PATCH',
    headers: ownerHeaders,
    body: JSON.stringify({
      fields: {
        units: { stringValue: record.units },
        location: {
          mapValue: {
            fields: {
              friendlyName: { stringValue: record.location.friendlyName },
              lat: { doubleValue: record.location.lat },
              lon: { doubleValue: record.location.lon },
            },
          },
        },
      },
    }),
  })
  expect(res.ok).toBe(true)
}

interface RestDoc {
  name: string
  fields: Record<string, Record<string, unknown>>
}

const listForecastDocs = async (): Promise<RestDoc[]> => {
  const res = await realFetch(`${docsUrl()}/forecasts`, {
    headers: ownerHeaders,
  })
  expect(res.ok).toBe(true)
  const body = (await res.json()) as { documents?: RestDoc[] }
  return body.documents ?? []
}

const setLastUpdated = async (doc: RestDoc, date: Date) => {
  const res = await realFetch(
    `http://${emulatorHost}/v1/${doc.name}?updateMask.fieldPaths=lastUpdated`,
    {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({
        fields: { lastUpdated: { timestampValue: date.toISOString() } },
      }),
    },
  )
  expect(res.ok).toBe(true)
}

// ---- Minimal Express-like request/response for the HTTPS handler ----

const invoke = async (query: Record<string, string>) => {
  const res = {
    statusCode: 200,
    headersSent: false,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    set(name: string, value: string) {
      this.headers[name.toLowerCase()] = value
      return this
    },
    status(code: number) {
      this.statusCode = code
      return this
    },
    send(body: unknown) {
      this.body = body
      this.headersSent = true
      return this
    },
  }
  await forecast(
    { query, headers: {}, method: 'GET' } as unknown as Request,
    res as unknown as Response,
  )
  return res
}

const eventCount = (ics: string) => (ics.match(/BEGIN:VEVENT/g) ?? []).length

// ---- Suite ----

beforeAll(() => {
  // Never let this suite reach a real Firebase project.
  if (!emulatorHost || !projectId?.startsWith('demo-')) {
    throw new Error(
      'e2e suite must run inside the Firestore emulator with a demo- project:' +
        ' run `npm run test:e2e` from the repo root',
    )
  }
  if (!existsSync(builtEntry)) {
    throw new Error('lib/index.js missing: run `npm run build` in functions/')
  }

  process.env.OPEN_WEATHER_KEY = 'e2e-test-key'

  // Only OpenWeather is stubbed; everything else (incl. our REST helpers)
  // goes to the network as normal.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (url.hostname === 'api.openweathermap.org') {
        openWeatherCalls.push(url)
        return new Response(JSON.stringify(openWeatherData), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return realFetch(input, init)
    }),
  )

  const require = createRequire(import.meta.url)
  ;({ forecast } = require(builtEntry) as typeof import('../src/index'))
})

afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(async () => {
  await clearFirestore()
  openWeatherCalls.length = 0
})

describe('forecast (built artifact against the Firestore emulator)', () => {
  it('exports an HTTPS function for the gcfv2 platform', () => {
    const endpoint = (
      forecast as unknown as { __endpoint: { platform: string } }
    ).__endpoint
    expect(endpoint.platform).toBe('gcfv2')
  })

  it('serves an ICS calendar for a stored user on a cold cache', async () => {
    await seedUser('alice')

    const res = await invoke({ calid: 'alice' })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('text/calendar; charset=utf-8')
    const ics = res.body as string
    expect(ics.startsWith('BEGIN:VCALENDAR')).toBe(true)
    expect(ics).toContain('METHOD:PUBLISH')
    expect(ics).toContain('Weather Forecast for Boone NC')
    expect(eventCount(ics)).toBe(openWeatherData.daily.length)
    expect(ics).toContain('SUMMARY:☀️ 46°/30° F')

    expect(openWeatherCalls).toHaveLength(1)
    const [call] = openWeatherCalls
    expect(call.pathname).toBe('/data/3.0/onecall')
    expect(call.searchParams.get('lat')).toBe('36.2168')
    expect(call.searchParams.get('lon')).toBe('-81.6746')
    expect(call.searchParams.get('units')).toBe('imperial')
    expect(call.searchParams.get('appid')).toBe('e2e-test-key')
  })

  it('writes the day-cache with a real Firestore timestamp', async () => {
    await seedUser('alice')

    const before = Date.now()
    await invoke({ calid: 'alice' })

    const docs = await listForecastDocs()
    expect(docs).toHaveLength(1)
    const [doc] = docs
    expect(doc.name.split('/').pop()).toMatch(/^imp[A-Za-z0-9_-]{25}$/)
    expect(doc.fields.units).toEqual({ stringValue: 'imperial' })
    expect(doc.fields.openWeatherData).toHaveProperty('mapValue')
    const stamp = doc.fields.lastUpdated.timestampValue as string
    expect(typeof stamp).toBe('string')
    expect(Date.parse(stamp)).toBeGreaterThanOrEqual(before - 1000)
  })

  it('serves a same-day repeat request from the cache', async () => {
    await seedUser('alice')

    const first = await invoke({ calid: 'alice' })
    const second = await invoke({ calid: 'alice' })

    expect(openWeatherCalls).toHaveLength(1)
    expect(second.statusCode).toBe(200)
    expect(eventCount(second.body as string)).toBe(
      eventCount(first.body as string),
    )
    expect(second.body as string).toContain('SUMMARY:🌧️ 11°/-3° F')
  })

  it('refetches and refreshes the cache when the entry is from an earlier day', async () => {
    await seedUser('alice')
    await invoke({ calid: 'alice' })
    const [cached] = await listForecastDocs()
    const yesterday = new Date(Date.now() - 36 * 60 * 60 * 1000)
    await setLastUpdated(cached, yesterday)

    const res = await invoke({ calid: 'alice' })

    expect(res.statusCode).toBe(200)
    expect(openWeatherCalls).toHaveLength(2)
    const [refreshed] = await listForecastDocs()
    const stamp = refreshed.fields.lastUpdated.timestampValue as string
    expect(Date.parse(stamp)).toBeGreaterThan(yesterday.getTime())
  })

  it('keeps separate cache entries per unit system', async () => {
    await seedUser('alice')
    await seedUser('bob', { ...userRecord, units: 'metric' })

    const metric = await invoke({ calid: 'bob' })
    await invoke({ calid: 'alice' })

    expect(metric.body as string).toContain('SUMMARY:☀️ 46°/30° C')
    expect(openWeatherCalls.map((u) => u.searchParams.get('units'))).toEqual([
      'metric',
      'imperial',
    ])
    const ids = (await listForecastDocs()).map((d) => d.name.split('/').pop())
    expect(ids).toHaveLength(2)
    expect(ids.some((id) => id?.startsWith('met'))).toBe(true)
    expect(ids.some((id) => id?.startsWith('imp'))).toBe(true)
  })

  it('answers 500 without a calendar for an unknown user', async () => {
    const res = await invoke({ calid: 'nobody' })

    expect(res.statusCode).toBe(500)
    expect(String(res.body)).not.toContain('BEGIN:VCALENDAR')
    expect(openWeatherCalls).toHaveLength(0)
  })

  it('answers 500 without touching Firestore when calid is missing', async () => {
    const res = await invoke({})

    expect(res.statusCode).toBe(500)
    expect(openWeatherCalls).toHaveLength(0)
    expect(await listForecastDocs()).toHaveLength(0)
  })
})
