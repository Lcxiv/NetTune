---
description: session start — orient to NetTune project state and resume work
---

## NetTune Session Start

1. Read the project agent map to understand skill assignments:
   `c:\Users\Administrator\.gemini\antigravity\scratch\Network Tweaks\AGENTS.md`

2. Read the manual guide — specifically the Phase 1 Recommendations table and Known Issues section:
   `C:\Users\Administrator\.gemini\antigravity\brain\be15e4b6-4330-45e5-9c41-00aa47666e1b\nettune_manual_guide.md`

3. Read the task tracker to see what is done and what is deferred:
   `C:\Users\Administrator\.gemini\antigravity\brain\be15e4b6-4330-45e5-9c41-00aa47666e1b\task.md`

4. Summarize current state to the user:
   - What was completed in prior sessions (from task.md checkmarks)
   - What is deferred/pending
   - Which file headers exist for fast lookup (all 6 source files have headers)

5. Ask the user what they want to work on, or propose the next highest-priority item
   from the deferred list if they say "continue".

6. Before touching any file, check the AGENTS.md skill assignment for that area and
   reference the appropriate skill from the skills directory.

## Key Reference Paths

| Document | Purpose |
|----------|---------|
| `AGENTS.md` | Skill-to-area map, rules per agent, smoke tests |
| `nettune_manual_guide.md` | Full technical reference (12 sections) |
| `task.md` | Phase 1 checklist — done/deferred status |
| File headers | Each source file has a `@file` header block for fast lookup |

## Deferred Items (as of Phase 1 completion)
- #6 Optimizer NIC bounce UX (`tdd-workflow` + `frontend-patterns`)
- #7 Test coverage (`tdd-workflow`)
- #10 Full config export/import (`backend-patterns` + `frontend-patterns`)
