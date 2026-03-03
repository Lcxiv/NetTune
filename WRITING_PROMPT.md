# Project: NetTune (Windows NIC Tuner for Gaming)

## Goal
Build a small Windows desktop app that can apply and restore Ethernet adapter advanced settings to optimize for low latency and smooth input in games like Fortnite.

The app must:
- Backup current NIC advanced properties
- Apply a "Fortnite Low Latency" preset
- Restore settings from the last backup
- Display current settings in a readable view
- Support selecting a NIC by name
- Run actions through PowerShell cmdlets, not direct registry edits, unless a setting cannot be changed via supported cmdlets

## Non Goals
- No driver installation
- No background service in v1
- No kernel drivers
- No risky "internet tweak" bundles
- No changes that require editing random undocumented registry keys

## Target Platform
- Windows 11
- Intel I226-V should work out of the box
- Electron app with Node backend and a simple UI

## Safety and UX Requirements
- Must require Administrator for Apply and Restore
- If not elevated, show a clear message with a button that relaunches as admin, or instruct user to run as admin
- Must never silently change settings
- Must always offer a restore path and store a backup before applying changes
- Must show a preview of what will change before applying
- Must log actions and errors in an internal log view and to a file

## Preset: Fortnite Low Latency
These are the primary changes for Intel I226-V based on Device Manager advanced properties:

Set:
- Interrupt Moderation -> Disabled
- Flow Control -> Disabled
- Idle power down restriction -> Enabled
- Jumbo Packet -> Disabled
- Large Send Offload V2 (IPv4) -> Disabled
- Large Send Offload V2 (IPv6) -> Disabled
- Packet Priority & VLAN -> Disabled
- Speed & Duplex -> Auto Negotiation (optional toggle, default On)

Keep:
- Energy Efficient Ethernet -> Off
- TCP Checksum Offload IPv4/IPv6 -> Rx & Tx Enabled
- UDP Checksum Offload IPv4/IPv6 -> Rx & Tx Enabled
- IPv4 Checksum Offload -> Rx & Tx Enabled
- ARP Offload -> Disabled
- NS Offload -> Disabled
- Wake settings -> Disabled

If a property does not exist on a NIC, skip it and report "Not supported" in results.

## Commands and Approach
Use PowerShell commands:
- Get-NetAdapter
- Get-NetAdapterAdvancedProperty
- Set-NetAdapterAdvancedProperty
- Disable-NetAdapter / Enable-NetAdapter (bounce adapter after apply or restore)

Output from PowerShell must be JSON so the Electron app can parse it reliably.
All actions must return a JSON object with:
- ok boolean
- action string
- nic string
- results array for each setting attempted
- errors array for any top level failure
- timestamps

## File Structure
- /app: Electron app
- /app/scripts/net-tune.ps1: PowerShell worker
- /app/main.js: Electron main process
- /app/preload.js: IPC bridge
- /app/renderer: UI code
- /app/data: log and backups path for runtime

Backups must be saved to:
- %ProgramData%\NetTune\backups\{nicName}\YYYYMMDD-HHMMSS.csv

Logs must be saved to:
- %ProgramData%\NetTune\logs\net-tune.log

## UI Requirements
Single window with:
- NIC dropdown
- Buttons: Show, Backup, Apply Preset, Restore Latest Backup
- Toggle: Set Speed & Duplex to Auto Negotiation (default on)
- Table view of current advanced settings
- "Changes preview" table before applying
- Results view with per setting status: Success, Failed, Skipped
- A warning banner when not running as Administrator

## Implementation Notes
- Prefer calling PowerShell with -NoProfile and ExecutionPolicy Bypass, only for the bundled script
- Handle localization issues by using DisplayName matching first, and RegistryKeyword fallback when available
- When applying, always do a backup first unless user explicitly disables that
- After apply or restore, bounce the adapter
- Guard rails:
  - Refuse to run Apply if backup fails unless user confirms in UI
  - Refuse to run Restore if no backup exists

## Deliverables
- Working Electron app source
- PowerShell script net-tune.ps1 with actions: Show, Backup, Apply, Restore, ListNics, Preview
- README with steps to run in dev and build a release
- A test plan that includes verifying settings changes and restore

## Output Expectations
Provide code that is runnable with minimal edits.
Use clear names and comments.
Avoid Oxford commas.