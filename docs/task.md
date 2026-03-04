# NetTune — Phase 1 Task Tracker

## Phase A: File Headers (Fast Lookup)
- [x] `app/main.js` — header block
- [x] `app/preload.js` — header block
- [x] `app/renderer/app.js` — header block
- [x] `app/renderer/index.html` — header block
- [x] `app/scripts/net-tune.ps1` — header block
- [x] `app/renderer/styles.css` — header block

## Phase B: Bug Fixes
- [x] #8 — Backup path inconsistency (`%APPDATA%` → `%ProgramData%` in main.js)
- [x] #9 — Remove duplicate tooltip entries in `TOOLTIPS`
- [x] #4 — Add `rawValue` field to `Get-InterfaceRegistrySettings` in PS1
- [x] Adapter status emoji encoding fix (replaced non-ASCII with `[Up]`/`[--]`)

## Phase C: Stability Fixes
- [x] #1 — Auto-optimizer error recovery (revert failures now logged)
- [x] #5 — Netsh read-only indicator for settings with no `netshKey` mapping

## Phase D: Data Safety
- [x] #3 — Expand `Invoke-Backup` to include netsh + registry values in JSON snapshot

## Phase E: Code Quality
- [x] #2 — Align preset values + documented known drift in sync comment (app.js)

## Phase F: Post-Fix Doc Update
- [x] Update `nettune_manual_guide.md` with accurate section for each fixed item

## Deferred (Future Session)
- [x] #6 — Optimizer NIC bounce UX optimization (reconnect overlay)
- [ ] #7 — Unit tests for PS1 value matching and JSON parsing
- [x] #10 — Full config export/import feature

## Phase 3: Optimizer Improvements & Live HUD
- [x] Migrate static activity log to floating toast notifications (Live Activity HUD)
- [x] Reorder Optimizer queue to prioritize low risk registry/netsh tweaks
- [x] Implement sub-2ms ping auto-skip layer for Phase 3 dropsLink checks
- [x] Implement physical link connection polling to handle disconnected cable exceptions
- [x] Fix loadAllSettings clearing the Optimizer initialization UI

## Phase 4: Analyzer UI & Features
- [x] Real-time latency monitor (sparkline in header, clickable popup)
- [x] Before/After dashboard (slide-in card after optimizer completion)
- [x] Remove toast notification system (replaced by analyzer feed)
- [x] Redesign optimizer as "Signal Probe" analyzer with 3-zone layout
  - [x] Zone 1: Segmented progress dots with elapsed timer
  - [x] Zone 2: Analysis module (idle config / active comparison)
  - [x] Zone 3: Color-coded results timeline (newest-first)
- [x] Optimizer already-set settings now probe the inverse to confirm optimality
- [x] Settings export/import feature
- [ ] Dedicated live monitoring tab with historical latency graph

## Phase 5: Optimizer Improvements
- [x] Fix delta colors for probe-inverse tests (green = optimal, red = regression)
- [x] Add directional arrows (▼ better / ▲ worse) to delta labels
- [x] Persist analysis timeline and summary across tab switches
- [x] Implement final summary dashboard (`renderOptBeforeAfterDashboard()`)
- [x] Grouped testing engine — batch settings in 4 groups, benchmark once per group
- [x] Manual tab auto-highlights optimizer-changed settings with cyan border + ✔ badge