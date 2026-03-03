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
- [ ] #6 — Optimizer NIC bounce UX optimization
- [ ] #7 — Unit tests for PS1 value matching and JSON parsing
- [ ] #10 — Full config export/import feature
