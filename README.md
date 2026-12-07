# Tools Group

**On-demand tool families for [DeepSeek Harness](https://github.com/deepseek-ai).**
Hide the heavy half of your tool table behind one tiny label tool per family, pull a family out only when the task needs it, and keep the prompt small.

---

## Why this exists

An agent host sends the whole tool schema on every single request. Once a harness accumulates plugins — videos, sound, voice, QQ, remote machines, scheduled jobs, office documents, reverse engineering, Blender, canvas — the tool table becomes the dominant fixed cost of every turn:

- **It is paid every turn.** Tool definitions are not cached away by "I probably won't use this today"; they are re-sent because the model must know they exist.
- **It crowds out the task.** A few hundred tool descriptions are tens of thousands of tokens sitting in front of your actual request, competing with the conversation for attention.
- **It grows by accident.** Every plugin you install adds tools. Nobody remembers to prune, and pruning by uninstalling is a bad trade: you lose the capability, not just the tokens.
- **It lies about capability.** Removing tools makes the model believe it cannot do things. Hiding them behind a loader keeps the capability discoverable while keeping the schema out of the prompt.

Tools Group takes the third option: **the tool stays installed, but its schema is not in the list until someone asks for it.** One family costs one small label tool while it is closed, and the full set of definitions appears the moment that label is called.

Measured on a real profile: 471 registered tool names — ~400 of them heavy, plugin-provided definitions. After grouping, the model sees **74 resident tools** and one `load_*` label per family; the hidden 142 live definitions (~110 KB of schema) stop being re-sent every turn.

---

## What it does

### 1. Families instead of one flat list

A **family** is a named group of tools (`video`, `qq`, `rea`, `blender`, …). Every enabled family gets exactly one label tool:

```
load_<family>
```

Calling it lifts that family's mask **for that agent**, and the family's tools appear in the tool list on the next step. A label is idempotent: calling it once is enough, calling it again is harmless, and the family stays loaded for the rest of the session.

### 2. Resident means resident

A family can be switched to **resident** (`enabled: false`). Its tools are never masked: they are simply part of the normal tool table, and it gets no label. This is how you keep the handful of tools you always use (`bash`, file editing, web search) while everything else waits behind a label.

Individual tools can also be assigned to `resident` directly, without living in any family.

### 3. Prefix rules, so new tools land in the right family

Each family can carry `patterns`: a list of name prefixes. A tool whose name starts with a pattern belongs to that family automatically.

```
family "rea"     patterns: ["mcp__rea__"]        → all 255 mcp__rea__* tools
family "blender" patterns: ["blender_", "mcp__blender-mcp__"]
family "screen"  patterns: ["computer_", "app_"]
```

Install a plugin that ships `mcp__rea__inspect_x`, and it is hidden from the first turn — no panel visit, no config edit.

### 4. The model can manage its own partitions

Two small tools are always visible:

| Tool | Purpose |
| --- | --- |
| `gate_status` | Current state: tools per family, what is loaded, how many are hidden, which names are unassigned. |
| `gate_family` | `create` / `delete` / `rename` / `enable` / `disable` / `assign` / `unassign` / `pattern` / `reset` / `list`. |

So "put these five tools into a new family called `docs` and make `read_file` resident" is a single tool call, not a config file edit. Changes apply immediately: masks are recomputed for the running session, and the system-prompt text (which lists the available `load_*` labels) is generated from live config, so it updates with the partitions.

### 5. A panel for the same job, by hand

The plugin registers a **Tools Group** entry in the sidebar and a section in settings:

- each family: on/off, rename, delete, its size, its tools, its prefixes;
- every tool chip has a dropdown to move it into another family or back to resident;
- an "Unassigned (always resident)" bucket, so nothing is invisible;
- New family (id + name), Save, Defaults, Refresh.

The panel talks to the host over `/api/tools-group/*`, computed live, and saved partitions apply on the next request with no restart.

---

## How it works

The host exposes a scoped restriction API (`agent.ctx.tools.restrict({ deny })`) and a tool registry (`tools.definitions`, `tools.register`). Tools Group keeps, per agent:

- `names` — the full tool list as it was **before** masking (this is the one invariant that matters: compute `deny` against the unmasked list, or it collapses to zero);
- `loaded` — the set of family ids this agent has opened;
- `handles` — one restriction handle per masked tool name.

`deny` is recomputed from the families on every attach, load, and config change.

Two implementation details are load-bearing:

**Restrict one name at a time.** The host only accepts `restrict` for **global-layer** tool names. Tools registered by a preset (agent-layer, e.g. `ops_*`, `bash`) are not in the allow list, and a batch containing one unknown name is rejected **as a whole** — which used to leave 100+ tools resident and multiply the tool table. Submitting per name means everything maskable gets masked, and the rest stays put with a single log line.

**Lift every mask on unload.** If the plugin is disabled while masks are active, we release each handle before unregistering. Otherwise tools stay hidden with no owner and no UI to bring them back.

Config lives in `~/.dsh/tools-group.json`:

```json
{
  "version": 1,
  "enabled": true,
  "seeded": true,
  "families": [
    { "id": "video", "label": "Videos", "enabled": true,
      "tools": ["video_probe", "video_storyboard"], "patterns": ["video_"] }
  ],
  "observed": { "video_probe": 2290 }
}
```

`observed` records each tool's serialized schema size, which is what the panel's KB/token figures are computed from.

---

## Install

Inside a DeepSeek Harness profile:

```bash
# link or copy this package into the profile's node_modules,
# then add it to the profile bundle list
plugin_manager install_bundle dsh-tools-group
```

or, for local development, add the directory to the profile's `dependencies` and bundles list and restart the host. The plugin has no runtime dependencies.

Requirements: Node `^22.19.0 || >=24.0.0`, a host with the `tools` and `systemPrompt` services (any current DeepSeek Harness build).

---

## Usage

1. Open **Tools Group** in the sidebar.
2. Move the tools you use constantly into *Resident* (or leave them unassigned — unassigned is always resident).
3. Group the rest and give each family a prefix if it has one.
4. Save. The model now sees a small table plus one `load_*` per family.

In conversation, the model does the obvious thing:

```
model → load_qq
        (family "QQ" appears on the next step)
model → qq_get_group_messages …
```

You can also ask it directly: *"group the reverse-engineering tools into one family and keep file reading resident."*

---

## Files

```
index.js            plugin entry: installs the gate, serves /api/tools-group/*
lib/gate.js         the engine: partitions, masks, label tools, gate_status, gate_family
client.js           the panel (sidebar + settings section)
cordis.patch.yml    bundle patch (disables the older dsh-tool-gate)
docs/DETAIL.md      longer notes: invariants, failure modes, config shape
test/               offline smoke tests (fake host ctx, no model required)
```

## Limits

- Only **global-layer** tools can be masked. Preset/agent-layer tools (`ops_*`, `bash`, …) stay resident by design; the plugin logs them once instead of pretending.
- Masking is **per agent**; subagents each get their own `loaded` set.
- The panel needs the host's `webServer` service. Without it, masks and label tools still work; only the UI is missing.
- The label tools (`load_*`, `gate_status`, `gate_family`) themselves stay resident — they are the entry point and cost very little.

## Tests

```bash
node test/gate-smoke.mjs     # masks, labels, family CRUD, prefixes, live prompt text
node test/client-smoke.mjs   # panel renders with a fake slot registry
```

Both run against fake host objects; no harness, network, or model call is involved.

## License

MIT — see `LICENSE`.
