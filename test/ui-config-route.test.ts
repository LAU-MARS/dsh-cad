/**
 * `/dsh-cad/ui-config`: the client half cannot see the host row's config
 * directly, so it reads the resolved auto-open policy over this same-origin
 * route. `never` is the default; only an explicit `session` restores the
 * legacy every-session-switch expansion.
 */
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { registerUiConfigRoute, UI_CONFIG_ROUTE_PATH } from '../src/routes.js'

function fakeRes(): { res: unknown; body: () => string; status: () => number } {
  let payload = ''
  let status = 0
  const res = {
    writeHead(code: number) { status = code; return res },
    end(chunk?: string | Buffer) { payload += chunk === undefined ? '' : String(chunk) },
  }
  return { res, body: () => payload, status: () => status }
}

function handlerFor(autoOpen: 'session' | 'never'): (req: unknown, res: unknown) => unknown {
  const routes = new Map<string, (req: unknown, res: unknown) => unknown>()
  const server = { register: (route: { path: string; handler: (req: unknown, res: unknown) => unknown }) => {
    routes.set(route.path, route.handler)
    return () => { routes.delete(route.path) }
  } }
  registerUiConfigRoute(server as never, autoOpen)
  const handler = routes.get(UI_CONFIG_ROUTE_PATH)
  expect(typeof handler).toBe('function')
  return (req, res) => handler!(req, res)
}

async function call(handler: (req: unknown, res: unknown) => unknown, method = 'GET') {
  const writer = fakeRes()
  const req = { method, url: UI_CONFIG_ROUTE_PATH, headers: {}, ...Readable.from([]) }
  await handler(req, writer.res)
  return { status: writer.status(), body: writer.body() }
}

describe('GET /dsh-cad/ui-config', () => {
  it('reports never by default', async () => {
    const result = await call(handlerFor('never'))
    expect(result.status).toBe(200)
    expect(JSON.parse(result.body)).toEqual({ autoOpen: 'never' })
  })

  it('reports the explicit session opt-in', async () => {
    const result = await call(handlerFor('session'))
    expect(result.status).toBe(200)
    expect(JSON.parse(result.body)).toEqual({ autoOpen: 'session' })
  })

  it('rejects non-GET methods', async () => {
    const result = await call(handlerFor('never'), 'POST')
    expect(result.status).toBe(405)
  })
})
