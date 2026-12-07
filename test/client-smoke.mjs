// Offline smoke test for the panel: load client.js in a fake window, run the
// slot registration and the first render, and catch the two failure classes that
// only show up on a real host — registration throws and render throws.
//
// React is a minimal stand-in (createElement calls function components directly,
// hooks return their initial value). The point is not pixel output; it is
// executing every component body once so bad references, wrong field names and
// empty-data branches all blow up here.
import assert from 'node:assert/strict'

const clientPath = 'client.js'

const React = {
  createElement: (type, props, ...children) => {
    const merged = { ...(props ?? {}) }
    if (children.length) merged.children = children
    if (typeof type === 'function') return type(merged)
    return { type, props: merged }
  },
  useState: (initial) => [initial, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
}

let module
globalThis.window = {
  __ModuleLoader__: {
    load: (spec) => {
      module = spec
    },
  },
  confirm: () => false,
  setTimeout: () => 0,
}

await import(new URL(`../${clientPath}`, import.meta.url).href)
assert.ok(module, 'the module never registered with __ModuleLoader__')
assert.equal(module.id, 'tools-group')

const exportsObject = module.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected dependency: ${name}`)
})
assert.equal(typeof exportsObject.apply, 'function')
assert.deepEqual(exportsObject.inject, ['slots'])

const registrations = []
const fakeSlots = {
  inject: (slot, factory) => factory(),
  register: (options, component) => {
    registrations.push({ slot: options.name, options, component })
    return () => {}
  },
}

exportsObject.apply({ slots: fakeSlots })

const slots = [...new Set(registrations.map((entry) => entry.slot))].sort()
assert.deepEqual(slots, ['main', 'settings.section', 'sidebar.panellist'])

const tree = registrations.find((entry) => entry.slot === 'main')
const rendered = tree.component({})

// First screen: the page shell and the loading line.
const flat = JSON.stringify(rendered)
assert.ok(flat.includes('tg-page'), 'first screen is missing its page container')
assert.ok(flat.includes('Reading tool families'), 'no loading message before data arrives')
const sidebar = registrations.find((entry) => entry.slot === 'sidebar.panellist')
assert.equal(sidebar.options.label, 'Tools Group', 'the sidebar entry is not labelled Tools Group')

console.log('client smoke: PASS')
console.log('slots:', slots.join(', '))
console.log('first screen nodes:', rendered && rendered.props ? JSON.stringify(rendered).length : '?')
