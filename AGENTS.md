# NetTune — Agent Skill Assignments

**Repository:** [https://github.com/Lcxiv/NetTune](https://github.com/Lcxiv/NetTune)

This file maps each area of the codebase to the skill agents that should be loaded
when working in that area. Reference `nettune_manual_guide.md` for full technical details.

---

## How to Use

When starting a new session on NetTune, identify what area you are working in from
the table below and load the listed skill(s) before making changes.

---

## Area → Skill Assignments

| Area | Files | Load Skill(s) |
|------|-------|---------------|
| PowerShell backend (actions, JSON output, registry) | `net-tune.ps1` | `backend-patterns` |
| Electron main process (IPC, PS runner, regedit) | `main.js` | `backend-patterns`, `security-review` |
| IPC bridge | `preload.js` | `coding-standards` |
| Renderer logic (tabs, presets, apply flow) | `app.js` | `frontend-patterns`, `coding-standards` |
| Auto-Optimizer engine | `app.js` (startOptimizer section) | `backend-patterns`, `frontend-patterns` |
| UI structure / DOM | `index.html` | `frontend-patterns` |
| Styling / theme / components | `styles.css` | `frontend-patterns` |
| New features or refactors | any | `coding-standards` |
| Bug fixing / validation | any | `tdd-workflow` |
| Auth, elevation, registry access | `main.js`, `net-tune.ps1` | `security-review` |

---

## Agent 1 — PowerShell Backend

**Skill:** `backend-patterns`
**File:** `app/scripts/net-tune.ps1`

Handles all NIC operations. Any time you add, modify, or fix a PS1 action:
- Output must follow the `Send-Result` JSON contract: `{ ok, action, nic, results[], errors[], timestamp }`
- Use `Write-Log` for all side effects
- New settings categories must be added to `Get-InterfaceRegistrySettings` or `Get-SystemRegistrySettings`
- New actions must be registered in the `switch ($Action)` dispatcher at the bottom
- `$PresetDefinitions` must stay in sync with `PRESETS` in `app.js` (see sync note in both files)
- Always add a `rawValue` field to any new registry getter (same contract as `Get-SystemRegistrySettings`)

---

## Agent 2 — Electron Main Process

**Skills:** `backend-patterns`, `security-review`
**File:** `app/main.js`

Manages the bridge between Node and PowerShell. Key rules:
- Every new IPC channel requires a matching entry in `preload.js` AND `window.netTune` documentation
- Admin gate: Apply/Restore/SetSingleSetting/ApplyPreset must check `isAdmin` before running
- `runPowerShell` parses the **last** valid JSON line from stdout — ApplyPreset emits 2 JSON objects (backup first)
- Backup path must use `process.env.ProgramData` to match PS1's `$env:ProgramData`
- The regedit jump flow: kill → set LastKey → 200ms delay → launch (order matters)

---

## Agent 3 — IPC Bridge

**Skill:** `coding-standards`
**File:** `app/preload.js`

No business logic here. Rules:
- One `ipcRenderer.invoke` call per method, no transforms
- Every new IPC channel in `main.js` needs a corresponding entry here
- Keep the file header updated with the complete method list

---

## Agent 4 — Renderer / UI

**Skills:** `frontend-patterns`, `coding-standards`
**File:** `app/renderer/app.js`, `app/renderer/index.html`, `app/renderer/styles.css`

The entire UI is a single IIFE — no module system. Key rules:
- New settings categories need: a render function, a dirty key prefix, and an edit control wired via `wireEditControls()`
- Dirty settings format: `{ category, name, originalValue, newValue }` keyed as `` `${cat}:${name}` ``
- Preset staging does NOT call PS1 — it only populates `dirtySettings`. The Apply button calls `setSingleSetting()` per entry
- New tab: add button in `index.html`, case in `renderCurrentTab()`, and a `renderXxxTable()` function
- TOOLTIPS: add an entry for any new setting displayed. Avoid duplicate keys
- PRESETS: if you change values, update PS1 `$PresetDefinitions` too (and document any intentional drift)
- CSS tokens are in `:root` — use `var(--token)` everywhere, never hard-code colors

---

## Agent 5 — Network Analyzer Engine

**Skills:** `backend-patterns`, `frontend-patterns`
**File:** `app/renderer/app.js` — `startOptimizer()` and `az*` helper functions

The analyzer uses a "Signal Probe" 3-zone UI (progress dots, comparison module, timeline feed) with grouped testing. Key rules:
- Settings organized into 4 priority groups: TCP Stack, System Throttle, TCP Offload, NIC Adapter
- Groups are batch-applied and benchmarked once; individual fallback if group doesn't improve
- Phase 2 (NIC Adapter) settings bounce the adapter — use `showPhase2Modal()` for confirmation
- **Already-set testing**: settings at target get a reverse-probe benchmark to confirm optimality (always reverts to target)
- `waitForNetwork()` polls `getLinkStatus()` for physical hardware disconnects, then does 2-ping validation
- `azSetMeasured(ms, delta, isProbe)` — `isProbe` flag flips delta colors for probe-inverse scenarios
- State persistence: `analyzerTimeline[]` + `analyzerSummaryHtml` survive tab switches, cleared on new analysis
- `optimizerChangedSettings` Set tracks kept settings → highlights them in Manual tab with `row-optimizer-changed` CSS
- After a revert, check `revertRes.ok` and log if it failed
- Benchmark score formula: `avg + jitter×2 + packetLoss×50` (lower = better)
- `resolveTestValue()` does fuzzy matching on validValues — always pass an array of aliases as `targets`
- UI helpers: `azShowActive()`, `azUpdateProgress()`, `azSetModule()`, `azSetMeasured()`, `azAddTimelineRow()`
- Timeline row types: `kept` (green), `reverted` (red), `confirmed` (cyan), `skip` (gray)

---

## Agent 6 — QA / Validation

**Skill:** `tdd-workflow`

When validating changes, use these verification steps:

### Manual Smoke Tests
```powershell
# 1. Verify ListNics
powershell -NoProfile -ExecutionPolicy Bypass -File net-tune.ps1 -Action ListNics

# 2. Verify GetAllSettings for your ethernet adapter
powershell -NoProfile -ExecutionPolicy Bypass -File net-tune.ps1 -Action GetAllSettings -NicName "Ethernet"

# 3. Verify Backup (creates CSV + JSON)
powershell -NoProfile -ExecutionPolicy Bypass -File net-tune.ps1 -Action Backup -NicName "Ethernet"

# 4. Verify Benchmark
powershell -NoProfile -ExecutionPolicy Bypass -File net-tune.ps1 -Action Benchmark -BenchmarkTarget "1.1.1.1" -PingCount 10

# 5. Check backup files exist
dir "$env:ProgramData\NetTune\backups"
```

### High-Risk Areas (always test these after changes)
| Area | Risk | Verification |
|------|------|-------------|
| `Invoke-SetSingleSetting` NIC branch | Wrong display value crashes the Set cmdlet | Check `ValidDisplayValues` match |
| `Invoke-ApplyPreset` adapter bounce | Adapter may not come back | Run `Get-NetAdapter` after |
| `Invoke-Restore` latest backup | Wrong CSV columns break restore | Inspect CSV headers |
| Optimizer revert path | Failed revert leaves NIC in test state | Confirm `revertRes.ok` logged |
| `getBackupPath` in main.js | Path mismatch with PS1 | Both must use `ProgramData` |

---

## Shared Principles

- Always backup before applying any changes
- Never hide failures — surface them in logs and UI with the exact error
- Prefer `Get-NetAdapterAdvancedProperty` / `Set-NetAdapterAdvancedProperty` over direct registry edits for NIC settings
- New IPC channels need entries in: `main.js` (handler) + `preload.js` (bridge) + file header comments in both
- When done with a feature or fix, update `nettune_manual_guide.md` in the affected sections
- Avoid Oxford commas