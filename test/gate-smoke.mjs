// Offline smoke test for the Tools Group engine: a fake host context verifies
// the main path "hide → label tool → visible" plus family CRUD and prefix rules.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

import { installGate, normalize, defaultConfig } from '../lib/gate.js'

const dir = mkdtempSync(join(tmpdir(), 'tools-group-'))
const configPath = join(dir, 'tools-group.json')
const legacyPath = join(dir, 'tool-gate.json')

// A pre-grouped config: one family with two tools, one with a single tool.
const legacy = defaultConfig()
legacy.seeded = true
legacy.families.find((f) => f.id === 'video').tools = ['video_probe', 'video_storyboard']
legacy.families.find((f) => f.id === 'qq').tools = ['mcp__snowluma__qq_status']
legacy.families.forEach((f) => {
  f.patterns = []
})
legacy.observed = { video_probe: 100, video_storyboard: 120, mcp__snowluma__qq_status: 80, read_text: 50 }
writeFileSync(legacyPath, JSON.stringify(legacy), 'utf8')

const registered = new Map()
const masks = []
const catalogue = [
  { name: 'video_probe' },
  { name: 'video_storyboard' },
  { name: 'mcp__snowluma__qq_status' },
  { name: 'read_text' },
]

const tools = {
  definitions: (agent) => {
    const deny = new Set()
    for (const mask of masks) if (mask.scope === agent || mask.scope === undefined) for (const name of mask.deny) deny.add(name)
    return catalogue.filter((d) => !deny.has(d.name))
  },
  register: (definition) => {
    registered.set(definition.name, definition)
    return () => registered.delete(definition.name)
  },
}

const agent = {
  ctx: {
    tools: {
      restrict: ({ deny }) => {
        const mask = { scope: agent, deny }
        masks.push(mask)
        return {
          dispose: () => {
            const at = masks.indexOf(mask)
            if (at >= 0) masks.splice(at, 1)
          },
        }
      },
    },
  },
}

const sections = []
const ctx = {
  get: (name) =>
    name === 'tools'
      ? tools
      : name === 'systemPrompt'
        ? { section: (s) => sections.push(s) }
        : name === 'agents'
          ? { list: () => [] }
          : undefined,
  on: () => {},
  effect: () => {},
  logger: { info: () => {} },
}

const logs = []
const gate = installGate(ctx, { configPath, legacyPaths: [legacyPath], log: (m) => logs.push(m) })

// 1. Legacy migration happens in memory only.
assert.equal(existsSync(configPath), false, 'migration must not write the new file immediately')
assert.deepEqual(gate.stateFor().families.find((f) => f.id === 'video').tools, ['video_probe', 'video_storyboard'])

// 2. Labels exist for families that carry tools; the management tools are there too.
for (const id of ['video', 'qq']) assert.ok(registered.has(`load_${id}`), `missing load_${id}`)
assert.ok(registered.has('gate_status'), 'missing gate_status')
assert.ok(registered.has('gate_family'), 'missing gate_family')

// 3. Attach an agent: heavy tools are hidden, resident ones stay.
gate.attach(agent)
const visibleBefore = tools.definitions(agent).map((d) => d.name)
assert.deepEqual([...visibleBefore].sort(), ['read_text'], `only resident tools should remain, got ${visibleBefore}`)

// 4. Calling the label brings the family back.
const result = await registered.get('load_video').execute({}, { agent })
assert.equal(result.ok, true)
const visibleAfter = tools.definitions(agent).map((d) => d.name)
assert.ok(visibleAfter.includes('video_probe') && visibleAfter.includes('video_storyboard'), `video family should be visible, got ${visibleAfter}`)
assert.ok(!visibleAfter.includes('mcp__snowluma__qq_status'), 'the qq family must not come along')

// 5. Master switch off → everything returns.
await gate.setConfig({ enabled: false, families: gate.stateFor().families })
assert.equal(gate.stateFor().enabled, false)
assert.deepEqual(tools.definitions(agent).map((d) => d.name).sort(), [
  'mcp__snowluma__qq_status',
  'read_text',
  'video_probe',
  'video_storyboard',
])

// 6. Switch back on and persist the partitions.
const reopened = await gate.setConfig({ enabled: true, families: gate.stateFor().families })
assert.equal(reopened.enabled, true)
const saved = JSON.parse(readFileSync(configPath, 'utf8'))
assert.equal(saved.version, 1)
assert.deepEqual(saved.families.find((f) => f.id === 'video').tools, ['video_probe', 'video_storyboard'])

// 7. Invalid partitions get normalized.
const cleaned = normalize({ families: [{ id: 'BAD ID', tools: ['x'] }, { id: 'ok', label: '', tools: ['a', 'a'] }] })
assert.equal(cleaned.families.some((f) => f.id === 'ok'), true)
assert.equal(cleaned.families.find((f) => f.id === 'ok').tools.length, 1)

// 8. gate_family: create a family and assign a tool → hidden right away.
const familyTool = registered.get('gate_family')
const created = await familyTool.execute({ action: 'create', id: 'fileops', label: 'Files', tools: ['read_text'] }, { agent })
assert.equal(created.ok, true, created.error)
assert.ok(registered.has('load_fileops'), 'a new family should get a label tool immediately')
assert.deepEqual(
  tools.definitions(agent).map((d) => d.name).sort(),
  ['video_probe', 'video_storyboard'],
  'read_text should be hidden after assignment',
)
await registered.get('load_fileops').execute({}, { agent })
assert.ok(tools.definitions(agent).map((d) => d.name).includes('read_text'), 'load_fileops should bring it back')

// 9. Assign a tool back to resident → visible immediately.
const backToResident = await familyTool.execute({ action: 'assign', id: 'resident', tools: ['read_text'] }, { agent })
assert.equal(backToResident.ok, true, backToResident.error)
assert.ok(tools.definitions(agent).map((d) => d.name).includes('read_text'), 'resident tools are visible at once')
assert.deepEqual(gate.getConfig().families.find((f) => f.id === 'fileops').tools, [])

// 10. Prefix auto-join: a family with only a pattern still hides matching tools.
const widget = await familyTool.execute({ action: 'create', id: 'widget', label: 'W', pattern: 'read_' }, {})
assert.equal(widget.ok, true, widget.error)
assert.ok(!tools.definitions(agent).map((d) => d.name).includes('read_text'), 'prefix-matched tools should be hidden')
assert.ok(sections.at(-1).text({}).includes('load_widget'), 'a new family must show up in the prompt text')

// 11. Deleting a family returns its tools to resident.
const deleted = await familyTool.execute({ action: 'delete', id: 'widget' }, {})
assert.equal(deleted.ok, true, deleted.error)
assert.ok(tools.definitions(agent).map((d) => d.name).includes('read_text'), 'deleting a family makes its tools resident')
assert.equal(registered.has('load_widget'), false, 'a deleted family must not keep its label tool')

// 12. The system prompt is generated live.
const section = sections.at(-1)
assert.equal(typeof section.text, 'function', 'the prompt section must use a function so it follows config edits')
const rendered = section.text({})
assert.ok(rendered.includes('load_video'), 'existing families appear in the prompt')
assert.ok(!rendered.includes('load_widget'), 'deleted families disappear from the prompt')
assert.ok(rendered.includes('gate_family'), 'the prompt points at gate_family')

// 13. Unknown actions fail without touching config.
const unknown = await familyTool.execute({ action: 'nope' }, {})
assert.equal(unknown.ok, false)

console.log('gate smoke: PASS')
console.log('journal:', logs.slice(0, 3))
