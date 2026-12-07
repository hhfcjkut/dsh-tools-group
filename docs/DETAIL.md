# Tools Group — details

Notes that do not fit in the README: what the host actually allows, the two invariants
that were learned the hard way, the config shape, and the failure modes worth knowing.

## 1. What the host gives us

| Host surface | Used for |
| --- | --- |
| `ctx.get('tools')` | `definitions(agent)`, `definitions()`, `register(definition)` |
| `agent.ctx.tools.restrict({ deny })` | masking one tool name; returns a disposer |
| `ctx.get('systemPrompt').section({ name, order, text })` | the `load_*` hint block; `text` may be a function |
| `ctx.on('agent/created' / 'agent/disposed')` | attaching / collecting per-agent state |
| `webServer.register({ kind: 'prefix', path, handler })` | the panel's JSON bridge |

Everything else is plain Node: `fs`, `path`, `os`.

## 2. Per-agent state

```js
{ names, sizes, loaded:Set, handles:[], masked:[], unsupported:Set }
```

- `names` — the tool list **before** masking. Recorded once on attach. If `deny` is
  computed against the masked list, it is always empty and nothing is ever hidden.
- `loaded` — family ids this agent opened. Survives config edits; ids that no longer
  exist are dropped on reconfigure.
- `handles` — one restriction handle per masked name. Released and re-applied on every
  change; nothing is ever stacked.
- `unsupported` — names the host refused to restrict. Logged once, kept resident.

## 3. Why one name at a time

`tools.restrict()` validates names against `restrictableNames`, which only contains
**global-layer** tools. Tools registered by a preset live in the agent's own layer, so
they are "unknown" here. One unknown name in a batch throws for the whole batch.

Measured consequence of the naive implementation: a single preset tool in the deny set
caused ~100 tools that should have been hidden to stay resident, multiplying the tool
table. The current code submits name by name; a rejected name is skipped with one log
line (`these tools are not in the global layer…`).

## 4. Why the prompt uses a function

`systemPrompt.section({ text })` resolves `text` per assembly when it is a function, so
the label list follows the live config. A plain string would only be right until the
first family is created or deleted.

## 5. Config shape

`~/.dsh/tools-group.json`

```json
{
  "version": 1,
  "enabled": true,
  "seeded": false,
  "families": [
    {
      "id": "video",
      "label": "Videos",
      "enabled": true,
      "tools": ["video_probe", "video_storyboard"],
      "patterns": ["video_"]
    }
  ],
  "observed": { "video_probe": 2290 }
}
```

Rules enforced by `normalize()`:

- `id`: `/^[a-z0-9][a-z0-9_-]{0,19}$/`, unique; a family with a bad id is dropped.
- One tool belongs to at most one family (first wins).
- `patterns`: prefixes; explicit `[]` means "no prefix matching for this family".
  A family written by an older version without the field inherits its seed prefixes once.
- `enabled: false` on a family means **resident**: it gets no label tool and its tools
  are never masked.
- Empty families are kept but get no label tool (unless they have patterns).

`observed` is a size cache: `JSON.stringify(definition).length` per tool name. It is
what the panel's KB / token estimate is based on, and it fills in as agents attach.

## 6. Lifecycle

```
plugin apply
  → read config (or migrate tool-gate.json)
  → register label tools (one per non-empty, enabled family)
  → register gate_status / gate_family
  → add the prompt section (function text)
  → attach every existing agent

agent/created  → attach: snapshot names, observe sizes, apply mask
load_<family>  → loaded.add(id), recompute mask
gate_family    → mutate config, save, reconfigure (re-register labels, re-mask all agents)
plugin unload  → collect every agent (release handles), unregister labels
```

Saving is serialized through one promise chain and written via a `.tmp` file + rename,
so a crash mid-write cannot truncate the config.

## 7. Failure modes

| Symptom | Cause |
| --- | --- |
| Nothing is hidden | `entry.names` is empty (host not ready) or every deny name was rejected as non-global |
| `load_x` exists but tools do not appear | the host rejected the individual restrictions; check the log |
| Tools hidden with no label to bring them back | plugin unloaded without releasing handles (fixed: `ctx.effect` cleanup) |
| Panel empty, tools fine | `webServer` service missing; the bridge logs one line |
| Family edits do not show in the prompt | prompt section registered with a string instead of a function |

## 8. Deliberate non-goals

- No per-turn token accounting; only the static size of hidden definitions.
- No automatic grouping by plugin; the seed + prefix rules are a starting point, not a
  classifier.
- No masking of preset/agent-layer tools — the host does not allow it, and pretending
  otherwise would silently do nothing.
