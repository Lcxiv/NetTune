---
description: Saves the current session state, updates documentation, and pushes to GitHub
---
## NetTune Session Save / State Sync

1. **Review Actions Taken**: Review `AGENTS.md` and the codebase to understand what was accomplished during the session.

2. **Update Task Tracker**: Check off completed items or add new deferrals to the persistent project task tracker:
   `c:\Users\Administrator\.gemini\antigravity\scratch\Network Tweaks\docs\task.md`

3. **Update Manual Guide**: Document any new architecture, UI features (e.g. Live Activity HUD), or logic changes in the project manual:
   `c:\Users\Administrator\.gemini\antigravity\scratch\Network Tweaks\docs\nettune_manual_guide.md`

4. **Update Agents Map**: If any new skills were acquired or agent responsibilities shifted, update:
   `c:\Users\Administrator\.gemini\antigravity\scratch\Network Tweaks\AGENTS.md`

// turbo-all
5. **Commit and Push**:
   ```bash
   git add .
   git commit -m "Autosave session state and sync documentation"
   git push
   ```

6. **Summary**: Provide a final summary to the user indicating that the state has been successfully synced and pushed to version control.
