# NetTune — Developer Reference Manual

> A structured retrieval guide for building, debugging and iterating on the NetTune Electron + PowerShell NIC optimizer.

---

## Table of Contents

| # | Section | Agent Skill |
|---|---------|-------------|
| 1 | [Architecture Overview](#1-architecture-overview) | `backend-patterns` |
| 2 | [PowerShell Worker — `net-tune.ps1`](#2-powershell-worker) | `backend-patterns` |
| 3 | [Electron Main Process — `main.js`](#3-electron-main-process) | `backend-patterns`, `security-review` |
| 4 | [IPC Bridge — `preload.js`](#4-ipc-bridge) | `coding-standards` |
| 5 | [Renderer / UI — `app.js`](#5-renderer--ui) | `frontend-patterns`, `coding-standards` |
| 6 | [Presets & Recommended Values](#6-presets--recommended-values) | `frontend-patterns` |
| 7 | [Auto-Optimizer Engine](#7-auto-optimizer-engine) | `backend-patterns`, `frontend-patterns` |
| 8 | [Settings Taxonomy & Tooltips](#8-settings-taxonomy--tooltips) | _domain knowledge_ |
| 9 | [Styling & Theme — `styles.css`](#9-styling--theme) | `frontend-patterns` |
| 10 | [Build, Run & Deploy](#10-build-run--deploy) | `coding-standards` |
| 11 | [Known Issues & Past Bugs](#11-known-issues--past-bugs) | `tdd-workflow` |
| 12 | [Phase 1 Recommendations](#12-phase-1-recommendations) | _all_ |

---

## 1. Architecture Overview

**Skill:** `backend-patterns`

```
┌─────────────────────────────────────────────────┐
│  Electron (main.js)                             │
│  ├─ checkAdmin()        — net session detection │
│  ├─ runPowerShell()     — spawns powershell.exe │
│  ├─ registerIpcHandlers — 14 IPC channels       │
│  └─ createWindow()      — BrowserWindow setup   │
├─────────────────────────────────────────────────┤
│  preload.js  (context bridge)                   │
│  ├─ window.netTune.*    — 13 exposed methods    │
│  └─ onLog / removeLogListener — event stream    │
├─────────────────────────────────────────────────┤
│  Renderer (app.js + index.html + styles.css)    │
│  ├─ 5 tab views: nic, netsh, registry, power,  │
│  │               optimizer                      │
│  ├─ Preset system (Gaming / Streaming / Default)│
│  ├─ Dirty settings + floating Apply Bar         │
│  └─ Auto-Optimizer with benchmark engine        │
├─────────────────────────────────────────────────┤
│  PowerShell Worker (net-tune.ps1)               │
│  └─ 11 actions, JSON I/O, file-based logging    │
└─────────────────────────────────────────────────┘
```

### File Map

| File | Lines | Purpose |
|------|-------|---------|
| [main.js](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/main.js) | 395 | Electron main process: admin check, PS runner, IPC, window |
| [preload.js](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/preload.js) | 37 | Context bridge exposing `window.netTune` |
| [app.js](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/renderer/app.js) | ~2500 | All renderer logic: tabs, presets, optimizer, edits, export/import |
| [index.html](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/renderer/index.html) | 235 | DOM skeleton: header, controls, tabs, panels, apply bar |
| [styles.css](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/renderer/styles.css) | 1477 | Premium dark theme with glass panels |
| [net-tune.ps1](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/scripts/net-tune.ps1) | 1070 | PowerShell worker: all backend actions |

### Data Flow

```
User click → app.js → window.netTune.X() → ipcRenderer.invoke()
  → main.js ipcMain.handle() → runPowerShell(action, nic, args)
    → powershell.exe -File net-tune.ps1 -Action X -NicName Y
      → JSON stdout → last JSON object parsed → resolve(result)
        → app.js renders result
```

---

## 2. PowerShell Worker

**Skill:** `backend-patterns`  
**File:** [net-tune.ps1](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/scripts/net-tune.ps1)

### Parameters

| Parameter | Type | Required | Notes |
|-----------|------|----------|-------|
| `-Action` | string | ✅ | One of 11 validated actions |
| `-NicName` | string | per-action | Adapter name (e.g. "Ethernet") |
| `-PresetName` | string | for ApplyPreset | Gaming, Streaming, Default |
| `-SettingCategory` | string | for SetSingleSetting | nic/netsh/registry-interface/registry-system/power |
| `-SettingName` | string | for SetSingleSetting | Display name or registry key |
| `-SettingValue` | string | for SetSingleSetting | Target value |
| `-BenchmarkTarget` | string | for Benchmark | IP to ping (default `1.1.1.1`) |
| `-PingCount` | int | for Benchmark | Number of pings (default `30`) |

### Actions Summary

| Action | Requires NIC | Requires Admin | Bounces Adapter | Description |
|--------|:---:|:---:|:---:|-------------|
| `ListNics` | ❌ | ❌ | ❌ | Returns all adapters with name/GUID/status/speed |
| `Show` | ✅ | ❌ | ❌ | Returns NIC advanced properties (display values + valid values) |
| `GetAllSettings` | ✅ | ❌ | ❌ | **Mega-fetch**: NIC + netsh + registry + power in one call |
| `GetPresets` | ❌ | ❌ | ❌ | Returns preset names and labels |
| `Backup` | ✅ | ❌ | ❌ | Exports NIC props to CSV at `%ProgramData%\NetTune\backups\` |
| `Preview` | ✅ | ❌ | ❌ | Diffs current NIC values vs Gaming preset |
| `Apply` | ✅ | ✅ | ✅ | Alias for `ApplyPreset -PresetName Gaming` |
| `ApplyPreset` | ✅ | ✅ | ✅ | Applies full preset: NIC + netsh + registry + power, bounces |
| `Restore` | ✅ | ✅ | ✅ | Imports latest CSV backup, reverts NIC props, bounces |
| `SetSingleSetting` | ✅ | ✅ | varies | Changes one setting in any category |
| `Benchmark` | ❌ | ❌ | ❌ | Pings target, calculates avg/min/max/jitter/loss/score |

### JSON Output Contract

Every action returns:
```json
{
  "ok": true,
  "action": "ActionName",
  "nic": "Ethernet",
  "results": [ ... ],
  "errors": [],
  "timestamp": "ISO-8601"
}
```
Extra fields by action: `backupPath`, `guid`, `nicDriverRegPath`, `benchmark`, `preset`.

### Key Functions

| Function | Lines | Purpose |
|----------|-------|---------|
| `Get-AdapterInterfaceGuid` | 230-248 | Looks up adapter GUID (Get-NetAdapter → WMI fallback) |
| `Get-TcpGlobalSettings` | 252-296 | Parses `netsh int tcp show global` into key-value objects |
| `Set-TcpGlobalSetting` | 298-315 | Runs `netsh int tcp set global key=value` |
| `Get-InterfaceRegistrySettings` | 319-345 | Reads TcpNoDelay/TcpAckFrequency/TcpDelAckTicks per GUID |
| `Get-SystemRegistrySettings` | 347-393 | Reads 15 system-wide registry keys (MMCSS, TCP params) |
| `Set-RegistryValue` | 395-414 | Generic DWORD set/remove at any path |
| `Get-AdapterPowerSettings` | 418-444 | WMI `MSPower_DeviceEnable` to check NIC power policy |
| `Invoke-SetSingleSetting` | 568-708 | **The most complex function** — has fuzzy/synonym matching for NIC valid display values |

### Value Matching in SetSingleSetting (NIC)

1. **Known mappings** — e.g. "Jumbo Packet" → "Disabled" actually means "1514"
2. **Synonym matching** — Disabled↔Off, Enabled↔On
3. **Partial match** — case-insensitive substring search on `ValidDisplayValues`

### Benchmark Score Formula

```
score = avgLatency + (jitter × 2) + (packetLoss × 50)
```
Lower is better. Warm-up pings (3) are discarded before the real batch.

---

## 3. Electron Main Process

**Skill:** `backend-patterns`, `security-review`  
**File:** [main.js](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/main.js)

### Admin Detection

```javascript
function checkAdmin() {
  execSync('net session', { stdio: 'ignore' }); // throws if non-admin
}
```
Result cached in global `isAdmin`. Apply/Restore/SetSingleSetting/ApplyPreset all gate on this.

### PowerShell Runner — `runPowerShell(action, nic, extraArgs)`

- Spawns `powershell.exe` with `-NoProfile -ExecutionPolicy Bypass -File`
- `windowsHide: true` to suppress PS window
- Parses **last valid JSON line** from stdout (handles ApplyPreset emitting backup JSON first)
- Falls back to structured error object with raw stdout/stderr

### IPC Handlers (14 channels)

| Channel | Handler Logic |
|---------|---------------|
| `net:isAdmin` | Returns cached boolean |
| `net:listNics` | `runPowerShell('ListNics')` |
| `net:show` | `runPowerShell('Show', nic)` |
| `net:backup` | `runPowerShell('Backup', nic)` |
| `net:preview` | `runPowerShell('Preview', nic)` + AutoNegotiation mapping |
| `net:apply` | Admin gate → confirmation dialog → `runPowerShell('Apply', nic)` |
| `net:restore` | Admin gate → confirmation dialog → `runPowerShell('Restore', nic)` |
| `net:getAllSettings` | `runPowerShell('GetAllSettings', nic)` |
| `net:getPresets` | `runPowerShell('GetPresets')` |
| `net:applyPreset` | Admin gate → confirmation dialog → `runPowerShell('ApplyPreset')` |
| `net:setSingleSetting` | Admin gate → `runPowerShell('SetSingleSetting')` with category/name/value |
| `net:benchmark` | `runPowerShell('Benchmark', '', {target, pings})` |
| `net:openInRegedit` | Kills regedit → sets LastKey → relaunches `regedit.exe` |
| `net:openFolder` | `shell.openPath(folderPath)` |
| `net:getBackupPath` | Returns `%APPDATA%\NetTune\backups` |
| `net:restartComputer` | Confirmation dialog → `shutdown /r /t 5` |
| `net:exportSettings` | Save dialog → write `.nettune` JSON to disk |
| `net:importSettings` | Open dialog → read + validate `.nettune` JSON |

### Regedit Jump Implementation (L285-318)

1. Normalize path: `HKLM:\` → `Computer\HKEY_LOCAL_MACHINE\`
2. Kill existing `regedit.exe`
3. Write LastKey to `HKCU\Software\Microsoft\Windows\CurrentVersion\Applets\Regedit`
4. 200ms delay for flush
5. Launch `regedit.exe` non-blocking

### Window Config

- Size: 1100×800 (min 900×650)
- Background: `#0a0e17`
- Context isolation: enabled
- Node integration: disabled
- Menu bar: hidden
- DevTools: only with `--dev` flag

---

## 4. IPC Bridge

**Skill:** `coding-standards`  
**File:** [preload.js](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/preload.js)

Exposes `window.netTune` via `contextBridge.exposeInMainWorld`:

| Method | Signature | Maps To |
|--------|-----------|---------|
| `listNics()` | `() → Promise` | `net:listNics` |
| `show(nic)` | `(string) → Promise` | `net:show` |
| `backup(nic)` | `(string) → Promise` | `net:backup` |
| `preview(nic, opts)` | `(string, object) → Promise` | `net:preview` |
| `apply(nic, opts)` | `(string, object) → Promise` | `net:apply` |
| `restore(nic)` | `(string) → Promise` | `net:restore` |
| `getAllSettings(nic)` | `(string) → Promise` | `net:getAllSettings` |
| `getPresets()` | `() → Promise` | `net:getPresets` |
| `applyPreset(nic, name)` | `(string, string) → Promise` | `net:applyPreset` |
| `setSingleSetting(nic,cat,name,val)` | `(s,s,s,s) → Promise` | `net:setSingleSetting` |
| `benchmark(target, pings)` | `(string, int) → Promise` | `net:benchmark` |
| `openInRegedit(path)` | `(string) → Promise` | `net:openInRegedit` |
| `openFolder(path)` | `(string) → Promise` | `net:openFolder` |
| `getBackupPath()` | `() → Promise` | `net:getBackupPath` |
| `restartComputer()` | `() → Promise` | `net:restartComputer` |
| `exportSettings(payload)` | `(object) → Promise` | `net:exportSettings` |
| `importSettings()` | `() → Promise` | `net:importSettings` |
| `isAdmin()` | `() → Promise<bool>` | `net:isAdmin` |
| `onLog(callback)` | `(fn) → void` | Subscribes to `net:log` events |
| `removeLogListener()` | `() → void` | Removes all `net:log` listeners |

---

## 5. Renderer / UI

**Skill:** `frontend-patterns`, `coding-standards`  
**File:** [app.js](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/renderer/app.js)

### IIFE Structure

Everything lives inside `(function() { 'use strict'; ... })()` — no module system.

### State Variables

| Variable | Type | Purpose |
|----------|------|---------|
| `isAdmin` | bool | Cached admin status |
| `busy` | bool | Disables buttons during operations |
| `currentNic` | string | Selected adapter name |
| `currentGuid` | string | Selected adapter's interface GUID |
| `nicDriverRegPath` | string | Registry path to NIC driver class key |
| `activeTab` | string | Current tab: nic/netsh/registry/power/optimizer |
| `allSettings` | object | Settings keyed by category (5 arrays) |
| `dirtySettings` | object | Pending changes `{category:name → {cat, name, old, new}}` |
| `activePresetName` | string|null | If a preset was clicked but not yet applied |

### Tab System

```
Tabs: NIC Properties | TCP/IP Tweaks | Registry & System | Power | Auto-Optimize
```

Each tab renders its own table via dedicated functions:
- `renderNicTable()` — NIC advanced properties with dropdown edits
- `renderNetshTable()` — netsh settings with dropdown/text edits
- `renderRegistryTable()` — combined interface + system registry with text edits
- `renderPowerTable()` — power management with Enabled/Disabled dropdown
- `renderOptimizerTab()` — auto-optimizer UI with benchmark controls

### Edit Controls Flow

1. User changes a `<select>` or `<input>` → `onSettingChange(el)`
2. Change tracked in `dirtySettings` dict
3. Floating Apply Bar appears with count + popup listing
4. "Apply Changes" → `applyDirtyChanges()`:
   - Auto-backup
   - Loop through dirty settings, call `setSingleSetting()` for each
   - Wait for NIC adapter settle (3s) if NIC changes occurred
   - Show results summary with success/fail stats

### Preset Flow

1. User clicks preset pill → `onPresetClick(presetName)`
2. Compares preset values to current `allSettings`
3. Stages all differences into `dirtySettings` (doesn't apply yet)
4. User reviews via Apply Bar popup
5. "Apply Changes" button applies staged changes one-by-one

### Key Rendering Helpers

| Function | Purpose |
|----------|---------|
| `tooltipIcon(name)` | Returns `<span>` with info SVG + tooltip bubble |
| `recBadge(category, name)` | Star badge showing recommended value |
| `regeditIcon(regPath)` | External-link button to open Regedit at path |
| `getCommandString(cat, name, val)` | Generates the PS command preview string |
| `getNetshValidValues(key)` | Hard-coded dropdown options for netsh settings |
| `renderDropdown(...)` | `<select>` with recommended option marked |
| `renderTextInput(...)` | `<input>` with recommended placeholder |
| `buildExportPayload()` | Serializes `allSettings` into `.nettune` JSON format |
| `onExportSettings()` | Triggers Save dialog and writes `.nettune` file |
| `onImportSettings()` | Opens file, diffs imported vs live settings, stages into `dirtySettings` |

---

## 6. Presets & Recommended Values

**Skill:** `frontend-patterns`

### Three Preset Profiles

| Preset | Goal | Key NIC Differences |
|--------|------|---------------------|
| **Gaming** | Minimize latency | All offloads disabled, interrupt mod off, buffers at 2048 |
| **Streaming** | Maximize throughput | Offloads enabled, jumbo frames 9014, interrupt mod adaptive |
| **Default** | Windows factory | All defaults restored, registry keys removed |

### Preset Coverage (4 categories per preset)

Each preset defines values for:
1. **NIC Properties** — `~17 settings`
2. **Netsh TCP Globals** — `~9 settings`
3. **Per-Interface Registry** — `3 keys` (TcpNoDelay, TcpAckFrequency, TcpDelAckTicks)
4. **System Registry** — `2-6 keys` (gaming targets MMCSS, TCP params)

### Recommended Values (RECOMMENDED object in app.js L42-102)

The `RECOMMENDED` object mirrors the Gaming preset and is used to show star badges on settings that aren't at optimal values. Covers all 4 editable categories.

---

## 7. Network Analyzer (Auto-Optimizer)

**Skill:** `backend-patterns`, `frontend-patterns`

### How It Works

The analyzer (previously "Auto-Optimizer") tests 14 settings using grouped benchmarks with a cinematic 3-zone UI:

1. **Baseline benchmark** — pings target IP, records avg/jitter/score
2. **Grouped test queue** in 4 priority groups:
   - **Group 1 — TCP Stack**: TcpNoDelay, TcpAckFrequency, TcpDelAckTicks, timestamps (no link drop)
   - **Group 2 — System Throttle**: NetworkThrottlingIndex, SystemResponsiveness (no link drop)
   - **Group 3 — TCP Offload**: autotuninglevel, ecncapability, rsc (no link drop)
   - **Group 4 — NIC Adapter**: Interrupt Moderation, Flow Control, EEE, LSO v4/v6 (drops link)
3. For each group:
   - Apply all settings in the group at once
   - Benchmark once for the entire group
   - **If group improved** (`newScore < bestScore`): keep all settings, skip individual tests
   - **If group didn't improve**: revert all, fall back to testing each setting individually
   - Individual tests: apply → benchmark → keep if improved, revert if not
   - **Already-at-target settings**: probe the inverse value to confirm optimality
4. **Summary dashboard**: Before/After latency cards, delta, % change, changes list
5. **Manual tab highlight**: Settings changed by the optimizer show a cyan left border and ✔ badge when user switches to Manual tab

### Delta Display Logic

- **Normal tests**: negative delta = green ▼ (improvement), positive = red ▲ (worse)
- **Probe tests**: colors are **inverted** — a worse probe confirms the current setting is optimal → green ▼
- Directional arrows (▼ better / ▲ worse) make meaning unambiguous

### State Persistence

- `analyzerTimeline[]` stores all timeline row data — re-rendered on tab switch
- `analyzerSummaryHtml` stores the final dashboard HTML — restored on tab switch
- `optimizerChangedSettings` Set tracks changed settings for manual tab highlights
- All state is cleared when a new analysis starts

### Key Functions

| Function | Purpose |
|----------|---------|
| `startOptimizer()` | Main analyzer loop with grouped testing |
| `waitForNetwork()` | Polls target with 2-ping tests, max 15 attempts |
| `findSetting()` | Locates setting object across allSettings categories |
| `resolveTestValue()` | Maps target value strings to valid NIC display values |
| `azShowActive(totalSteps)` | Transitions module from idle to active, builds progress dots, starts timer |
| `azShowIdle()` | Returns module to idle config state |
| `azUpdateProgress(step, total, label)` | Updates dot track and step label |
| `azSetModule(setting, current, probe, ms)` | Populates the comparison columns |
| `azSetMeasured(ms, delta, isProbe)` | Updates probe ms and delta display with context-aware colors |
| `azAddTimelineRow(...)` | Inserts a color-coded result row (newest on top), persists to `analyzerTimeline` |
| `renderOptBeforeAfterDashboard(...)` | Summary card with before/after latency, delta, % change and changes list |

### UI Architecture — "Signal Probe" 3-Zone Layout

**Zone 1 — Progress Header** (`#az-progress`): Segmented dot track (filled/active/empty), step label, elapsed timer (MM:SS)

**Zone 2 — Analysis Module** (`#az-module`): Central card with two states:
- Idle: centered config form (target IP, pings count, Analyze button)
- Active: pulsing cyan dot + setting name, side-by-side CURRENT vs PROBING columns with live ms values, baseline/measured/delta stats row

**Zone 3 — Results Timeline** (`#az-timeline`): Compact rows slide in newest-first, color-coded left border:
- Green = Kept, Red = Reverted, Cyan = Confirmed, Gray = Skipped

**Summary Dashboard**: Appears after completion with before/after cards, overall delta/percentage and a list of all applied changes

**Reconnect overlay**: frosted-glass overlay on the analysis module during NIC bounces with disconnect icon, elapsed timer, state text and amber slow-reconnect warning (>20s)

### Manual Tab Highlights

After the optimizer finishes, switching to the Manual tab shows all changed settings with:
- Cyan left border (`row-optimizer-changed` CSS class)
- ✔ checkmark badge appended to the setting name
- Subtle background tint that fades over 8 seconds
- Tracked via `optimizerChangedSettings` Set, cleared on new analysis start

---

## 8. Settings Taxonomy & Tooltips

**Skill:** _domain knowledge_

### 5 Setting Categories

| Category | Source | Count | Editable | Requires Restart |
|----------|--------|-------|----------|-----------------|
| **NIC** | `Get-NetAdapterAdvancedProperty` | ~25+ | ✅ dropdown | Some need adapter bounce |
| **Netsh** | `netsh int tcp show global` | ~15 | ✅ dropdown/text | No |
| **Registry (Interface)** | `HKLM:\...\Interfaces\{GUID}` | 3 | ✅ text | Sometimes |
| **Registry (System)** | Various HKLM paths | 15 | ✅ text | Often yes |
| **Power** | WMI `MSPower_DeviceEnable` | 1 | ✅ dropdown | No |

### Tooltip Coverage

The `TOOLTIPS` const (app.js L235-335) provides explanations for **~60 settings** covering:
- NIC hardware properties and what they do
- Netsh TCP global settings
- Registry per-interface and system-wide keys
- Power management
- Why each matters for gaming latency

---

## 9. Styling & Theme

**Skill:** `frontend-patterns`  
**File:** [styles.css](file:///c:/Users/Administrator/.gemini/antigravity/scratch/Network%20Tweaks/app/renderer/styles.css)

### Design System

- **Font**: Inter (Google Fonts), weights 400-800
- **Color Mode**: Dark only (deep navy/slate palette)
- **Glass panels**: `rgba(13,21,34,0.7)` with subtle borders
- **Accent gradient**: `#00d4ff → #7b2fff` (cyan to purple)
- **Status colors**: `--success: #22c55e`, `--error: #ef4444`, `--warning: #f59e0b`

### Key CSS Custom Properties

| Variable | Value | Usage |
|----------|-------|-------|
| `--bg-deep` | `#060a12` | Body background |
| `--bg-surface` | `#0d1522` | Panel backgrounds |
| `--accent-cyan` | `#00d4ff` | Primary accent |
| `--accent-purple` | `#7b2fff` | Gradient endpoint |
| `--radius-sm/md/lg` | 8px/12px/16px | Border radii |

### Component Patterns

- **Preset pills**: clickable buttons with emoji icons, glow on active
- **Data tables**: sticky headers, hover highlights, alternating subtle bg
- **Floating apply bar**: draggable, fixed bottom center, pending changes popup
- **Signal Probe Analyzer**: 3-zone layout with progress dots, comparison module and results timeline (`.az-*` classes)
- **Badges**: success/failed/skipped/willchange with distinct colors
- **Tooltips**: on hover/focus, positioned above, with arrow pointer
- **Before/After Dashboard**: slide-in card comparing initial vs final latency/score after optimizer completion

---

## 10. Build, Run & Deploy

**Skill:** `coding-standards`

### Commands

| Command | Purpose |
|---------|---------|
| `npm install` | Install Electron + electron-builder |
| `npm run dev` | Dev mode with DevTools (`electron . --dev`) |
| `npm start` | Normal mode (`electron .`) |
| `npm run build` | Build NSIS installer to `dist/` |

### Admin Requirement

Apply/Restore/SetSingleSetting need admin. Two methods:
1. Right-click `.exe` → "Run as administrator"
2. Open PowerShell as admin → `npm start`

### Build Config (electron-builder)

- Target: NSIS (Windows installer)
- Execution level: `requireAdministrator`
- Scripts bundled to `resources/scripts/` via `extraResources`

### Data Paths

| Data | Location |
|------|----------|
| Backups | `%ProgramData%\NetTune\backups\{adapter}\YYYYMMDD-HHMMSS.csv` |
| Logs | `%ProgramData%\NetTune\logs\net-tune.log` |

---

## 11. Known Issues & Past Bugs

**Skill:** `tdd-workflow`

Based on conversation history:

| Issue | Root Cause | Status |
|-------|-----------|--------|
| Auto-Optimizer stuck in loop | `loadAllSettings()` re-rendering optimizer tab after completion | Fixed |
| NIC value mapping failures | Display values like "Disabled" not in ValidDisplayValues | Fixed via synonym/fuzzy match |
| Power settings not reading | WMI `MSPower_DeviceEnable` requires certain permissions | Investigated |
| Regedit opening wrong key | Path normalization (HKLM:\ vs Computer\HKEY_LOCAL_MACHINE\) | Fixed |
| ApplyPreset emitting 2 JSON objects | Backup JSON + result JSON on stdout | Fixed (parse last JSON) |

### Debugging Tips

- **PS output issues**: Check `raw stdout` in error objects — PS may emit non-JSON warnings
- **NIC apply failures**: Check `ValidDisplayValues` — the Set cmdlet is strict on exact display value strings
- **Value mismatches**: The PowerShell Set cmdlet and Get cmdlet may return different casing
- **Admin gate**: Any `setSingleSetting` call without admin returns error immediately from main.js
- **Adapter bounce**: Some NIC property changes don't take effect until `Restart-NetAdapter` runs

---

## 12. Phase 1 Recommendations

Based on the full review, here's my assessment of your approach and what to prioritize:

> [!IMPORTANT]
> **Your approach of creating structured documentation IS smart** — the codebase has grown complex (3500+ lines across 6 files) and having a retrieval reference will significantly speed up iterations. However, there are several stabilization items that should be addressed **before adding new features**.

### Phase 1 Priority List

| # | Item | Category | Status |
|---|------|----------|--------|
| 1 | **Error recovery in auto-optimizer** | Stability | ✅ Revert failures now logged |
| 2 | **Preset duplication cleanup** | Code Quality | ✅ Sync warning added, known drift documented |
| 3 | **Backup scope expansion** | Data Safety | ✅ JSON snapshot added (netsh+registry) |
| 4 | **Registry interface rawValue** | Bug Fix | ✅ Added `rawValue` field to PS1 output |
| 5 | **Netsh setting parsing robustness** | Stability | ✅ Unmapped rows are read-only with lock icon |
| 6 | **Auto-optimizer NIC bounce handling** | UX | ✅ Reconnect overlay with timer + state |
| 7 | **Test coverage** | Quality | 🔜 Deferred |
| 8 | **Backup path inconsistency** | Bug | ✅ Fixed `%APPDATA%` → `%ProgramData%` |
| 9 | **Remove duplicate tooltips** | Cleanup | ✅ 12 duplicate entries removed |
| 10 | **Add export/import for full config** | Feature | ✅ Export/Import via `.nettune` JSON files |

### Phase 3 Accomplishments (Complete)

| # | Item | Category | Status |
|---|------|----------|--------|
| 1 | **Live Activity HUD (Toast notifications)** | UX | ✅ Completed (Replaced static log) |
| 2 | **Optimizer queue priority reordering** | Feature | ✅ Completed (Registry tweaks first) |
| 3 | **Auto-skip hardware tests if ping < 2ms** | UX/Speed | ✅ Completed |
| 4 | **GetLinkStatus polling for physical disconnects** | Stability | ✅ Completed via IPC/PS1 update |
| 5 | **Optimizer initialization UI bug** | Bug | ✅ Fixed `loadAllSettings` wiping DOM |
| 6 | **App packaging** | Deployment | ✅ `NetTune.exe` successfully built and ignored in git |


