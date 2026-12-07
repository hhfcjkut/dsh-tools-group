/**
 * Tools Group · the panel (browser half).
 *
 * One screen: partitions for on-demand tool families, their size, the switches,
 * plus create/delete family and prefix handling.
 *
 * All data goes through /api/tools-group/*, which the host computes live.
 */

window.__ModuleLoader__.load({
  id: 'tools-group',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    const API = '/api/tools-group'

    async function api(path, { method = 'GET', body } = {}) {
      const response = await fetch(`${API}${path}`, {
        method,
        headers: {
          'x-tools-group-client': '1',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      let data = {}
      try {
        data = await response.json()
      } catch {
        data = {}
      }
      if (!response.ok || data.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
      return data
    }

    const kb = (bytes) => `${(bytes / 1024).toFixed(bytes > 102400 ? 0 : 1)} KB`
    const tokens = (bytes) => Math.round((bytes * 0.245) / 100) / 10

    const theme = {
      card: 'var(--dsw-alias-bg-card, rgba(127,127,127,0.06))',
      border: 'var(--dsw-alias-border-secondary, rgba(127,127,127,0.28))',
      text: 'var(--dsw-alias-text-primary, inherit)',
      dim: 'var(--dsw-alias-text-secondary, rgba(127,127,127,0.9))',
      accent: 'var(--dsw-alias-text-accent, #2f6feb)',
      danger: '#c0392b',
    }

    const CSS = `
.tg-page { display:flex; flex-direction:column; gap:12px; color:${theme.text}; font-size:13.5px;
  padding:12px 14px 96px; max-width:820px; margin:0 auto; box-sizing:border-box; }
.tg-card { border:1px solid ${theme.border}; border-radius:12px; padding:12px 14px; background:${theme.card};
  display:flex; flex-direction:column; gap:8px; }
.tg-row { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.tg-grow { flex:1 1 auto; }
.tg-dim { color:${theme.dim}; font-size:12.5px; line-height:1.65; }
.tg-btn { min-height:38px; padding:0 14px; border:1px solid ${theme.border}; border-radius:10px;
  background:transparent; color:${theme.text}; font-size:13.5px; cursor:pointer; }
.tg-btn[disabled] { opacity:.5; cursor:default; }
.tg-primary { border-color:${theme.accent}; background:${theme.accent}; color:#fff; font-weight:600; }
.tg-chip { display:inline-flex; align-items:center; gap:6px; border:1px solid ${theme.border};
  border-radius:999px; padding:2px 4px 2px 10px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11.5px; }
.tg-chip select { border:0; background:transparent; color:${theme.dim}; font-size:11px; padding:2px; }
.tg-input { border:1px solid ${theme.border}; border-radius:8px; padding:6px 9px; min-height:34px;
  background:transparent; color:${theme.text}; font-size:13px; min-width:0; }
.tg-big { font-size:20px; font-weight:650; letter-spacing:-.02em; }
.tg-pill { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11.5px;
  border:1px solid ${theme.border}; border-radius:999px; padding:2px 8px; color:${theme.dim}; }
.tg-bar { position:sticky; bottom:0; margin-top:4px; padding:10px 0 calc(10px + env(safe-area-inset-bottom));
  display:flex; gap:8px; background:var(--dsw-alias-bg-base, Canvas); border-top:1px solid ${theme.border}; }
.tg-bar .tg-btn, .tg-bar .tg-primary { flex:1; }
.tg-err { color:${theme.danger}; font-size:12.5px; }
.tg-ok { color:${theme.accent}; font-size:12.5px; }
@media (max-width:520px) {
  .tg-page { padding:10px 12px 104px; font-size:14px; }
  .tg-btn { min-height:44px; }
  .tg-input { min-height:40px; }
}
`

    function Switch({ checked, onChange, label }) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          onClick: () => onChange(!checked),
          style: {
            width: 46,
            height: 28,
            borderRadius: 999,
            border: `1px solid ${checked ? theme.accent : theme.border}`,
            background: checked ? theme.accent : 'transparent',
            position: 'relative',
            cursor: 'pointer',
            padding: 0,
            flex: '0 0 auto',
          },
        },
        h('span', {
          style: {
            position: 'absolute',
            top: 3,
            left: checked ? 21 : 3,
            width: 20,
            height: 20,
            borderRadius: '50%',
            background: checked ? '#fff' : theme.dim,
            transition: 'left 120ms ease',
          },
        }),
      )
    }

    function GateTab({ state, reload, note }) {
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [open, setOpen] = useState({})
      const [newId, setNewId] = useState('')
      const [newLabel, setNewLabel] = useState('')

      useEffect(() => {
        if (!state) return
        setDraft({
          enabled: state.enabled,
          families: state.families.map((family) => ({ ...family, tools: [...family.tools] })),
        })
      }, [state])

      const dirty = useMemo(() => {
        if (!state || !draft) return false
        return JSON.stringify({ enabled: state.enabled, families: state.families }) !== JSON.stringify(draft)
      }, [state, draft])

      if (!state || !draft) return h('p', { className: 'tg-dim' }, 'Reading tool families…')

      const bytesOf = (tool) => state.observed[tool] ?? 0
      const familyOf = (tool) => draft.families.find((family) => family.tools.includes(tool))
      const patternOf = (tool) => draft.families.find((family) => (family.patterns ?? []).some((p) => tool.startsWith(p)))
      const ownerOf = (tool) => familyOf(tool) ?? patternOf(tool)
      const gated = draft.enabled
        ? state.all.filter((tool) => {
            const owner = ownerOf(tool)
            return owner ? owner.enabled : false
          })
        : []
      const gatedBytes = gated.reduce((sum, tool) => sum + bytesOf(tool), 0)
      const totalBytes = state.all.reduce((sum, tool) => sum + bytesOf(tool), 0)
      const unassigned = state.unassigned.filter((tool) => !patternOf(tool))

      const save = async () => {
        setBusy('save')
        try {
          await api('/gate', { method: 'POST', body: { config: draft } })
          setError('')
          note('Partitions saved: running sessions follow the new partitions on their next request.', 'ok')
          await reload()
        } catch (problem) {
          setError(problem.message)
        } finally {
          setBusy('')
        }
      }

      const reset = async () => {
        if (!window.confirm('Restore default partitions? Manual assignments will be lost.')) return
        setBusy('reset')
        try {
          await api('/gate/reset', { method: 'POST', body: {} })
          setError('')
          note('Default partitions restored.', 'ok')
          await reload()
        } catch (problem) {
          setError(problem.message)
        } finally {
          setBusy('')
        }
      }

      const moveTool = (tool, to) =>
        setDraft((current) => ({
          ...current,
          families: current.families.map((family) => ({
            ...family,
            tools: family.tools.filter((name) => name !== tool).concat(family.id === to ? [tool] : []),
          })),
        }))

      const addFamily = () => {
        const id = newId.trim().toLowerCase()
        if (!/^[a-z0-9][a-z0-9_-]{0,19}$/.test(id)) {
          setError('Family id: lowercase letters/digits/-/_ only, max 20')
          return
        }
        if (draft.families.some((family) => family.id === id)) {
          setError(`Family ${id} already exists`)
          return
        }
        setError('')
        setDraft((current) => ({
          ...current,
          families: [...current.families, { id, label: newLabel.trim() || id, enabled: true, tools: [], patterns: [] }],
        }))
        setNewId('')
        setNewLabel('')
      }

      const dropFamily = (family) => {
        if (!window.confirm(`Delete family "${family.label}"? Its ${family.tools.length} tools become resident again.`)) return
        setDraft((current) => ({ ...current, families: current.families.filter((item) => item.id !== family.id) }))
      }

      const setPatterns = (family, value) =>
        setDraft((current) => ({
          ...current,
          families: current.families.map((item) =>
            item.id === family.id
              ? { ...item, patterns: value.split(/[\s,]+/).map((part) => part.trim()).filter(Boolean) }
              : item,
          ),
        }))

      const chip = (tool) =>
        h(
          'span',
          { key: tool, className: 'tg-chip' },
          tool,
          h(
            'select',
            {
              value: familyOf(tool)?.id ?? '',
              'aria-label': `Move ${tool} to`,
              onChange: (event) => moveTool(tool, event.target.value),
            },
            [h('option', { key: '', value: '' }, 'Resident')].concat(
              draft.families.map((item) => h('option', { key: item.id, value: item.id }, item.label)),
            ),
          ),
        )

      return h(
        'div',
        { className: 'tg-card' },
        h(
          'div',
          { className: 'tg-row' },
          h('div', { className: 'tg-grow' }, h('div', { className: 'tg-big' }, `Hiding ${gated.length} tools`)),
          h(Switch, {
            checked: draft.enabled,
            label: 'Enable on-demand tool families',
            onChange: (value) => setDraft((current) => ({ ...current, enabled: value })),
          }),
        ),
        h(
          'div',
          { className: 'tg-dim' },
          `On-demand families ≈ ${kb(gatedBytes)} (≈${tokens(gatedBytes)}k tokens), outside the tool list; ${state.all.length - gated.length} resident (≈${tokens(totalBytes - gatedBytes)}k tokens).`,
        ),
        h(
          'div',
          { className: 'tg-dim' },
          'The model-side entry is the label tool load_<family>: call it when needed and the family appears on the next step. Saved partitions apply immediately, no restart.',
        ),

        ...draft.families.map((family) => {
          const bytes = family.tools.reduce((sum, tool) => sum + bytesOf(tool), 0)
          const expanded = open[family.id] === true
          return h(
            'div',
            { key: family.id, className: 'tg-card', style: { background: 'transparent' } },
            h(
              'div',
              { className: 'tg-row' },
              h(Switch, {
                checked: family.enabled,
                label: `On demand: ${family.label}`,
                onChange: () =>
                  setDraft((current) => ({
                    ...current,
                    families: current.families.map((item) =>
                      item.id === family.id ? { ...item, enabled: !item.enabled } : item,
                    ),
                  })),
              }),
              h('input', {
                value: family.label,
                'aria-label': 'Family name',
                className: 'tg-input',
                style: { width: 104 },
                onChange: (event) =>
                  setDraft((current) => ({
                    ...current,
                    families: current.families.map((item) =>
                      item.id === family.id ? { ...item, label: event.target.value } : item,
                    ),
                  })),
              }),
              h('span', { className: 'tg-pill' }, `load_${family.id}`),
              h('span', { className: 'tg-dim' }, `${family.tools.length} tools`),
              family.enabled ? h('span', { className: 'tg-dim' }, kb(bytes)) : h('span', { className: 'tg-pill' }, 'Resident'),
              h('span', { className: 'tg-grow' }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'tg-btn',
                  onClick: () => setOpen((current) => ({ ...current, [family.id]: !expanded })),
                },
                expanded ? 'Hide' : 'Tools',
              ),
              h('button', { type: 'button', className: 'tg-btn', onClick: () => dropFamily(family) }, 'Delete'),
            ),
            expanded
              ? h(
                  'div',
                  null,
                  h(
                    'div',
                    { className: 'tg-row', style: { gap: 6 } },
                    h('span', { className: 'tg-dim' }, 'Auto-join prefixes'),
                    h('input', {
                      className: 'tg-input',
                      style: { flex: 1, minWidth: 120 },
                      placeholder: 'e.g. mcp__rea__ or ops_ (space separated)',
                      value: (family.patterns ?? []).join(' '),
                      onChange: (event) => setPatterns(family, event.target.value),
                    }),
                  ),
                  h(
                    'div',
                    { className: 'tg-row', style: { gap: 6 } },
                    family.tools.length
                      ? family.tools.map((tool) => chip(tool))
                      : h('span', { className: 'tg-dim' }, 'No explicitly assigned tools.'),
                    ...state.all
                      .filter((tool) => !family.tools.includes(tool) && (family.patterns ?? []).some((p) => tool.startsWith(p)))
                      .map((tool) => h('span', { key: `p:${tool}`, className: 'tg-pill' }, `${tool} · prefix`)),
                  ),
                )
              : null,
          )
        }),

        h(
          'div',
          { className: 'tg-card', style: { background: 'transparent' } },
          h(
            'div',
            { className: 'tg-row', style: { gap: 6 } },
            h('strong', { className: 'tg-grow' }, 'New family'),
            h('input', {
              className: 'tg-input',
              style: { width: 92 },
              placeholder: 'id',
              value: newId,
              onChange: (event) => setNewId(event.target.value),
            }),
            h('input', {
              className: 'tg-input',
              style: { width: 104 },
              placeholder: 'Name',
              value: newLabel,
              onChange: (event) => setNewLabel(event.target.value),
            }),
            h('button', { type: 'button', className: 'tg-btn', onClick: addFamily }, 'Add'),
          ),
          h('div', { className: 'tg-dim' }, 'Ids use lowercase letters/digits/-/_ only. Afterwards move tools in here, or add prefixes so they join automatically; the model can use gate_family too.'),
        ),

        h(
          'div',
          { className: 'tg-card', style: { background: 'transparent' } },
          h('div', { className: 'tg-row' }, h('strong', null, 'Unassigned (always resident)'), h('span', { className: 'tg-dim' }, `${unassigned.length} tools`)),
          h(
            'div',
            { className: 'tg-row', style: { gap: 6 } },
            unassigned.length ? unassigned.map((tool) => chip(tool)) : h('span', { className: 'tg-dim' }, 'Every tool is assigned.'),
          ),
        ),

        error ? h('p', { className: 'tg-err' }, error) : null,
        h('p', { className: 'tg-dim' }, `Partition file: ${state.configPath}`),

        h(
          'div',
          { className: 'tg-bar' },
          h('button', { type: 'button', className: 'tg-btn', disabled: busy !== '', onClick: () => void reload() }, 'Refresh'),
          h('button', { type: 'button', className: 'tg-btn', disabled: busy !== '', onClick: () => void reset() }, 'Defaults'),
          h(
            'button',
            { type: 'button', className: 'tg-primary', disabled: busy !== '' || !dirty, onClick: () => void save() },
            busy === 'save' ? 'Saving…' : dirty ? 'Save' : 'Saved',
          ),
        ),
      )
    }

    function Glyph() {
      return h(
        'svg',
        { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M4 7.5h16M4 12h16M4 16.5h9', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('circle', { cx: 18.5, cy: 16.5, r: 2.6, stroke: 'currentColor', strokeWidth: 1.8 }),
      )
    }

    function Panel() {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [toast, setToast] = useState(null)

      const load = useCallback(async () => {
        try {
          const next = await api('/state')
          setData(next)
          setError('')
        } catch (problem) {
          setError(problem.message)
        }
      }, [])

      useEffect(() => {
        void load()
      }, [load])

      const note = useCallback((text, kind) => {
        setToast({ text, kind })
        window.setTimeout(() => setToast(null), 6000)
      }, [])

      return h(
        'div',
        { className: 'tg-page' },
        h('style', null, CSS),
        toast ? h('div', { className: toast.kind === 'ok' ? 'tg-ok' : 'tg-err' }, toast.text) : null,
        error ? h('div', { className: 'tg-err' }, `Load failed: ${error}`) : null,
        h(GateTab, { state: data?.gate, reload: load, note }),
      )
    }

    return {
      name: 'tools-group',
      inject: ['slots'],
      apply(ctx) {
        try {
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              { name: 'sidebar.panellist', id: 'tools-group', order: 28, label: 'Tools Group', inject: () => ({}) },
              Glyph,
            ),
          )
          ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'tools-group', inject: () => ({}) }, Panel))
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register({ name: 'settings.section', id: 'tools-group', order: 250, label: () => 'Tools Group' }, Panel),
          )
        } catch (problem) {
          console.error('[tools-group] panel registration failed', problem)
        }
      },
    }
  },
})
