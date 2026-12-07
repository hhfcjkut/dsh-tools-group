/**
 * Tools Group — on-demand tool families for DeepSeek Harness.
 *
 * The whole plugin:
 *   - hides heavy tool families behind agent.ctx.tools.restrict({ deny }) (lib/gate.js);
 *   - keeps one tiny label tool load_<family> per family, which lifts that family's deny;
 *   - exposes a small panel (client.js) so partitions can also be edited by hand.
 *
 * Partitions and observed tool sizes live in ~/.dsh/tools-group.json.
 */

import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { installGate } from './lib/gate.js'

export const name = 'tools-group'
export const inject = ['systemPrompt', 'tools']

const PREFIX = '/api/tools-group'
const HOME = join(homedir(), '.dsh')
const CONFIG_PATH = join(HOME, 'tools-group.json')
const LEGACY_CONFIGS = [join(HOME, 'tool-gate.json')]
const LOG_PATH = join(HOME, 'tools-group.log')

const message = (error) => (error instanceof Error ? error.message : String(error))

function journal(text, error) {
  try {
    if (!existsSync(HOME)) mkdirSync(HOME, { recursive: true })
    if (existsSync(LOG_PATH) && statSync(LOG_PATH).size > 256 * 1024) return
    const detail = error?.stack ? `\n${error.stack}` : ''
    appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${text}${detail}\n`, 'utf8')
  } catch {
    /* a failed log write must never affect the tools */
  }
}

const json = (res, status, body) => {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(payload)
}

const readBody = async (req, limit = 8 << 20) => {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (!size) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function apply(ctx, config = {}) {
  const log = (text, error) => journal(text, error)
  let gate

  try {
    gate = installGate(ctx, {
      configPath: CONFIG_PATH,
      legacyPaths: LEGACY_CONFIGS,
      log,
      ...(config ?? {}),
    })
  } catch (error) {
    log(`the gate engine failed to install: ${message(error)}`, error)
    throw error
  }

  // ---- routes ----

  const route = async (req, res) => {
    try {
      // Any local process can reach this route, so require the custom header the
      // panel front end always sends; that also blocks cross-site requests.
      if (String(req.headers?.['x-tools-group-client'] ?? '') !== '1') {
        return json(res, 403, { ok: false, error: 'only Tools Group panel requests are accepted' })
      }
      if (String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') {
        return json(res, 403, { ok: false, error: 'cross-site requests are rejected' })
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname.slice(PREFIX.length) || '/'

      if (req.method === 'GET' && path === '/state') {
        return json(res, 200, { ok: true, gate: gate.stateFor() })
      }
      if (req.method === 'POST' && path === '/gate') {
        const body = await readBody(req)
        const incoming = body?.config ?? body
        const state = await gate.setConfig(incoming)
        return json(res, 200, { ok: true, gate: state })
      }
      if (req.method === 'POST' && path === '/gate/reset') {
        const state = await gate.reset()
        return json(res, 200, { ok: true, gate: state })
      }
      return json(res, 404, { ok: false, error: `unknown route ${path}` })
    } catch (error) {
      log(`panel bridge error: ${message(error)}`, error)
      try {
        json(res, 500, { ok: false, error: message(error) })
      } catch {
        /* the response is already out */
      }
    }
  }

  try {
    ctx.inject?.(['webServer'], (sctx) => {
      const server = typeof sctx.get === 'function' ? sctx.get('webServer') : undefined
      if (!server?.register) {
        log('webServer is unavailable; the panel gets no data (tools keep working)')
        return
      }
      const dispose = server.register({ kind: 'prefix', path: PREFIX, handler: route })
      if (typeof sctx.effect === 'function' && typeof dispose === 'function') {
        sctx.effect(() => dispose, 'tools-group: panel bridge')
      }
    })
  } catch (error) {
    log(`the panel bridge was not mounted: ${message(error)}`)
  }

  return { __internal: { gate } }
}
