# NetTune

A comprehensive Windows desktop application that optimizes your network adapter, TCP/IP stack, and system registry settings for low-latency gaming and maximum throughput, directly through an elegant UI powered by Electron and PowerShell.

## Features

- **Unified Manual Tuning** — View and edit advanced NIC properties, Netsh global states, system-wide and adapter-specific registry keys, and power management settings all in one organized view.
- **Auto-Optimizer** — Iteratively tests different NIC hardware configurations (like Interrupt Moderation, Receive Buffers, etc.) and benchmarks your true latency to find the mathematically optimal configuration for your specific router and ISP.
- **Preview & Revert** — Settings are staged in the UI and can be previewed before applying. Built-in automatic backups guarantee you can always restore to your exact previous state.
- **Deep Registry Integration** — Directly click the "Regedit" icon next to any setting to jump instantly to its location in the Windows Registry Editor.
- **Presets** — Includes finely-tuned presets for Gaming (lowest latency) and Streaming (highest throughput).

## Installation & Usage

1. **Download the Release:** Grab the latest `NetTune Setup.exe` from the GitHub Releases page and install it.
2. **Run as Administrator:** NetTune requires elevated privileges to modify network adapter states and registry keys. Right-click the shortcut and select "Run as administrator".
3. **Select Adapter:** Choose your primary Ethernet adapter from the dropdown menu.
4. **Tune Automatically:** Go to the Auto-Optimizer tab, enter a reliable benchmarking IP (like `1.1.1.1`), and let it find the best settings for you.
5. **Tune Manually:** Switch to the Manual Tuning tab to inspect or tweak over 60 different undocumented and documented network parameters, complete with tooltip explainers for each.

## Development Setup

If you want to build NetTune from source:

```bash
# Clone the repository
git clone https://github.com/Lcxiv/NetTune.git
cd NetTune

# Install dependencies
npm install

# Run locally in development mode
npm run dev

# Build the final executable for Windows
npm run build
```

*Note: Running `npm start` or any dev commands requires an Administrator terminal.*

## Architecture

- **Electron Frontend:** Hand-crafted, dependency-free vanilla JS/CSS for fast UI rendering.
- **PowerShell Backend:** A strict, idempotent PowerShell worker (`net-tune.ps1`) executes the heavy lifting, acting as a secure bridge to WMI, Netsh, and the Registry. No third-party binaries are used.
