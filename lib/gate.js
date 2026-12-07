/**
 * Tools Group · the token-saving engine (tool families on demand).
 *
 * The same mechanism as dsh-tool-gate, rewritten as one install function the Tools Group host can reuse:
 *   - heavy families are hidden with agent.ctx.tools.restrict({ deny });
 *   - each family keeps one tiny label tool load_<family>; calling it lifts that family's deny;
 *   - partitions and observed sizes live in ~/.dsh/tools-group.json (migrated from tool-gate.json on first run).
 *
 * Hard-won constraints (do not lose these when editing):
 *   1. entry.names must be the full tool list from before masking, or deny is always computed as 0;
 *   2. the host's revoke handle is either a function or an object with dispose(); accept both;
 *   3. on unload every active mask must be lifted, or tools stay hidden forever with no owner.
 */

import { mkdir, rename, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const CONFIG_VERSION = 1

export const SEED = [
  { id: 'video', label: 'Videos', prefixes: ['video_'] },
  { id: 'screen', label: 'Screen', prefixes: ['see_now', 'see_phone', 'watch_together'] },
  { id: 'sound', label: 'Sound', prefixes: ['sound_'] },
  { id: 'audio', label: 'Audio production', prefixes: ['anyaudio_'] },
  { id: 'qq', label: 'QQ', prefixes: ['mcp__snowluma__'] },
  { id: 'remote', label: 'Remote hosts', prefixes: ['remote_'] },
  { id: 'schedule', label: 'Scheduled jobs', prefixes: ['schedule_'] },
  // The plugin manager stays resident: it is this plugin's own escape hatch for uninstalling or fixing config.
  { id: 'plugin', label: 'Plugin manager', prefixes: [], exact: ['plugin_manager'], enabled: false },
]

/**
 * Prompt text is generated from the **current partitions**: families are config-driven, and hard-coded label names would mean
 * editing this copy every time a family is added, or the model would only know the old load_* set. Resident families (enabled=false)
 * have no label tool and are not listed.
 */
export const promptText = (families = []) => {
  const list = Array.isArray(families) ? families : []
  const labels = list
    .filter(
      (family) =>
        family &&
        family.enabled !== false &&
        ((Array.isArray(family.tools) && family.tools.length) || (Array.isArray(family.patterns) && family.patterns.length)),
    )
    .map((family) => `load_${family.id}`)
  const resident = list.filter((family) => family && family.enabled === false).map((family) => family.label)
  return [
    'Tools load on demand (Tools Group): heavy tools are not in your tool list by default; they sit inside tool families.',
    `When you need a capability, first call its label tool to bring that family out (${labels.join(' / ') || 'no on-demand families right now'}); the tools appear in your tool list on the next step, then you call them directly.`,
    'A missing tool name does not mean the capability is gone — check for a load_* label; gate_status reports the current state and gate_family adds/removes families, assigns tools and makes tools resident.',
    resident.length ? `Resident families: ${resident.join(', ')} (no label needed).` : '',
    'A label only needs calling once; the family stays loaded afterwards.',
  ]
    .filter(Boolean)
    .join('\n')
}

/** Legacy export: lists labels from SEED when no partitions are known. */
export const PROMPT_TEXT = promptText(
  SEED.map((seed) => ({ id: seed.id, enabled: seed.enabled !== false, tools: ['*'] })),
)

const message = (error) => (error instanceof Error ? error.message : String(error))

export function release(handle) {
  if (!handle) return
  try {
    if (typeof handle === 'function') handle()
    else if (typeof handle.dispose === 'function') handle.dispose()
    else if (typeof handle[Symbol.dispose] === 'function') handle[Symbol.dispose]()
  } catch {
    /* a failed release can only be logged; it must not break the rest */
  }
}

const textBlock = (body) => [{ type: 'text', text: body }]

export function defaultConfig() {
  return {
    version: CONFIG_VERSION,
    enabled: true,
    seeded: false,
    families: SEED.map((seed) => ({
      id: seed.id,
      label: seed.label,
      enabled: seed.enabled !== false,
      tools: [],
      patterns: Array.isArray(seed.prefixes) ? [...seed.prefixes] : [],
    })),
    observed: {},
  }
}

export function normalize(raw) {
  const base = defaultConfig()
  if (!raw || typeof raw !== 'object') return base
  const out = {
    version: CONFIG_VERSION,
    enabled: raw.enabled !== false,
    seeded: raw.seeded === true,
    families: [],
    observed: raw.observed && typeof raw.observed === 'object' ? raw.observed : {},
  }
  const seen = new Set()
  for (const family of Array.isArray(raw.families) ? raw.families : []) {
    if (!family || typeof family !== 'object') continue
    const id = String(family.id ?? '').trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9_-]{0,19}$/.test(id) || out.families.some((item) => item.id === id)) continue
    const tools = []
    for (const tool of Array.isArray(family.tools) ? family.tools : []) {
      const toolName = String(tool)
      if (seen.has(toolName)) continue
      seen.add(toolName)
      tools.push(toolName)
    }
    const patterns = []
    // Old configs have no patterns field: fill it from SEED once so newly installed tools join automatically.
    // An explicit [] means "no prefix matching for this family" and is never refilled.
    const seedPatterns = SEED.find((seed) => seed.id === id)?.prefixes ?? []
    const rawPatterns = 'patterns' in family ? family.patterns : seedPatterns
    for (const pattern of Array.isArray(rawPatterns) ? rawPatterns : []) {
      const value = String(pattern ?? '').trim()
      if (!value || value.length > 60) continue
      if (patterns.some((item) => item === value)) continue
      patterns.push(value)
    }
    out.families.push({
      id,
      label: String(family.label ?? id).slice(0, 40) || id,
      enabled: family.enabled !== false,
      tools,
      patterns,
    })
  }
  if (!out.families.length) out.families = base.families
  return out
}

/** Does this tool name belong to the family: explicit list, or a prefix match. */
export function matchesFamily(family, name) {
  if (!family || typeof name !== 'string') return false
  if (Array.isArray(family.tools) && family.tools.includes(name)) return true
  return (Array.isArray(family.patterns) ? family.patterns : []).some((pattern) => pattern && name.startsWith(pattern))
}

/** Which family currently owns the name; undefined means resident. Only enabled families really hide tools. */
export function familyOf(config, name) {
  for (const family of config.families ?? []) if (matchesFamily(family, name)) return family
  return undefined
}

/** Pull tools out of every family and put them in the target one (empty familyId = resident). Returns whether anything changed. */
export function assignTools(config, names, familyId) {
  const list = (Array.isArray(names) ? names : [names]).map((name) => String(name ?? '').trim()).filter(Boolean)
  if (!list.length) return false
  const target = familyId ? config.families.find((family) => family.id === familyId) : undefined
  if (familyId && !target) return false
  let changed = false
  for (const name of list) {
    for (const family of config.families) {
      const at = family.tools.indexOf(name)
      if (at >= 0) {
        family.tools.splice(at, 1)
        changed = true
      }
    }
    if (target && !target.tools.includes(name)) {
      target.tools.push(name)
      changed = true
    }
  }
  return changed
}

/**
 * Install this layer into the host.
 * @param ctx plugin context (needs the tools service; systemPrompt / agents optional)
 * @param options { configPath, legacyPaths, log }
 */
export function installGate(ctx, options = {}) {
  const configPath = options.configPath
  const legacyPaths = options.legacyPaths ?? []
  const journal = options.log ?? (() => {})

  let config = defaultConfig()
  try {
    if (existsSync(configPath)) {
      config = normalize(JSON.parse(readFileSync(configPath, 'utf8')))
    } else {
      const legacy = legacyPaths.find((path) => existsSync(path))
      if (legacy) {
        config = normalize(JSON.parse(readFileSync(legacy, 'utf8')))
        journal(`migrated partitions from the old config: ${legacy} → ${configPath}`)
      } else {
        journal(`no config file yet; using default partitions: ${configPath}`)
      }
    }
  } catch (error) {
    journal(`cannot read the config (${message(error)}); using defaults this run and leaving the file untouched`)
  }

  /** agent -> { names, sizes, loaded, handles, masked, unsupported } */
  const agents = new Map()
  let labelDisposers = []
  let saveChain = Promise.resolve()

  const save = () => {
    saveChain = saveChain
      .then(async () => {
        await mkdir(dirname(configPath), { recursive: true })
        const tmp = `${configPath}.tmp`
        await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
        await rename(tmp, configPath)
      })
      .catch((error) => journal(`cannot write the config: ${message(error)}`))
    return saveChain
  }

  const toolService = () => {
    try {
      return ctx.get('tools')
    } catch {
      return undefined
    }
  }

  /** Every tool name this agent can see right now (after masking, this is what is left). */
  const visible = (agent) => {
    const tools = toolService()
    try {
      if (typeof tools?.definitions !== 'function') return []
      return tools.definitions(agent).map((definition) => definition.name)
    } catch {
      return []
    }
  }

  const sizesOf = (agent) => {
    const tools = toolService()
    const out = {}
    try {
      if (typeof tools?.definitions !== 'function') return out
      for (const definition of tools.definitions(agent)) {
        try {
          out[definition.name] = JSON.stringify(definition).length
        } catch {
          /* skip a definition that fails to serialize */
        }
      }
    } catch {
      /* ignore */
    }
    return out
  }

  /** Read the registry once without a scope: this measures the tool table with nothing masked. */
  const rootSizes = () => {
    const tools = toolService()
    const out = {}
    try {
      if (typeof tools?.definitions !== 'function') return out
      for (const definition of tools.definitions()) {
        try {
          out[definition.name] = JSON.stringify(definition).length
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* this host cannot read without a scope: fall back to the sizes of visible tools only */
    }
    return out
  }

  const seedFamilies = (names) => {
    const assigned = config.families.some((family) => family.tools.length > 0)
    if (config.seeded || assigned) {
      config.seeded = true
      return false
    }
    let changed = false
    for (const family of config.families) {
      const seed = SEED.find((item) => item.id === family.id)
      for (const name of names) {
        if (config.families.some((item) => item.tools.includes(name))) continue
        const hitPrefix = seed?.prefixes?.some((prefix) => name.startsWith(prefix))
        const hitExact = seed?.exact?.includes(name)
        if (hitPrefix || hitExact) {
          family.tools.push(name)
          changed = true
        }
      }
    }
    config.seeded = true
    return changed
  }

  const observe = (agent) => {
    const names = visible(agent)
    if (!names.length) return
    const sizes = sizesOf(agent)
    let changed = false
    for (const name of names) {
      if (config.observed[name] !== sizes[name] && sizes[name]) {
        config.observed[name] = sizes[name]
        changed = true
      }
    }
    if (!config.seeded) changed = seedFamilies(names) || changed
    if (changed) void save()
  }

  const denyFor = (entry) => {
    const out = new Set()
    for (const family of config.families) {
      if (!family.enabled) continue
      if (entry.loaded.has(family.id)) continue
      for (const name of entry.names) if (matchesFamily(family, name)) out.add(name)
    }
    return [...out]
  }

  /**
   * Install restrictions one name at a time instead of one restrict({deny}) batch.
   *
   * Why (measured 2026-11-20): the host only allows restrict on **global-layer** tool names, while
   * tools like ops_* / bash are scoped tools registered by presets (the agent's own layer) and are not in the
   * allow list. A batch with one unknown name is rejected **as a whole** — the result being that 100+ tools
   * that should have been hidden stay resident and the resident table multiplies; that is this plugin's worst failure mode.
   * Submitting name by name: what can be hidden is hidden, what cannot stays and is logged once.
   */
  const applyMask = (agent, entry) => {
    for (const handle of entry.handles.splice(0)) release(handle)
    release(entry.handle)
    entry.handle = undefined
    entry.masked = []
    if (!config.enabled) return
    const deny = denyFor(entry)
    if (!deny.length) return
    const unsupported = entry.unsupported ?? (entry.unsupported = new Set())
    let firstError
    for (const name of deny) {
      try {
        entry.handles.push(agent.ctx.tools.restrict({ deny: [name] }))
        entry.masked.push(name)
      } catch (error) {
        firstError = firstError ?? error
        if (!unsupported.has(name)) {
          unsupported.add(name)
          if (unsupported.size === 1) journal(`these tools are not in the global layer and cannot be hidden on demand (kept resident): ${name} — ${message(error).slice(0, 160)}`)
        }
      }
    }
    if (!entry.masked.length && firstError) journal(`none of these ${deny.length} tools could be hidden: ${message(firstError)}`)
  }

  const attach = (agent) => {
    if (!agent?.ctx || agents.has(agent)) return
    try {
      const now = visible(agent)
      if (!now.length) return
      const names = [...new Set([...now, ...Object.keys(rootSizes()), ...Object.keys(config.observed)])]
      const entry = { names, sizes: { ...rootSizes(), ...sizesOf(agent) }, loaded: new Set(), handles: [], handle: undefined, masked: [], unsupported: new Set() }
      agents.set(agent, entry)
      observe(agent)
      applyMask(agent, entry)
    } catch (error) {
      journal(`failed to attach the agent: ${message(error)}`)
    }
  }

  const collect = (agent) => {
    const entry = agents.get(agent)
    if (!entry) return undefined
    for (const handle of entry.handles.splice(0)) release(handle)
    release(entry.handle)
    entry.handle = undefined
    entry.masked = []
    agents.delete(agent)
    return entry
  }

  const describe = (family) => {
    const count = family.tools.length
    const sample = family.tools.slice(0, 3).join(', ')
    const patternNote = family.patterns?.length ? `; auto-joined by prefix ${family.patterns.map((item) => `${item}*`).join(' ')}` : ''
    const body = count ? `${count} tools: ${sample}${count > 3 ? ' …' : ''}` : 'tools matched by prefix'
    return `Load the "${family.label}" tool family (${body}${patternNote}). Call this before using any tool in the family; they appear in your tool list on the next step. Repeating the call is harmless.`
  }

  const registerLabels = () => {
    for (const dispose of labelDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* a failed unregister must not block re-registration */
      }
    }
    if (!config.enabled) return
    const tools = toolService()
    if (typeof tools?.register !== 'function') {
      journal('no tools.register; label tools were not installed')
      return
    }
    for (const family of config.families) {
      if (!family.enabled || (!family.tools.length && !family.patterns?.length)) continue
      const definition = {
        name: `load_${family.id}`,
        description: describe(family),
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: {
              ok: { type: 'boolean' },
              family: { type: 'string' },
              label: { type: 'string' },
              tools: { type: 'array', items: { type: 'string' } },
              note: { type: 'string' },
              error: { type: 'string' },
            },
          },
          render: (_args, value) =>
            textBlock(
              value?.ok
                ? `${value.note ?? 'Loaded.'}\nNow callable: ${(value.tools ?? []).join(', ')}`
                : `Not loaded: ${value?.error ?? 'unknown reason'}`,
            ),
        },
        execute: async (_args, exec) => {
          const agent = exec?.agent
          const entry = agent ? agents.get(agent) : undefined
          if (!entry) {
            return {
              ok: false,
              family: family.id,
              label: family.label,
              error: 'this session has no tool families attached (plugin off, or the tool table is not ready); the tools are probably visible already.',
            }
          }
          entry.loaded.add(family.id)
          applyMask(agent, entry)
          return {
            ok: true,
            family: family.id,
            label: family.label,
            tools: entry.names.filter((name) => matchesFamily(family, name)),
            note: `"${family.label}" is loaded; you can call these tools on the next step.`,
          }
        },
      }
      try {
        const dispose = tools.register(definition)
        if (typeof dispose === 'function') labelDisposers.push(dispose)
      } catch (error) {
        journal(`failed to register load_${family.id}: ${message(error)}`)
      }
    }
    journal(`registered ${labelDisposers.length} label tools`)
  }

  const registerStatusTool = () => {
    const tools = toolService()
    if (typeof tools?.register !== 'function') return
    try {
      tools.register({
        name: 'gate_status',
        description:
          'Show Tools Group tool-family state: how many tools each family has, which ones are loaded, how many are still hidden, and which tools are unassigned. Use gate_family to add or remove families, assign tools, or make them resident.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: {
              ok: { type: 'boolean' },
              enabled: { type: 'boolean' },
              resident: { type: 'number' },
              hidden: { type: 'number' },
              families: { type: 'array', items: { type: 'object', additionalProperties: true } },
            },
          },
          render: (_args, value) =>
            textBlock(
              [
                `Tools Group tool families on demand: ${value?.enabled ? 'enabled' : 'disabled'}`,
                `${(value?.resident ?? -1) < 0 ? '?' : value.resident} resident, ${(value?.hidden ?? -1) < 0 ? '?' : value.hidden} hidden`,
                ...(value?.unassigned?.length
                  ? [`Unassigned ${value.unassigned.length}: ${value.unassigned.slice(0, 12).join(', ')}${value.unassigned.length > 12 ? ' …' : ''}`]
                  : []),
                'To add or remove families, assign tools or make them resident: gate_family.',
                '',
                ...(value?.families ?? []).map(
                  (family) =>
                    `- ${family.label} (load_${family.id}): ${family.tools} tools${family.enabled ? '' : ' (resident, not on demand)'}${family.loaded ? ' · loaded' : ''}`,
                ),
              ].join('\n'),
            ),
        },
        execute: async (_args, exec) => {
          const entry = exec?.agent ? agents.get(exec.agent) : undefined
          const names = toolNames()
          const unassigned = names.filter((name) => !config.families.some((family) => matchesFamily(family, name)))
          return {
            ok: true,
            enabled: config.enabled,
            families: config.families.map((family) => ({
              id: family.id,
              label: family.label,
              enabled: family.enabled,
              tools: names.filter((name) => matchesFamily(family, name)).length,
              loaded: entry ? entry.loaded.has(family.id) : false,
              label_tool: `load_${family.id}`,
            })),
            unassigned,
            resident: entry ? visible(exec.agent).length : -1,
            hidden: entry ? entry.masked.length : -1,
          }
        },
      })
    } catch (error) {
      journal(`failed to register gate_status: ${message(error)}`)
    }
  }

  const reconfigure = () => {
    registerLabels()
    for (const [agent, entry] of agents) {
      entry.loaded = new Set([...entry.loaded].filter((id) => config.families.some((f) => f.id === id)))
      applyMask(agent, entry)
    }
  }

  // ---- partition management for the model: add/remove families, rename, assign, resident ----

  const registerFamilyTool = () => {
    const tools = toolService()
    if (typeof tools?.register !== 'function') return
    const ID_RE = /^[a-z0-9][a-z0-9_-]{0,19}$/
    const brief = () =>
      config.families.map((family) => ({
        id: family.id,
        label: family.label,
        enabled: family.enabled,
        tools: family.tools.length,
        patterns: family.patterns ?? [],
      }))
    const run = async (mutate) => {
      const next = normalize(JSON.parse(JSON.stringify(config)))
      let outcome
      try {
        outcome = mutate(next)
      } catch (error) {
        return { ok: false, error: message(error), families: brief() }
      }
      if (outcome?.error) return { ok: false, error: outcome.error, families: brief() }
      config = next
      await save()
      reconfigure()
      return { ok: true, note: outcome?.note ?? 'Updated.', families: brief() }
    }
    try {
      tools.register({
        name: 'gate_family',
        description:
          'Tools Group family management: create/delete tool families, rename, toggle between on-demand and resident, assign tools to a family or make them resident, and give a family prefixes so new tools join automatically. Changes apply immediately.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'create', 'delete', 'rename', 'enable', 'disable', 'assign', 'unassign', 'pattern', 'reset'],
              description: 'create · delete · rename · enable on-demand · disable resident · assign · unassign to resident · pattern auto-join · reset to defaults · list',
            },
            id: { type: 'string', description: 'Family id: lowercase letters/digits/-/_, max 20; leave empty or write resident on assign to keep tools resident' },
            label: { type: 'string', description: 'Family display name (create/rename)' },
            tools: { type: 'array', items: { type: 'string' }, description: 'Exact tool names to operate on' },
            pattern: { type: 'string', description: 'Prefix rule such as mcp__rea__; pass an empty string to clear the family prefixes' },
          },
          required: ['action'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: {
              ok: { type: 'boolean' },
              note: { type: 'string' },
              error: { type: 'string' },
              families: { type: 'array', items: { type: 'object', additionalProperties: true } },
            },
          },
          render: (_args, value) =>
            textBlock(
              [
                value?.ok ? (value.note ?? 'Updated.') : `No change: ${value?.error ?? 'unknown reason'}`,
                '',
                ...(value?.families ?? []).map(
                  (family) =>
                    `- ${family.label} (load_${family.id}): ${family.tools} tools${family.enabled ? '' : ' · resident'}${family.patterns?.length ? ` · prefix: ${family.patterns.join(' ')}` : ''}`,
                ),
              ].join('\n'),
            ),
        },
        execute: async (args) => {
          const action = String(args?.action ?? '').trim()
          const id = String(args?.id ?? '').trim().toLowerCase()
          const label = typeof args?.label === 'string' ? args.label.trim().slice(0, 40) : ''
          const names = (Array.isArray(args?.tools) ? args.tools : [])
            .map((name) => String(name ?? '').trim())
            .filter(Boolean)
          const pattern = typeof args?.pattern === 'string' ? args.pattern.trim() : undefined
          if (action === 'list') return { ok: true, note: 'Current partitions:', families: brief() }
          if (action === 'create') {
            return run((next) => {
              if (!ID_RE.test(id)) return { error: `Invalid family id: ${id || '(empty)'}; lowercase letters/digits/-/_ only, max 20` }
              if (next.families.some((family) => family.id === id)) return { error: `Family ${id} already exists` }
              if (next.families.length >= 40) return { error: 'Family count hit the limit of 40; merge or delete some first' }
              next.families.push({ id, label: label || id, enabled: true, tools: [], patterns: pattern ? [pattern] : [] })
              assignTools(next, names, id)
              return { note: `Created family "${label || id}" with ${names.length} tools` }
            })
          }
          if (action === 'delete') {
            return run((next) => {
              const at = next.families.findIndex((family) => family.id === id)
              if (at < 0) return { error: `No family ${id}` }
              next.families.splice(at, 1)
              return { note: `Deleted family ${id}; its tools are resident now` }
            })
          }
          if (action === 'rename') {
            return run((next) => {
              const family = next.families.find((item) => item.id === id)
              if (!family) return { error: `No family ${id}` }
              family.label = label || id
              return { note: `Renamed to "${family.label}"` }
            })
          }
          if (action === 'enable' || action === 'disable') {
            return run((next) => {
              const family = next.families.find((item) => item.id === id)
              if (!family) return { error: `No family ${id}` }
              family.enabled = action === 'enable'
              return { note: action === 'enable' ? `"${family.label}" is on demand now` : `"${family.label}" is resident now` }
            })
          }
          if (action === 'assign') {
            return run((next) => {
              if (!names.length) return { error: 'assign needs tools' }
              const target = id === 'resident' ? '' : id
              if (target && !next.families.some((family) => family.id === target)) return { error: `No family ${target}` }
              const changed = assignTools(next, names, target)
              return { note: changed ? `${names.length} tools ${target ? `moved to ${target}` : 'are resident now'}` : 'No change' }
            })
          }
          if (action === 'unassign') {
            return run((next) => {
              if (!names.length) return { error: 'unassign needs tools' }
              const changed = assignTools(next, names, '')
              return { note: changed ? `${names.length} tools are resident now` : 'No change' }
            })
          }
          if (action === 'pattern') {
            return run((next) => {
              const family = next.families.find((item) => item.id === id)
              if (!family) return { error: `No family ${id}` }
              family.patterns = pattern === undefined ? family.patterns : pattern ? [pattern] : []
              return { note: `"${family.label}" prefixes: ${family.patterns.join(', ') || 'none'}` }
            })
          }
          if (action === 'reset') {
            return run((next) => {
              next.families = defaultConfig().families
              return { note: 'Default partitions restored (tool names and size records kept)' }
            })
          }
          return { ok: false, error: `Unknown action: ${action || '(empty)'}` }
        },
      })
    } catch (error) {
      journal(`failed to register gate_family: ${message(error)}`)
    }
  }

  // ---- wiring ----
  try {
    registerLabels()
    registerStatusTool()
    registerFamilyTool()
  } catch (error) {
    journal(`tool registration failed: ${message(error)}`)
  }

  try {
    const systemPrompt = ctx.get?.('systemPrompt')
    if (typeof systemPrompt?.section === 'function') {
      // text is a function: the prompt follows family edits immediately, no host restart needed.
      systemPrompt.section({ name: 'tools-group-gate', order: 1500, text: () => promptText(config.families) })
    }
  } catch (error) {
    journal(`could not add the system prompt: ${message(error)}`)
  }

  try {
    ctx.on('agent/created', ({ agent }) => {
      attach(agent)
      return undefined
    })
    ctx.on('agent/disposed', ({ agent }) => {
      collect(agent)
      return undefined
    })
  } catch (error) {
    journal(`failed to listen for agent events: ${message(error)}`)
  }

  try {
    for (const agent of ctx.get?.('agents')?.list?.() ?? []) attach(agent)
  } catch {
    /* no agents service at startup is normal */
  }

  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(
        () => () => {
          for (const agent of [...agents.keys()]) collect(agent)
          for (const dispose of labelDisposers.splice(0)) {
            try {
              dispose()
            } catch {
              /* ignore */
            }
          }
        },
        'dshgo: lift every mask on unload',
      )
    }
  } catch (error) {
    journal(`could not register unload cleanup: ${message(error)}`)
  }

  // ---- read/write state for the panel ----

  const toolNames = () => {
    const names = new Set()
    for (const entry of agents.values()) for (const name of entry.names) names.add(name)
    for (const name of Object.keys(config.observed)) names.add(name)
    for (const family of config.families) for (const name of family.tools) names.add(name)
    return [...names].sort()
  }

  const stateFor = () => {
    const names = toolNames()
    const ownerOf = (name) => config.families.find((family) => matchesFamily(family, name))
    const live = rootSizes()
    for (const entry of agents.values()) Object.assign(live, entry.sizes ?? {})
    const bytesOf = (name) => live[name] ?? config.observed[name] ?? 0
    const sizes = (list) => list.reduce((sum, name) => sum + bytesOf(name), 0)
    const gated = names.filter((name) => {
      const family = ownerOf(name)
      return family ? family.enabled : false
    })
    const anyAgent = agents.values().next().value
    return {
      ok: true,
      enabled: config.enabled,
      configPath,
      families: config.families.map((family) => ({
        ...family,
        bytes: sizes(names.filter((name) => matchesFamily(family, name))),
      })),
      unassigned: names.filter((name) => !ownerOf(name)),
      observed: { ...config.observed, ...live },
      all: names,
      stats: {
        total: names.length,
        gated: gated.length,
        resident: names.length - gated.length,
        gatedBytes: sizes(gated),
        totalBytes: sizes(names),
        liveAgents: agents.size,
      },
      loaded: anyAgent ? [...anyAgent.loaded] : [],
      maskedNow: anyAgent ? anyAgent.masked.length : -1,
    }
  }

  const setConfig = async (incoming) => {
    const next = normalize({
      ...incoming,
      seeded: incoming?.seeded ?? config.seeded,
      observed: incoming?.observed ?? config.observed,
    })
    config = next
    await save()
    reconfigure()
    return stateFor()
  }

  const reset = async () => {
    const observed = config.observed
    config = defaultConfig()
    config.observed = observed
    if (Object.keys(observed).length) config.seeded = false
    await save()
    reconfigure()
    return stateFor()
  }

  return { stateFor, setConfig, reset, getConfig: () => config, visible, attach, applyMask }
}
