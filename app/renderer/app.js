/* ═══════════════════════════════════════════════════════════════════
   @file app.js — Renderer Logic (Phase 1)
   @summary All UI logic: tabs, edits, presets, optimizer, apply flow.
            Runs inside an IIFE — no module system.

   STATE VARIABLES
     isAdmin         bool      — cached admin status (from net:isAdmin)
     busy            bool      — disables buttons during operations
     currentNic      string    — selected adapter name
     currentGuid     string    — selected adapter interface GUID
     nicDriverRegPath string   — HKLM driver class key for Regedit icon
     activeTab       string    — 'nic'|'netsh'|'registry'|'power'|'optimizer'
     allSettings     object    — {nic:[], netsh:[], registry-interface:[], registry-system:[], power:[]}
     dirtySettings   object    — pending changes: `${cat}:${name}` → {category, name, originalValue, newValue}
     activePresetName string   — preset name staged for apply (null if none)

   CONSTANTS
     RECOMMENDED     object    — gaming-optimal values per category/setting (used for star badges)
     PRESETS         object    — Gaming/Streaming/Default full value maps (mirrors net-tune.ps1 $PresetDefinitions)
     TOOLTIPS        object    — ~60 setting explanations shown as tooltip bubbles
     ⚠️  PRESETS must stay in sync with net-tune.ps1 $PresetDefinitions — see §2 of manual guide

   TABS & RENDER PIPELINE
     init()                   — wires all DOM events, starts by calling loadNics()
     loadNics()               — fetches adapter list, auto-selects first 'Up' adapter
     loadAllSettings()        — calls getAllSettings(nic), splits results by category
     renderCurrentTab()       — routes to renderNicTable/Netsh/Registry/Power/OptimizerTab
     renderNicTable(props)    — NIC advanced properties table (dropdown edits)
     renderNetshTable(s)      — TCP/IP global table (dropdown or text edits)
     renderRegistryTable(s)   — combined interface+system registry (text edits)
     renderPowerTable(s)      — power management (dropdown: Enabled/Disabled)
     renderOptimizerTab()     — optimizer config panel (rebuilt on each tab switch)

   EDIT & APPLY FLOW
     onSettingChange(el)      — adds/removes entry from dirtySettings, updates apply bar
     updateApplyBar()         — shows/hides floating apply bar, populates pending popup
     applyDirtyChanges()      — backup → loop setSingleSetting() → wait if NIC → show summary
     discardChanges()         — clears dirtySettings, re-renders tab
     onPresetClick(name)      — diffs PRESETS[name] vs allSettings, stages into dirtySettings

   AUTO-OPTIMIZER
     startOptimizer()         — baseline → test queue (15 settings) → keep/revert decision
     waitForNetwork(ip,sig)   — polls benchmark() until adapter responds (max 15×2s)
     findSetting(cat,name)    — locates setting object in allSettings
     resolveTestValue(s,vals) — fuzzy match against validValues array
     stopOptimizer()          — AbortController.abort()
     Benchmark score: avg + jitter×2 + packetLoss×50  (lower = better)

   HELPERS
     getCommandString(cat,name,val) — PowerShell command preview string
     tooltipIcon(name)              — inline info icon with bubble
     recBadge(cat,name)             — ★ recommended value badge
     regeditIcon(regPath)           — external-link button → openInRegedit()
     wireRegeditButtons()           — attaches click handlers to .btn-regedit
     wireEditControls()             — attaches change/blur to .edit-select/.edit-input
     getNetshValidValues(key)       — returns dropdown options for netsh keys
     renderDropdown(name,cat,...)   — <select> with recommended option marked ★
     renderTextInput(name,cat,...)  — <input> with recommended placeholder

   @see nettune_manual_guide.md §5 for full renderer reference
   ════════════════════════════════════════════════════════════════ */

(function () {
    'use strict';

    /* ─── DOM References ──────────────────────────────────────────── */
    const dom = {
        adminBanner: document.getElementById('admin-banner'),
        adminStatus: document.getElementById('admin-status'),
        nicSelect: document.getElementById('nic-select'),
        btnRefresh: document.getElementById('btn-refresh'),
        btnBackup: document.getElementById('btn-backup'),
        btnRestore: document.getElementById('btn-restore'),
        panelTitle: document.getElementById('panel-title'),
        panelCount: document.getElementById('panel-count'),
        panelContent: document.getElementById('panel-content'),
        applyBar: document.getElementById('apply-bar'),
        applyBarText: document.getElementById('apply-bar-text'),
        btnDiscard: document.getElementById('btn-discard'),
        btnApplyChanges: document.getElementById('btn-apply-changes'),
    };

    let isAdmin = false;
    let busy = false;
    let currentNic = '';
    let currentGuid = '';
    let nicDriverRegPath = '';
    let activeTab = 'manual';

    let allSettings = {
        nic: [], netsh: [], 'registry-interface': [], 'registry-system': [], power: []
    };

    let dirtySettings = {};
    let activePresetName = null;

    /* ─── Latency Monitor State ───────────────────────────────────── */
    let latencyInterval = null;
    let latencyBuffer = [];           // circular buffer of last 20 ping values
    const LATENCY_MAX_POINTS = 20;
    const LATENCY_POLL_MS = 3000;
    let latencyTarget = '1.1.1.1';
    let latencyPaused = false;

    /* ─── Recommended Values (Gaming / Low Latency) ──────────────── */
    const RECOMMENDED = {
        nic: {
            'Interrupt Moderation': 'Disabled',
            'Interrupt Moderation Rate': 'Off',
            'Flow Control': 'Disabled',
            'Jumbo Packet': '1514',
            'Large Send Offload V2 (IPv4)': 'Disabled',
            'Large Send Offload V2 (IPv6)': 'Disabled',
            'Large Send Offload (IPv4)': 'Disabled',
            'Receive Side Scaling': 'Enabled',
            'Energy-Efficient Ethernet': 'Disabled',
            'Energy Efficient Ethernet': 'Disabled',
            'Packet Priority & VLAN': 'Packet Priority & VLAN Disabled',
            'Speed & Duplex': 'Auto Negotiation',
            'ARP Offload': 'Disabled',
            'NS Offload': 'Disabled',
            'Wake on Magic Packet': 'Disabled',
            'Wake on Pattern Match': 'Disabled',
            'Idle power down restriction': 'Enabled',
            'Receive Buffers': '2048',
            'Transmit Buffers': '2048',
            'TCP Checksum Offload (IPv4)': 'Rx & Tx Enabled',
            'TCP Checksum Offload (IPv6)': 'Rx & Tx Enabled',
            'UDP Checksum Offload (IPv4)': 'Rx & Tx Enabled',
            'UDP Checksum Offload (IPv6)': 'Rx & Tx Enabled',
            'IPv4 Checksum Offload': 'Rx & Tx Enabled',
        },
        netsh: {
            'autotuninglevel': 'disabled',
            'ecncapability': 'disabled',
            'timestamps': 'disabled',
            'rss': 'enabled',
            'chimney': 'disabled',
            'rsc': 'disabled',
            'nonsackrttresiliency': 'disabled',
            'maxsynretransmissions': '2',
            'initialRto': '2000',
        },
        'registry-interface': {
            'TcpNoDelay': '1',
            'TcpAckFrequency': '1',
            'TcpDelAckTicks': '0',
        },
        'registry-system': {
            'NetworkThrottlingIndex': '4294967295',
            'SystemResponsiveness': '0',
            'DefaultTTL': '64',
            'MaxUserPort': '65534',
            'TcpTimedWaitDelay': '30',
            'EnablePMTUDiscovery': '1',
            'PowerThrottlingOff': '1',
            'SackOpts': '1',
            'Tcp1323Opts': '1',
            'GlobalMaxTcpWindowSize': '65535',
            'TcpWindowSize': '65535',
            'DisableTaskOffload': '0',
            'EnableDCA': '1',
            'EnableTCPA': '0',
            'NonBestEffortLimit': '0',
        }
    };


    /**
     * Show a blocking confirmation modal before Phase 2 (NIC hardware) tests.
     * Returns a Promise that resolves to 'continue' or 'skip'.
     * The modal is injected into #opt-phase2-modal inside the optimizer panel.
     */
    function showPhase2Modal(nicTestNames) {
        return new Promise(resolve => {
            // Remove any stale modal first
            const existing = document.getElementById('opt-phase2-modal');
            if (existing) existing.remove();

            const listItems = nicTestNames.map(n => `<li>${escapeHtml(n)}</li>`).join('');

            const modal = document.createElement('div');
            modal.id = 'opt-phase2-modal';
            modal.className = 'opt-bounce-modal';
            modal.innerHTML = `
                <div class="opt-bounce-modal-inner">
                    <div class="opt-bounce-modal-icon">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                            <line x1="12" y1="9" x2="12" y2="13"/>
                            <line x1="12" y1="17" x2="12.01" y2="17"/>
                        </svg>
                    </div>
                    <div class="opt-bounce-modal-body">
                        <h3>Phase 2 — NIC Hardware Tests</h3>
                        <p>The following settings will be tested next. Each change may briefly
                        <strong>disconnect your adapter</strong> (1–5&nbsp;seconds) while the driver resets.</p>
                        <ul class="opt-bounce-list">${listItems}</ul>
                        <p class="opt-bounce-note">The optimizer will wait for the adapter to reconnect before benchmarking each setting.</p>
                    </div>
                    <div class="opt-bounce-modal-actions">
                        <button id="btn-phase2-skip" class="btn btn-secondary">⚡ Skip Phase 2</button>
                        <button id="btn-phase2-continue" class="btn btn-primary">Continue →</button>
                    </div>
                </div>
            `;

            // Inject before the progress container so it sits at the top of the panel
            const panel = document.querySelector('.optimizer-panel');
            if (panel) {
                panel.insertBefore(modal, panel.firstChild);
            } else {
                document.getElementById('opt-progress-container').before(modal);
            }

            document.getElementById('btn-phase2-continue').onclick = () => { modal.remove(); resolve('continue'); };
            document.getElementById('btn-phase2-skip').onclick = () => { modal.remove(); resolve('skip'); };
        });
    }
    /* ─── Preset Definitions ──────────────────────────────────────────────
     * ⚠️  SYNC NOTE: This PRESETS object drives the renderer's staging UI
     * (what gets put into dirtySettings when you click a preset pill).
     * The ACTUAL application of presets is done by net-tune.ps1 ApplyPreset
     * via $PresetDefinitions — not this object.
     *
     * KNOWN DRIFT (registry-system Gaming):
     *   app.js has 10+ keys (PowerThrottlingOff, SackOpts, Tcp1323Opts, etc.)
     *   PS1 only has 6 keys (NetworkThrottlingIndex, SystemResponsiveness,
     *     DefaultTTL, MaxUserPort, TcpTimedWaitDelay, EnablePMTUDiscovery)
     *
     * This means the extra registry-system keys stage in the UI but won't
     * be sent through ApplyPreset — they CAN still be applied individually
     * via setSingleSetting (each dirty change calls setSingleSetting).
     *
     * ✅ NIC + netsh + registry-interface keys match PS1 exactly.
     ─────────────────────────────────────────────────────────────── */
    const PRESETS = {
        Gaming: {
            nic: {
                'Interrupt Moderation': 'Disabled',
                'Interrupt Moderation Rate': 'Off',
                'Flow Control': 'Disabled',
                'Jumbo Packet': '1514',
                'Large Send Offload V2 (IPv4)': 'Disabled',
                'Large Send Offload V2 (IPv6)': 'Disabled',
                'Large Send Offload (IPv4)': 'Disabled',
                'Receive Side Scaling': 'Enabled',
                'Energy-Efficient Ethernet': 'Disabled',
                'Energy Efficient Ethernet': 'Disabled',
                'Packet Priority & VLAN': 'Packet Priority & VLAN Disabled',
                'Speed & Duplex': 'Auto Negotiation',
                'ARP Offload': 'Disabled',
                'NS Offload': 'Disabled',
                'Wake on Magic Packet': 'Disabled',
                'Wake on Pattern Match': 'Disabled',
                'Idle power down restriction': 'Enabled',
                'Receive Buffers': '2048',
                'Transmit Buffers': '2048',
            },
            netsh: {
                'autotuninglevel': 'disabled',
                'ecncapability': 'disabled',
                'timestamps': 'disabled',
                'rss': 'enabled',
                'chimney': 'disabled',
                'rsc': 'disabled',
                'nonsackrttresiliency': 'disabled',
                'maxsynretransmissions': '2',
                'initialRto': '2000',
            },
            'registry-interface': {
                'TcpNoDelay': '1',
                'TcpAckFrequency': '1',
                'TcpDelAckTicks': '0',
            },
            'registry-system': {
                'NetworkThrottlingIndex': '4294967295',
                'SystemResponsiveness': '0',
                'DefaultTTL': '64',
                'MaxUserPort': '65534',
                'TcpTimedWaitDelay': '30',
                'EnablePMTUDiscovery': '1',
            },
        },
        Streaming: {
            nic: {
                'Interrupt Moderation': 'Enabled',
                'Interrupt Moderation Rate': 'Adaptive',
                'Flow Control': 'Rx & Tx Enabled',
                'Jumbo Packet': '9014 Bytes',
                'Large Send Offload V2 (IPv4)': 'Enabled',
                'Large Send Offload V2 (IPv6)': 'Enabled',
                'Large Send Offload (IPv4)': 'Enabled',
                'Receive Side Scaling': 'Enabled',
                'Energy-Efficient Ethernet': 'Disabled',
                'Energy Efficient Ethernet': 'Disabled',
                'Speed & Duplex': 'Auto Negotiation',
                'Receive Buffers': '2048',
                'Transmit Buffers': '2048',
            },
            netsh: {
                'autotuninglevel': 'normal',
                'ecncapability': 'disabled',
                'timestamps': 'enabled',
                'rss': 'enabled',
                'chimney': 'disabled',
                'rsc': 'enabled',
                'nonsackrttresiliency': 'disabled',
                'maxsynretransmissions': '3',
                'initialRto': '3000',
            },
            'registry-interface': {
                'TcpNoDelay': '0',
                'TcpAckFrequency': '2',
            },
            'registry-system': {
                'NetworkThrottlingIndex': '10',
                'SystemResponsiveness': '20',
            },
        },
        Default: {
            nic: {
                'Interrupt Moderation': 'Enabled',
                'Interrupt Moderation Rate': 'Adaptive',
                'Flow Control': 'Rx & Tx Enabled',
                'Jumbo Packet': '1514',
                'Large Send Offload V2 (IPv4)': 'Enabled',
                'Large Send Offload V2 (IPv6)': 'Enabled',
                'Large Send Offload (IPv4)': 'Enabled',
                'Receive Side Scaling': 'Enabled',
                'Energy-Efficient Ethernet': 'Enabled',
                'Energy Efficient Ethernet': 'Enabled',
                'Packet Priority & VLAN': 'Packet Priority & VLAN Enabled',
                'Speed & Duplex': 'Auto Negotiation',
                'ARP Offload': 'Enabled',
                'NS Offload': 'Enabled',
                'Wake on Magic Packet': 'Enabled',
                'Wake on Pattern Match': 'Enabled',
                'Idle power down restriction': 'Disabled',
                'Receive Buffers': '256',
                'Transmit Buffers': '256',
            },
            netsh: {
                'autotuninglevel': 'normal',
                'ecncapability': 'default',
                'timestamps': 'disabled',
                'rss': 'enabled',
                'chimney': 'automatic',
                'rsc': 'enabled',
                'nonsackrttresiliency': 'disabled',
                'maxsynretransmissions': '2',
                'initialRto': '3000',
            },
            'registry-interface': {
                'TcpNoDelay': 'remove',
                'TcpAckFrequency': 'remove',
                'TcpDelAckTicks': 'remove',
            },
            'registry-system': {
                'NetworkThrottlingIndex': '10',
                'SystemResponsiveness': '20',
            },
        },
    };

    /* ─── Setting Explanations (Tooltips) ────────────────────────── */
    const TOOLTIPS = {
        // NIC Properties
        'Interrupt Moderation': 'Controls how the adapter batches hardware interrupts. Disabling reduces latency but increases CPU usage.',
        'Interrupt Moderation Rate': 'The rate at which interrupts are coalesced. "Off" delivers packets immediately for lowest latency.',
        'Flow Control': 'Pauses transmission when the receiver is overwhelmed. Disabling prevents artifical delays in gaming.',
        'Jumbo Packet': 'Allows larger Ethernet frames (up to 9KB). Great for large file transfers but adds overhead for small gaming packets.',
        'Large Send Offload V2 (IPv4)': 'Offloads TCP segmentation to the NIC. Disabling forces the CPU to handle it, reducing NIC-side buffering latency.',
        'Large Send Offload V2 (IPv6)': 'Same as IPv4 LSO but for IPv6 traffic. Disable for low-latency gaming.',
        'Large Send Offload (IPv4)': 'Legacy TCP segmentation offload. Disable to reduce NIC-side packet buffering.',
        'Receive Side Scaling': 'Distributes incoming traffic across multiple CPU cores. Keep enabled for better multi-core performance.',
        'Energy-Efficient Ethernet': 'Puts the NIC into low-power mode during idle. Causes latency spikes when waking up — disable for gaming.',
        'Energy Efficient Ethernet': 'Puts the NIC into low-power mode during idle. Causes latency spikes when waking up — disable for gaming.',
        'Packet Priority & VLAN': 'Enables 802.1Q VLAN tagging and packet priority. Usually not needed for home networks.',
        'Speed & Duplex': 'Forces a specific link speed. "Auto Negotiation" is recommended unless troubleshooting.',
        'ARP Offload': 'Lets the NIC respond to ARP requests during sleep. Disable to prevent the NIC from staying semi-active.',
        'NS Offload': 'Lets the NIC respond to IPv6 Neighbor Solicitation during sleep. Disable for gaming.',
        'Wake on Magic Packet': 'Allows the network to wake up the PC remotely. Disable to prevent NIC power management overhead.',
        'Wake on Pattern Match': 'Wakes the PC when a specific network pattern is detected. Disable for gaming.',
        'Idle Power Down Restriction': 'Prevents the NIC from powering down when idle. Enable to keep the adapter always responsive.',
        'Receive Buffers': 'Number of receive descriptors in the NIC ring buffer. More buffers = less packet drops under load.',
        'Transmit Buffers': 'Number of transmit descriptors in the NIC ring buffer. More buffers = smoother outgoing packet flow.',
        'TCP Checksum Offload (IPv4)': 'Offloads TCP checksum calculation to NIC hardware. Keep enabled — saves CPU cycles with no latency cost.',
        'TCP Checksum Offload (IPv6)': 'Same as IPv4 TCP checksum offload but for IPv6.',
        'UDP Checksum Offload (IPv4)': 'Offloads UDP checksum calculation to hardware. Keep enabled for gaming (UDP is used by most games).',
        'UDP Checksum Offload (IPv6)': 'Same as IPv4 UDP checksum offload but for IPv6.',
        'IPv4 Checksum Offload': 'Offloads IP header checksum to hardware. Keep enabled.',
        'Gigabit Master Slave Mode': 'Controls PHY master/slave negotiation for Gigabit Ethernet. Leave on Auto.',
        'Log Link State Event': 'Controls event logging for link state changes. Not performance-related.',
        'Max IRQ per Second': 'Limits the interrupt rate. Lower values reduce CPU load but increase latency.',
        'Maximum Number of RSS Queues': 'Number of RSS receive queues spread across CPU cores.',
        'Reduce Speed On Power Down': 'Drops link speed when the system is powering off. Not performance-related.',
        'Wait for Link': 'Whether the driver waits for link at boot. Not performance-related.',

        // Netsh TCP Global
        'autotuninglevel': 'Controls TCP receive window auto-tuning. Disabled = fixed small window for lowest latency. Normal = Windows scales it dynamically.',
        'ecncapability': 'Explicit Congestion Notification. Disabled avoids relying on router ECN support which may add processing.',
        'timestamps': 'TCP timestamps add 12 bytes per packet header. Disabling saves bandwidth and reduces latency slightly.',
        'rss': 'Receive-Side Scaling distributes network processing across CPU cores. Keep enabled.',
        'chimney': 'TCP Chimney Offload moves TCP processing to the NIC. Often deprecated and can cause issues — disable.',
        'rsc': 'Receive Segment Coalescing merges incoming segments. Increases throughput but adds latency — disable for gaming.',
        'nonsackrttresiliency': 'Non-SACK RTT Resiliency improves retransmission for non-SACK connections. Usually safe to disable.',
        'maxsynretransmissions': 'Max SYN retransmission attempts before giving up. Lower = faster connection failure detection.',
        'initialRto': 'Initial retransmission timeout in ms. Lower values retry faster on packet loss.',

        // Netsh display names (fallback)
        'Receive Window Auto-Tuning Level': 'Controls TCP receive window auto-tuning. Disabled = fixed small window for lowest latency.',
        'ECN Capability': 'Explicit Congestion Notification. Disabled avoids relying on router ECN support.',
        'Timestamps': 'TCP timestamps add 12 bytes per packet header. Disabling saves bandwidth.',
        'Receive-Side Scaling State': 'Distributes network processing across CPU cores. Keep enabled.',
        'Chimney Offload State': 'Moves TCP processing to the NIC. Deprecated — disable.',
        'Receive Segment Coalescing State': 'Merges incoming segments. Increases throughput but adds latency — disable for gaming.',
        'Non Sack Rtt Resiliency': 'Improves retransmission for non-SACK connections. Safe to disable.',
        'Max SYN Retransmissions': 'Max SYN retries before giving up. Lower = faster failure detection.',
        'Initial RTO': 'Initial retransmission timeout in ms.',
        'Add-On Congestion Control Provider': 'TCP congestion control algorithm. CTCP is more aggressive than CUBIC.',
        'Congestion Control Provider': 'TCP congestion control algorithm.',

        // Registry per-interface
        'TcpNoDelay': 'Disables Nagle\'s algorithm which buffers small packets. Set to 1 for immediate packet sending — essential for gaming.',
        'TcpAckFrequency': 'How often TCP ACKs are sent. Set to 1 to ACK every packet immediately instead of batching.',
        'TcpDelAckTicks': 'Delayed ACK timer in 100ms ticks. Set to 0 to disable delayed ACKs entirely.',

        // Registry system-wide
        'NetworkThrottlingIndex': 'Windows throttles non-multimedia network traffic to 10 packets/ms. Set to 0xFFFFFFFF (4294967295) to disable throttling.',
        'SystemResponsiveness': 'Percentage of CPU reserved for background tasks. Set to 0 to give all CPU priority to foreground (your game).',
        'DefaultTTL': 'Time-To-Live for outgoing packets. 64 is the Linux/gaming standard; Windows defaults to 128.',
        'MaxUserPort': 'Maximum ephemeral port number. Higher = more available connections for games and apps.',
        'TcpTimedWaitDelay': 'How long (seconds) a closed TCP connection stays in TIME_WAIT. Lower = faster port recycling.',
        'EnablePMTUDiscovery': 'Path MTU Discovery finds the optimal packet size to avoid fragmentation. Keep enabled.',
        'PowerThrottlingOff': 'Disables Windows power throttling for all processes. Ensures your game gets full CPU performance.',
        'SackOpts': 'Selective Acknowledgment allows TCP to recover from packet loss more efficiently. Keep enabled (1).',
        'Tcp1323Opts': 'Enables RFC 1323 TCP extensions (window scaling + timestamps). Set to 1 for window scaling only, 3 for both.',
        'GlobalMaxTcpWindowSize': 'Maximum TCP receive window size in bytes. 65535 is the max without window scaling.',
        'TcpWindowSize': 'Default TCP receive window size in bytes. 65535 is optimal for gaming.',
        'DisableTaskOffload': 'Disables TCP/IP task offloading to NIC. Set to 0 to keep offloading enabled (less CPU usage).',
        'EnableDCA': 'Direct Cache Access places received data directly into CPU cache. Reduces latency.',
        'EnableTCPA': 'TCP/IP Acceleration via NetDMA. Deprecated on modern Windows. Set to 0 to disable.',
        'NonBestEffortLimit': 'QoS bandwidth reservation for non-best-effort traffic. Set to 0 to give 100% bandwidth to your apps.',


        // Power
        'Allow computer to turn off this device': 'Windows may power down the NIC to save energy, causing latency spikes. Set to Disabled for gaming.',

        // Additional Netsh display names (unique, not duplicated above)
        'NetDMA State': 'Direct Memory Access for network data. Deprecated in modern Windows.',
        'Direct Cache Access (DCA)': 'Allows NIC to place data directly into CPU cache. Reduces latency if hardware supports it.',
        'RFC 1323 Timestamps': 'Adds timestamp to TCP headers for better RTT calculation. Often disabled for gaming to save 12 bytes per packet.',
        'Fast Open': 'TCP Fast Open reduces connection time by sending data in the initial SYN. Good if supported by game servers.',
        'Fast Open Fallback': 'Fallback behavior if TCP Fast Open fails.',
        'HyStart': 'Hybrid Slow Start. Optimizes TCP slow start phase.',
        'Proportional Rate Reduction': 'PRR helps recover from packet loss faster. Keep enabled.',
        'Pacing Profile': 'Pacing algorithm for outgoing packets.'
    };

    /* ─── Command Templates ──────────────────────────────────────── */
    function getCommandString(category, name, value) {
        switch (category) {
            case 'nic':
                return `Set-NetAdapterAdvancedProperty -Name "${currentNic}" -DisplayName "${name}" -DisplayValue "${value}"`;
            case 'netsh':
                return `netsh int tcp set global ${name}=${value}`;
            case 'registry-interface': {
                const guidShort = currentGuid ? currentGuid : '{GUID}';
                return `Set-ItemProperty -Path "HKLM:\\...\\Interfaces\\${guidShort}" -Name "${name}" -Value ${value} -Type DWord`;
            }
            case 'registry-system': {
                const pathMap = {
                    'NetworkThrottlingIndex': 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile',
                    'SystemResponsiveness': 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile',
                    'DefaultTTL': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'MaxUserPort': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'TcpTimedWaitDelay': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'EnablePMTUDiscovery': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'PowerThrottlingOff': 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling',
                    'SackOpts': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'Tcp1323Opts': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'GlobalMaxTcpWindowSize': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'TcpWindowSize': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'DisableTaskOffload': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'EnableDCA': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'EnableTCPA': 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
                    'NonBestEffortLimit': 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Psched',
                };
                const p = pathMap[name] || 'HKLM:\\...';
                return `Set-ItemProperty -Path "${p}" -Name "${name}" -Value ${value} -Type DWord`;
            }
            default:
                return '';
        }
    }

    /* ─── Tooltip Helper ─────────────────────────────────────────── */
    function getTooltip(name) {
        return TOOLTIPS[name] || '';
    }

    function tooltipIcon(name) {
        const tip = getTooltip(name);
        if (!tip) return '';
        return `<span class="tooltip-trigger" tabindex="0" aria-label="${escapeAttr(tip)}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            <span class="tooltip-bubble">${escapeHtml(tip)}</span>
        </span>`;
    }

    /* ─── Recommended Helper ─────────────────────────────────────── */
    function getRecommendedValue(category, name) {
        const rec = RECOMMENDED[category];
        if (!rec) return null;
        return rec[name] !== undefined ? String(rec[name]) : null;
    }

    function recBadge(category, name) {
        const val = getRecommendedValue(category, name);
        if (val === null) return '';
        return `<span class="rec-badge"><svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>${escapeHtml(val)}</span>`;
    }

    /* ─── Regedit Jump Icon ──────────────────────────────────────── */
    function regeditIcon(regPath, valueName) {
        if (!regPath) return '<span class="regedit-placeholder"></span>';
        const title = valueName ? `Open in Regedit: ${regPath}\\${valueName}` : `Open in Regedit: ${regPath}`;
        return `<button class="btn-regedit" data-regpath="${escapeAttr(regPath)}" title="${escapeAttr(title)}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                <polyline points="15 3 21 3 21 9"/>
                <line x1="10" y1="14" x2="21" y2="3"/>
            </svg>
        </button>`;
    }

    function wireRegeditButtons() {
        document.querySelectorAll('.btn-regedit').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const regPath = btn.dataset.regpath;
                if (!regPath) return;
                btn.classList.add('regedit-loading');
                await window.netTune.openInRegedit(regPath);
                setTimeout(() => btn.classList.remove('regedit-loading'), 600);
            });
        });
    }

    function getNetshRegistryPath(netshKey) {
        const map = {
            'autotuninglevel': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'ecncapability': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'timestamps': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'rss': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'chimney': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'rsc': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'nonsackrttresiliency': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'maxsynretransmissions': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
            'initialRto': 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
        };
        return map[netshKey] || '';
    }

    /* ─── Latency Monitor ────────────────────────────────────────── */
    function startLatencyMonitor() {
        stopLatencyMonitor();
        latencyPaused = false;
        latencyBuffer = [];
        const monitorEl = document.getElementById('latency-monitor');
        if (monitorEl) {
            monitorEl.classList.remove('hidden');
            monitorEl.removeEventListener('click', toggleLatencyPopup);
            monitorEl.addEventListener('click', toggleLatencyPopup);
        }
        // Immediate first ping
        pingAndRender();
        latencyInterval = setInterval(pingAndRender, LATENCY_POLL_MS);
    }

    async function pingAndRender() {
        if (latencyPaused) return;
        try {
            const res = await window.netTune.benchmark(latencyTarget, 2);
            if (res.ok && res.benchmark && res.benchmark.avgLatency > 0) {
                const ms = parseFloat(res.benchmark.avgLatency.toFixed(1));
                latencyBuffer.push(ms);
                if (latencyBuffer.length > LATENCY_MAX_POINTS) latencyBuffer.shift();
                updateLatencyUI(ms);
            } else {
                updateLatencyUI(null); // offline
            }
        } catch {
            updateLatencyUI(null);
        }
    }

    function updateLatencyUI(currentMs) {
        const valEl = document.getElementById('latency-value');
        const dotEl = document.getElementById('latency-dot');
        if (!valEl) return;

        if (currentMs === null) {
            valEl.textContent = '--';
            valEl.className = 'latency-value';
            if (dotEl) dotEl.className = 'latency-dot offline';
            return;
        }

        valEl.textContent = currentMs;
        // Color coding: green < 10ms, amber < 50ms, red >= 50ms
        if (currentMs < 10) {
            valEl.className = 'latency-value';
            if (dotEl) dotEl.className = 'latency-dot';
        } else if (currentMs < 50) {
            valEl.className = 'latency-value amber';
            if (dotEl) dotEl.className = 'latency-dot amber';
        } else {
            valEl.className = 'latency-value red';
            if (dotEl) dotEl.className = 'latency-dot red';
        }

        renderSparkline(latencyBuffer);

        // Update popup if open
        const popup = document.getElementById('latency-popup');
        if (popup && !popup.classList.contains('hidden')) {
            renderPopupSparkline();
            updatePopupStats();
        }
    }

    function renderSparkline(data) {
        const lineEl = document.getElementById('spark-line');
        const fillEl = document.getElementById('spark-fill');
        if (!lineEl || !fillEl || data.length < 2) {
            if (lineEl) lineEl.setAttribute('points', '');
            if (fillEl) fillEl.setAttribute('d', '');
            return;
        }

        const w = 120, h = 28, pad = 2;
        const maxVal = Math.max(...data) * 1.15 || 1; // 15% headroom
        const minVal = Math.min(...data) * 0.85 || 0;
        const range = maxVal - minVal || 1;

        const points = data.map((v, i) => {
            const x = (i / (LATENCY_MAX_POINTS - 1)) * w;
            const y = h - pad - ((v - minVal) / range) * (h - pad * 2);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        });

        lineEl.setAttribute('points', points.join(' '));

        // Fill path: start at bottom-left, go through data, close at bottom-right
        const first = points[0].split(',');
        const last = points[points.length - 1].split(',');
        fillEl.setAttribute('d',
            `M${first[0]},${h} L${points.join(' L')} L${last[0]},${h} Z`);
    }

    function stopLatencyMonitor() {
        if (latencyInterval) {
            clearInterval(latencyInterval);
            latencyInterval = null;
        }
    }

    function pauseLatencyMonitor() { latencyPaused = true; }
    function resumeLatencyMonitor() { latencyPaused = false; }

    function toggleLatencyPopup() {
        let popup = document.getElementById('latency-popup');
        if (popup && !popup.classList.contains('hidden')) {
            popup.classList.add('hidden');
            return;
        }
        if (!popup) {
            const monitorEl = document.getElementById('latency-monitor');
            if (!monitorEl) return;
            popup = document.createElement('div');
            popup.id = 'latency-popup';
            popup.className = 'latency-popup';
            popup.innerHTML = `
                <div class="latency-popup-header">
                    <h4>Live Latency Monitor</h4>
                    <button class="latency-popup-close" title="Close">&times;</button>
                </div>
                <div class="latency-popup-graph">
                    <svg id="latency-popup-svg" viewBox="0 0 308 76" preserveAspectRatio="none">
                        <defs>
                            <linearGradient id="popup-spark-grad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stop-color="var(--accent-cyan)" stop-opacity="0.25"/>
                                <stop offset="100%" stop-color="var(--accent-cyan)" stop-opacity="0"/>
                            </linearGradient>
                        </defs>
                        <path id="popup-spark-fill" d="" fill="url(#popup-spark-grad)" />
                        <polyline id="popup-spark-line" points="" fill="none" stroke="var(--accent-cyan)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
                    </svg>
                </div>
                <div class="latency-popup-stats">
                    <div class="latency-stat"><div id="lp-current" class="latency-stat-value">--</div><div class="latency-stat-label">Current</div></div>
                    <div class="latency-stat"><div id="lp-avg" class="latency-stat-value">--</div><div class="latency-stat-label">Avg</div></div>
                    <div class="latency-stat"><div id="lp-min" class="latency-stat-value">--</div><div class="latency-stat-label">Min</div></div>
                    <div class="latency-stat"><div id="lp-max" class="latency-stat-value">--</div><div class="latency-stat-label">Max</div></div>
                </div>
            `;
            monitorEl.appendChild(popup);
            popup.querySelector('.latency-popup-close').addEventListener('click', (e) => {
                e.stopPropagation();
                popup.classList.add('hidden');
            });
            // Stop clicks inside popup from toggling
            popup.addEventListener('click', (e) => e.stopPropagation());
        }
        popup.classList.remove('hidden');
        renderPopupSparkline();
        updatePopupStats();
    }

    function renderPopupSparkline() {
        const lineEl = document.getElementById('popup-spark-line');
        const fillEl = document.getElementById('popup-spark-fill');
        if (!lineEl || !fillEl || latencyBuffer.length < 2) return;

        const w = 308, h = 76, pad = 4;
        const maxVal = Math.max(...latencyBuffer) * 1.15 || 1;
        const minVal = Math.min(...latencyBuffer) * 0.85 || 0;
        const range = maxVal - minVal || 1;

        const points = latencyBuffer.map((v, i) => {
            const x = (i / (LATENCY_MAX_POINTS - 1)) * w;
            const y = h - pad - ((v - minVal) / range) * (h - pad * 2);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        });

        lineEl.setAttribute('points', points.join(' '));
        const first = points[0].split(',');
        const last = points[points.length - 1].split(',');
        fillEl.setAttribute('d',
            `M${first[0]},${h} L${points.join(' L')} L${last[0]},${h} Z`);
    }

    function updatePopupStats() {
        if (latencyBuffer.length === 0) return;
        const cur = latencyBuffer[latencyBuffer.length - 1];
        const avg = (latencyBuffer.reduce((a, b) => a + b, 0) / latencyBuffer.length).toFixed(1);
        const min = Math.min(...latencyBuffer).toFixed(1);
        const max = Math.max(...latencyBuffer).toFixed(1);
        const el = (id) => document.getElementById(id);
        if (el('lp-current')) el('lp-current').textContent = cur;
        if (el('lp-avg')) el('lp-avg').textContent = avg;
        if (el('lp-min')) el('lp-min').textContent = min;
        if (el('lp-max')) el('lp-max').textContent = max;
    }

    /* ─── Init ────────────────────────────────────────────────────── */
    async function init() {
        isAdmin = await window.netTune.isAdmin();
        updateAdminUI();
        await loadNics();

        dom.btnRefresh.addEventListener('click', loadNics);
        dom.btnBackup.addEventListener('click', onBackup);
        dom.btnRestore.addEventListener('click', onRestore);
        dom.btnDiscard.addEventListener('click', discardChanges);
        dom.btnApplyChanges.addEventListener('click', applyDirtyChanges);

        dom.nicSelect.addEventListener('change', async () => {
            currentNic = dom.nicSelect.value;
            const sel = dom.nicSelect.selectedOptions[0];
            currentGuid = sel ? (sel.dataset.guid || '') : '';
            updateButtonStates();
            if (currentNic) await loadAllSettings();
        });

        document.querySelectorAll('.tab').forEach(tab => {
            tab.addEventListener('click', () => {
                document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                activeTab = tab.dataset.tab;
                renderCurrentTab();
            });
        });

        document.querySelectorAll('.preset-pill').forEach(pill => {
            pill.addEventListener('click', () => onPresetClick(pill.dataset.preset));
        });

        window.netTune.onLog((entry) => {
            // Suppress benchmark toasts from the latency monitor's background pings
            if (latencyInterval && !latencyPaused && entry.message &&
                (entry.message.startsWith('Running: Benchmark') || entry.message.startsWith('Benchmark:'))) {
                return;
            }
            addLogEntry(entry.level, entry.message, entry.timestamp);
        });

        initDragHandle();
    }

    /* ─── Drag Handle Setup ────────────────────────────────────── */
    function initDragHandle() {
        const handle = dom.applyBar.querySelector('.drag-handle');
        if (!handle) return;

        let isDragging = false;
        let offsetX = 0, offsetY = 0;

        handle.addEventListener('mousedown', (e) => {
            isDragging = true;
            const rect = dom.applyBar.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
            dom.applyBar.classList.add('dragging');
            // Remove the centered transform when dragging
            dom.applyBar.style.transform = 'none';
            dom.applyBar.style.left = rect.left + 'px';
            dom.applyBar.style.top = rect.top + 'px';
            dom.applyBar.style.bottom = 'auto';
            e.preventDefault();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            const x = Math.max(0, Math.min(window.innerWidth - dom.applyBar.offsetWidth, e.clientX - offsetX));
            const y = Math.max(0, Math.min(window.innerHeight - dom.applyBar.offsetHeight, e.clientY - offsetY));
            dom.applyBar.style.left = x + 'px';
            dom.applyBar.style.top = y + 'px';
        });

        document.addEventListener('mouseup', () => {
            if (isDragging) {
                isDragging = false;
                dom.applyBar.classList.remove('dragging');
            }
        });
    }

    function resetApplyBarPosition() {
        dom.applyBar.style.transform = '';
        dom.applyBar.style.left = '';
        dom.applyBar.style.top = '';
        dom.applyBar.style.bottom = '';
    }

    /* ─── Admin UI ────────────────────────────────────────────────── */
    function updateAdminUI() {
        const chip = dom.adminStatus;
        const label = chip.querySelector('.chip-label');
        if (isAdmin) {
            chip.className = 'admin-chip admin';
            label.textContent = 'Administrator';
            dom.adminBanner.classList.add('hidden');
        } else {
            chip.className = 'admin-chip not-admin';
            label.textContent = 'Not Admin';
            dom.adminBanner.classList.remove('hidden');
        }
    }

    /* ─── NIC Loader ──────────────────────────────────────────────── */
    async function loadNics() {
        dom.btnRefresh.classList.add('spinning');
        dom.nicSelect.disabled = true;
        dom.nicSelect.innerHTML = '<option value="">Loading...</option>';

        const result = await window.netTune.listNics();
        dom.btnRefresh.classList.remove('spinning');

        if (!result.ok || !result.results || result.results.length === 0) {
            dom.nicSelect.innerHTML = '<option value="">No adapters found</option>';
            updateButtonStates();
            return;
        }

        let html = '<option value="">Select an adapter...</option>';
        let firstUpAdapter = '';
        let firstUpGuid = '';

        for (const nic of result.results) {
            const status = nic.status === 'Up' ? '[Up]' : '[--]';
            html += `<option value="${escapeAttr(nic.name)}" data-guid="${escapeAttr(nic.guid || '')}">${status} ${escapeHtml(nic.name)} — ${escapeHtml(nic.description)} (${escapeHtml(nic.linkSpeed || 'N/A')})</option>`;
            if (!firstUpAdapter && nic.status === 'Up') {
                firstUpAdapter = nic.name;
                firstUpGuid = nic.guid || '';
            }
        }

        dom.nicSelect.innerHTML = html;
        dom.nicSelect.disabled = false;

        if (firstUpAdapter) {
            dom.nicSelect.value = firstUpAdapter;
            currentNic = firstUpAdapter;
            currentGuid = firstUpGuid;
            updateButtonStates();
            await loadAllSettings();
        } else {
            updateButtonStates();
        }
    }

    /* ─── Load All Settings ──────────────────────────────────────── */
    async function loadAllSettings() {
        if (!currentNic) return;
        setBusy(true);
        // Start latency monitor on first settings load
        if (!latencyInterval && currentNic) startLatencyMonitor();
        if (activeTab !== 'optimizer') {
            dom.panelTitle.textContent = 'Loading settings...';
            dom.panelContent.innerHTML = '<div class="loading-state"><div class="spinner-lg"></div><p>Reading adapter, TCP/IP, registry and power settings...</p></div>';
        }

        const result = await window.netTune.getAllSettings(currentNic);
        setBusy(false);

        if (!result.ok && (!result.results || result.results.length === 0)) {
            renderError(result.errors || ['Failed to load settings']);
            return;
        }

        if (result.guid) currentGuid = result.guid;
        if (result.nicDriverRegPath) nicDriverRegPath = result.nicDriverRegPath;

        allSettings = { nic: [], netsh: [], 'registry-interface': [], 'registry-system': [], power: [] };
        for (const s of (result.results || [])) {
            const cat = s.category || 'nic';
            if (allSettings[cat]) allSettings[cat].push(s);
        }

        const totalCount = allSettings.nic.length + allSettings.netsh.length +
            allSettings['registry-interface'].length + allSettings['registry-system'].length +
            allSettings.power.length;
        document.getElementById('tab-count-manual').textContent = totalCount || '';

        if (activeTab !== 'optimizer') {
            renderCurrentTab();
        }
    }

    /* ─── Render Current Tab ─────────────────────────────────────── */
    function renderCurrentTab() {
        switch (activeTab) {
            case 'manual': renderManualTab(); break;
            case 'optimizer': renderOptimizerTab(); break;
        }
    }

    function renderManualTab() {
        const counts = allSettings.nic.length + allSettings.netsh.length + allSettings['registry-interface'].length + allSettings['registry-system'].length + allSettings.power.length;
        if (counts === 0) {
            dom.panelContent.innerHTML = '<div class="empty-state"><p>No settings found. Select an adapter.</p></div>';
            dom.panelTitle.textContent = 'Manual Tuning'; dom.panelCount.textContent = ''; return;
        }

        dom.panelTitle.textContent = 'Manual Tuning';
        dom.panelCount.textContent = `${counts} total settings`;

        let html = '';
        html += renderNicTableHTML(allSettings.nic);
        html += renderNetshTableHTML(allSettings.netsh);
        html += renderRegistryTableHTML([...allSettings['registry-interface'], ...allSettings['registry-system']]);
        html += renderPowerTableHTML(allSettings.power);

        dom.panelContent.innerHTML = html;
        wireEditControls();
        wireRegeditButtons();
    }

    /* ─── Auto-Optimizer Tab — Signal Probe Analyzer ────────────── */
    let azElapsedTimer = null;
    let azStartTime = 0;

    function renderOptimizerTab() {
        if (!currentNic) {
            dom.panelContent.innerHTML = '<div class="empty-state"><p>Select a network adapter to open the Analyzer</p></div>';
            dom.panelTitle.textContent = 'Network Analyzer'; dom.panelCount.textContent = ''; return;
        }

        dom.panelTitle.textContent = 'Network Analyzer';
        dom.panelCount.textContent = '';

        const html = `
            <div class="az-panel">
                <!-- Zone 1: Progress Header -->
                <div id="az-progress" class="az-progress hidden">
                    <div class="az-progress-track">
                        <div id="az-dots" class="az-progress-dots"></div>
                    </div>
                    <div class="az-progress-info">
                        <span id="az-step-label" class="az-step-label">Preparing...</span>
                        <span id="az-timer" class="az-timer">00:00</span>
                    </div>
                </div>

                <!-- Zone 2: Analysis Module -->
                <div id="az-module" class="az-module" data-phase="idle">
                    <div id="az-idle" class="az-idle">
                        <div class="az-module-icon">
                            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--accent-cyan)" stroke-width="1.5">
                                <circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/><path d="M16 12l-4-4-4 4"/>
                            </svg>
                        </div>
                        <h3 class="az-module-title">Network Performance Analyzer</h3>
                        <p class="az-module-desc">Benchmarks each setting against your baseline, measuring real latency impact.</p>
                        <div class="az-config">
                            <div class="az-config-field">
                                <label>Target</label>
                                <input type="text" id="opt-target" value="1.1.1.1" placeholder="1.1.1.1" />
                            </div>
                            <div class="az-config-field">
                                <label>Pings</label>
                                <select id="opt-pings">
                                    <option value="15">15</option>
                                    <option value="30" selected>30</option>
                                    <option value="50">50</option>
                                </select>
                            </div>
                            <button id="btn-start-optimizer" class="az-btn-start">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <polygon points="5 3 19 12 5 21 5 3"/>
                                </svg>
                                Analyze
                            </button>
                        </div>
                    </div>

                    <div id="az-active" class="az-active hidden">
                        <div class="az-active-header">
                            <div class="az-pulse-dot"></div>
                            <span id="az-active-label" class="az-active-label">ANALYZING</span>
                            <span id="az-active-setting" class="az-active-setting">--</span>
                            <button id="btn-stop-optimizer" class="az-btn-stop" title="Stop">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>
                            </button>
                        </div>
                        <div class="az-comparison">
                            <div class="az-comp-col az-comp-current">
                                <div class="az-comp-label">CURRENT</div>
                                <div id="az-cur-value" class="az-comp-value">--</div>
                                <div id="az-cur-ms" class="az-comp-ms">-- ms</div>
                            </div>
                            <div class="az-comp-vs">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2" opacity="0.5">
                                    <line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>
                                </svg>
                            </div>
                            <div class="az-comp-col az-comp-probe">
                                <div class="az-comp-label">PROBING</div>
                                <div id="az-prb-value" class="az-comp-value">--</div>
                                <div id="az-prb-ms" class="az-comp-ms">-- ms</div>
                            </div>
                        </div>
                        <div class="az-live-stats">
                            <div class="az-live-stat">
                                <div class="az-live-stat-value" id="az-baseline-ms">--</div>
                                <div class="az-live-stat-label">Baseline</div>
                            </div>
                            <div class="az-live-stat">
                                <div class="az-live-stat-value" id="az-measured-ms">--</div>
                                <div class="az-live-stat-label">Measured</div>
                            </div>
                            <div class="az-live-stat">
                                <div class="az-live-stat-value" id="az-delta-ms">--</div>
                                <div class="az-live-stat-label">Delta</div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Zone 3: Results Timeline -->
                <div id="az-timeline" class="az-timeline hidden">
                    <div class="az-timeline-header">
                        <span class="az-timeline-title">Analysis Results</span>
                        <span id="az-timeline-count" class="az-timeline-count">0 / 0</span>
                    </div>
                    <div id="az-timeline-feed" class="az-timeline-feed"></div>
                </div>

                <div id="opt-results-area"></div>
            </div>
        `;
        dom.panelContent.innerHTML = html;

        document.getElementById('btn-start-optimizer').onclick = startOptimizer;
    }

    /* ─── Analyzer UI Helpers ────────────────────────────────────── */
    function azShowActive(totalSteps) {
        const idle = document.getElementById('az-idle');
        const active = document.getElementById('az-active');
        const progress = document.getElementById('az-progress');
        const timeline = document.getElementById('az-timeline');
        if (idle) idle.classList.add('hidden');
        if (active) active.classList.remove('hidden');
        if (progress) progress.classList.remove('hidden');
        if (timeline) timeline.classList.remove('hidden');

        // Build dots
        const dotsEl = document.getElementById('az-dots');
        if (dotsEl) {
            let dots = '';
            for (let i = 0; i < totalSteps; i++) {
                dots += '<div class="az-dot" data-index="' + i + '"></div>';
            }
            dotsEl.innerHTML = dots;
        }

        // Wire stop button
        const stopBtn = document.getElementById('btn-stop-optimizer');
        if (stopBtn) stopBtn.onclick = stopOptimizer;

        // Start elapsed timer
        azStartTime = Date.now();
        if (azElapsedTimer) clearInterval(azElapsedTimer);
        azElapsedTimer = setInterval(() => {
            const el = document.getElementById('az-timer');
            if (!el) return;
            const sec = Math.floor((Date.now() - azStartTime) / 1000);
            const m = String(Math.floor(sec / 60)).padStart(2, '0');
            const s = String(sec % 60).padStart(2, '0');
            el.textContent = m + ':' + s;
        }, 1000);
    }

    function azShowIdle() {
        const idle = document.getElementById('az-idle');
        const active = document.getElementById('az-active');
        const progress = document.getElementById('az-progress');
        if (idle) idle.classList.remove('hidden');
        if (active) active.classList.add('hidden');
        if (progress) progress.classList.add('hidden');
        if (azElapsedTimer) { clearInterval(azElapsedTimer); azElapsedTimer = null; }
    }

    function azUpdateProgress(stepIndex, totalSteps, settingName) {
        // Update dots
        document.querySelectorAll('.az-dot').forEach((dot, i) => {
            if (i < stepIndex) dot.className = 'az-dot az-dot-done';
            else if (i === stepIndex) dot.className = 'az-dot az-dot-active';
            else dot.className = 'az-dot';
        });
        // Update step label
        const label = document.getElementById('az-step-label');
        if (label) label.textContent = (stepIndex + 1) + ' / ' + totalSteps + '  ' + settingName;
        // Update timeline count
        const count = document.getElementById('az-timeline-count');
        if (count) count.textContent = stepIndex + ' / ' + totalSteps;
    }

    function azSetModule(settingName, currentVal, probeVal, baselineMs) {
        const el = (id) => document.getElementById(id);
        if (el('az-active-setting')) el('az-active-setting').textContent = settingName;
        if (el('az-cur-value')) el('az-cur-value').textContent = currentVal;
        if (el('az-prb-value')) el('az-prb-value').textContent = probeVal;
        if (el('az-cur-ms')) el('az-cur-ms').textContent = baselineMs + ' ms';
        if (el('az-prb-ms')) el('az-prb-ms').textContent = '-- ms';
        if (el('az-baseline-ms')) el('az-baseline-ms').textContent = baselineMs + ' ms';
        if (el('az-measured-ms')) el('az-measured-ms').textContent = '-- ms';
        if (el('az-delta-ms')) { el('az-delta-ms').textContent = '--'; el('az-delta-ms').style.color = ''; }
        if (el('az-active-label')) el('az-active-label').textContent = 'ANALYZING';
    }

    function azSetMeasured(measuredMs, delta) {
        const el = (id) => document.getElementById(id);
        if (el('az-prb-ms')) el('az-prb-ms').textContent = measuredMs + ' ms';
        if (el('az-measured-ms')) el('az-measured-ms').textContent = measuredMs + ' ms';
        if (el('az-delta-ms')) {
            const d = parseFloat(delta);
            el('az-delta-ms').textContent = (d > 0 ? '+' : '') + delta + 'ms';
            el('az-delta-ms').style.color = d < 0 ? 'var(--success)' : d > 0 ? 'var(--error)' : 'var(--text-muted)';
        }
    }

    function azAddTimelineRow(setting, originalVal, testedVal, baselineStr, measuredStr, deltaHtml, actionHtml, type) {
        const feed = document.getElementById('az-timeline-feed');
        if (!feed) return;
        const borderClass = type === 'kept' ? 'az-row-kept' : type === 'reverted' ? 'az-row-reverted' : type === 'confirmed' ? 'az-row-confirmed' : 'az-row-skip';
        const row = document.createElement('div');
        row.className = 'az-row ' + borderClass;
        row.innerHTML =
            '<div class="az-row-name">' + escapeHtml(setting) + '</div>' +
            '<div class="az-row-vals">' + escapeHtml(originalVal) + ' <span class="az-row-arrow">&rarr;</span> ' + escapeHtml(testedVal) + '</div>' +
            '<div class="az-row-bench">' + escapeHtml(baselineStr) + ' <span class="az-row-arrow">&rarr;</span> ' + measuredStr + '</div>' +
            '<div class="az-row-delta">' + deltaHtml + '</div>' +
            '<div class="az-row-action">' + actionHtml + '</div>';
        // Newest on top
        feed.insertBefore(row, feed.firstChild);
        // Animate
        requestAnimationFrame(() => row.classList.add('az-row-visible'));
    }

    /* ─── Auto-Optimizer Engine ────────────────────────────────────── */
    let optAbortController = null;

    /** Ping-poll until target responds. Returns true if up, false if timed-out.
     *  onProgress(attempt, elapsedMs) is called after each failed attempt — use it to show
     *  a live countdown in the UI without coupling waitForNetwork to DOM details. */
    async function waitForNetwork(targetIp, signal, maxAttempts = 15, intervalMs = 2000, onProgress = null) {
        const startTime = Date.now();
        for (let i = 0; i < maxAttempts; i++) {
            if (signal && signal.aborted) return false;

            const linkState = await window.netTune.getLinkStatus(currentNic);
            if (linkState === 'Disconnected' || linkState === 'Not Present') {
                if (onProgress) onProgress('waitingForCable', Date.now() - startTime);
                await new Promise(r => setTimeout(r, intervalMs));
                i--; // pause attempt counter while unplugged
                continue;
            }

            try {
                const res = await window.netTune.benchmark(targetIp, 2);
                if (res.ok && res.benchmark && res.benchmark.avgLatency > 0) return true;
            } catch { /* ignore */ }
            if (onProgress) onProgress(i + 1, Date.now() - startTime);
            await new Promise(r => setTimeout(r, intervalMs));
        }
        return false;
    }

    /** Find a setting object from allSettings. Returns { setting, editKey } or null. */
    function findSetting(category, name) {
        const arr = allSettings[category];
        if (!arr || arr.length === 0) return null;
        let setting = null;
        if (category === 'nic') {
            setting = arr.find(s => s.displayName === name)
                || arr.find(s => s.displayName.toLowerCase().includes(name.toLowerCase()));
        } else if (category === 'netsh') {
            // Some netsh settings (like timestamps) do not get a netshKey parsed properly
            setting = arr.find(s => (s.netshKey || '').toLowerCase() === name.toLowerCase())
                || arr.find(s => s.displayName.toLowerCase().includes(name.toLowerCase()));
        } else {
            setting = arr.find(s => s.displayName === name);
        }
        if (!setting) return null;
        const editKey = category === 'netsh' ? (setting.netshKey || name) : setting.displayName;
        return { setting, editKey };
    }

    /** Resolve the actual value to send for a test, trying multiple targets if provided. */
    function resolveTestValue(setting, targetValues) {
        const targets = Array.isArray(targetValues) ? targetValues : [targetValues];
        if (setting.validValues && setting.validValues.length > 0) {
            for (const target of targets) {
                let m = setting.validValues.find(v => v != null && v.toLowerCase() === target.toLowerCase());
                if (m) return m;
                m = setting.validValues.find(v => v != null && v.toLowerCase().startsWith(target.toLowerCase()));
                if (m) return m;
            }
            return null;
        }
        return targets[0];
    }

    async function startOptimizer() {
        const targetIp = document.getElementById('opt-target').value.trim() || '1.1.1.1';
        const pingsNum = parseInt(document.getElementById('opt-pings').value || '30', 10);

        optAbortController = new AbortController();
        const signal = optAbortController.signal;
        pauseLatencyMonitor();

        let bestScore = 0, bestLatency = 0;
        let initialScore = 0, initialLatency = 0;
        let keptCount = 0, revertedCount = 0;

        try {
            /* ══ BASELINE ══════════════════════════════════════════ */
            addLogEntry('info', 'Analyzer started \u2014 target: ' + targetIp + ', pings: ' + pingsNum);

            const baseRes = await window.netTune.benchmark(targetIp, pingsNum);
            if (signal.aborted) throw new Error('Aborted');
            if (!baseRes.ok || !baseRes.benchmark) {
                const msg = baseRes.errors?.[0] || 'Baseline failed \u2014 check target IP';
                addLogEntry('error', 'Baseline failed: ' + msg);
                throw new Error(msg);
            }

            const bl = baseRes.benchmark;
            bestScore = bl.score; bestLatency = bl.avgLatency;
            initialScore = bl.score; initialLatency = bl.avgLatency;

            /* ══ TEST QUEUE ══════════════════════════════════════════ */
            const tests = [
                { cat: 'registry-interface', name: 'TcpNoDelay', targets: ['1'], dropsLink: false, why: 'Disables Nagle algorithm' },
                { cat: 'registry-interface', name: 'TcpAckFrequency', targets: ['1'], dropsLink: false, why: 'ACK every packet' },
                { cat: 'netsh', name: 'timestamps', targets: ['disabled'], dropsLink: false, why: 'Removes 12-byte TCP overhead' },
                { cat: 'registry-interface', name: 'TcpDelAckTicks', targets: ['0'], dropsLink: false, why: 'Eliminates delayed ACK timer' },
                { cat: 'netsh', name: 'rsc', targets: ['disabled'], dropsLink: false, why: 'Disables coalescing delay' },
                { cat: 'registry-system', name: 'NetworkThrottlingIndex', targets: ['4294967295'], dropsLink: false, why: 'Removes multimedia throttle' },
                { cat: 'registry-system', name: 'SystemResponsiveness', targets: ['0'], dropsLink: false, why: 'Max network thread priority' },
                { cat: 'netsh', name: 'autotuninglevel', targets: ['disabled'], dropsLink: false, why: 'Stops variable window sizing' },
                { cat: 'netsh', name: 'ecncapability', targets: ['disabled'], dropsLink: false, why: 'Removes ECN overhead' },
                { cat: 'nic', name: 'Interrupt Moderation', targets: ['Disabled', 'Off'], dropsLink: true, why: 'Stops interrupt batching' },
                { cat: 'nic', name: 'Flow Control', targets: ['Disabled', 'Off'], dropsLink: true, why: 'Prevents pause frames' },
                { cat: 'nic', name: 'Energy Efficient Ethernet', targets: ['Disabled', 'Off'], dropsLink: true, why: 'Eliminates wake-up delay' },
                { cat: 'nic', name: 'Large Send Offload V2 (IPv4)', targets: ['Disabled', 'Off'], dropsLink: true, why: 'Stops packet batching' },
                { cat: 'nic', name: 'Large Send Offload V2 (IPv6)', targets: ['Disabled', 'Off'], dropsLink: true, why: 'Stops packet batching' },
            ];

            // Show analyzer UI
            azShowActive(tests.length);
            azUpdateProgress(0, tests.length, 'Baseline: ' + bl.avgLatency + 'ms');

            let pct = 5;
            const pctStep = 90 / tests.length;
            let testNum = 0;

            for (const test of tests) {
                if (signal.aborted) throw new Error('Aborted');
                testNum++;
                const label = test.name;

                /* 1 - Find setting */
                const found = findSetting(test.cat, test.name);
                if (!found) {
                    addLogEntry('warn', label + ' \u2014 not found, skipping');
                    azUpdateProgress(testNum, tests.length, label + ' (skipped)');
                    azAddTimelineRow(label, '--', '--', '--', '--', '--', 'Skipped', 'skip');
                    pct += pctStep;
                    continue;
                }
                const { setting, editKey } = found;

                /* 2 - Resolve target value */
                const resolvedTarget = resolveTestValue(setting, test.targets);
                if (!resolvedTarget) {
                    addLogEntry('warn', label + ' \u2014 target not valid, skipping');
                    azUpdateProgress(testNum, tests.length, label + ' (skipped)');
                    azAddTimelineRow(label, setting.value || '--', test.targets.join('|'), '--', '--', '--', 'Skipped', 'skip');
                    pct += pctStep;
                    continue;
                }

                /* 3 - Already at target? \u2192 probe the inverse */
                const currentVal = setting.value || '';
                const rawVal = (setting.rawValue != null) ? String(setting.rawValue) : currentVal;
                const alreadyAtTarget = currentVal.toLowerCase() === resolvedTarget.toLowerCase()
                    || rawVal.toLowerCase() === resolvedTarget.toLowerCase();

                if (alreadyAtTarget) {
                    const validVals = setting.validValues || [];
                    let probeVal = validVals.find(v => v.toLowerCase() !== resolvedTarget.toLowerCase());
                    if (!probeVal) {
                        const t = resolvedTarget.toLowerCase();
                        if (t === 'disabled' || t === 'off') probeVal = 'Enabled';
                        else if (t === 'enabled' || t === 'on') probeVal = 'Disabled';
                        else if (t === '0') probeVal = '1';
                        else if (t === '1') probeVal = '0';
                        else probeVal = null;
                    }

                    if (!probeVal) {
                        azUpdateProgress(testNum, tests.length, label + ' (no probe)');
                        azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', '--', '--', 'No probe', 'skip');
                        pct += pctStep;
                        continue;
                    }

                    // Show probe analysis in module
                    azUpdateProgress(testNum - 1, tests.length, 'Probing ' + label);
                    azSetModule(label, resolvedTarget, probeVal + ' (probe)', bestLatency);

                    const probeApplyRes = await window.netTune.setSingleSetting(currentNic, test.cat, editKey, probeVal);
                    if (signal.aborted) throw new Error('Aborted');
                    if (!probeApplyRes.ok) {
                        azUpdateProgress(testNum, tests.length, label + ' (probe failed)');
                        azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', '--', '--', 'Probe failed', 'skip');
                        pct += pctStep;
                        continue;
                    }

                    if (test.dropsLink) {
                        showReconnectOverlay(label + ' (probing)');
                        await waitForNetwork(targetIp, signal, 15, 2000, (attempt, elapsedMs) => {
                            updateReconnectOverlay(attempt === 'waitingForCable' ? 'waitingForCable' : attempt, elapsedMs);
                        });
                        hideReconnectOverlay();
                        if (signal.aborted) throw new Error('Aborted');
                    } else {
                        await new Promise(r => setTimeout(r, 1500));
                    }

                    const probeBenchRes = await window.netTune.benchmark(targetIp, pingsNum);
                    if (signal.aborted) throw new Error('Aborted');

                    await window.netTune.setSingleSetting(currentNic, test.cat, editKey, resolvedTarget);
                    if (test.dropsLink) {
                        showReconnectOverlay(label + ' (restoring)');
                        await waitForNetwork(targetIp, signal, 15, 2000, () => { });
                        hideReconnectOverlay();
                    } else {
                        await new Promise(r => setTimeout(r, 1000));
                    }

                    if (!probeBenchRes.ok || !probeBenchRes.benchmark) {
                        azUpdateProgress(testNum, tests.length, label);
                        azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', '--', '--', 'Bench fail', 'skip');
                        pct += pctStep;
                        continue;
                    }

                    const pb = probeBenchRes.benchmark;
                    const probeDelta = (pb.avgLatency - bestLatency).toFixed(2);
                    const probeDeltaNum = parseFloat(probeDelta);
                    const probeDeltaStr = probeDeltaNum > 0 ? '+' + probeDelta + 'ms' : probeDelta + 'ms';
                    azSetMeasured(pb.avgLatency, probeDelta);

                    if (pb.score >= bestScore) {
                        azUpdateProgress(testNum, tests.length, label + ' \u2714 confirmed');
                        azAddTimelineRow(label, resolvedTarget, probeVal,
                            bestLatency + 'ms', pb.avgLatency + 'ms',
                            '<span style="color:var(--success);font-weight:700">' + probeDeltaStr + '</span>',
                            '\u2714 Confirmed', 'confirmed');
                    } else {
                        azUpdateProgress(testNum, tests.length, label + ' \u26A0');
                        azAddTimelineRow(label, resolvedTarget, probeVal,
                            bestLatency + 'ms', pb.avgLatency + 'ms',
                            '<span style="color:var(--error);font-weight:700">' + probeDeltaStr + '</span>',
                            'Sub-optimal', 'reverted');
                    }
                    pct += pctStep;
                    continue;
                }

                /* 4 - Show live card + log */
                azUpdateProgress(testNum - 1, tests.length, 'Testing ' + label);
                azSetModule(label, currentVal, resolvedTarget, bestLatency);
                addLogEntry('info', 'Testing: ' + label + ' \u2014 ' + currentVal + ' \u2192 ' + resolvedTarget);

                /* 5 - Apply */
                const applyRes = await window.netTune.setSingleSetting(currentNic, test.cat, editKey, resolvedTarget);
                if (signal.aborted) throw new Error('Aborted');
                if (!applyRes.ok) {
                    const errMsg = applyRes.errors?.[0] || applyRes.results?.[0]?.message || 'Unknown error';
                    addLogEntry('error', 'Failed to apply: ' + errMsg);
                    azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', '--', '--', 'Failed', 'skip');
                    pct += pctStep;
                    continue;
                }

                /* 6 - Wait for network */
                if (test.dropsLink) {
                    showReconnectOverlay(label);
                    const up = await waitForNetwork(targetIp, signal, 15, 2000, (attempt, elapsedMs) => {
                        updateReconnectOverlay(attempt === 'waitingForCable' ? 'waitingForCable' : attempt, elapsedMs);
                    });
                    hideReconnectOverlay();
                    if (signal.aborted) throw new Error('Aborted');
                    if (!up) {
                        await window.netTune.setSingleSetting(currentNic, test.cat, editKey, rawVal);
                        showReconnectOverlay(label + ' (reverting)');
                        await waitForNetwork(targetIp, signal, 15, 2000, (attempt, elapsedMs) => {
                            updateReconnectOverlay(attempt === 'waitingForCable' ? 'waitingForCable' : attempt, elapsedMs);
                        });
                        hideReconnectOverlay();
                        azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', '--', '--', 'Network lost', 'skip');
                        pct += pctStep;
                        continue;
                    }
                } else {
                    await new Promise(r => setTimeout(r, 1500));
                }

                /* 7 - Benchmark */
                const benchRes = await window.netTune.benchmark(targetIp, pingsNum);
                if (signal.aborted) throw new Error('Aborted');
                if (!benchRes.ok || !benchRes.benchmark) {
                    addLogEntry('error', 'Benchmark failed \u2014 reverting');
                    await window.netTune.setSingleSetting(currentNic, test.cat, editKey, rawVal);
                    if (test.dropsLink) await waitForNetwork(targetIp, signal);
                    azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', '--', '--', 'Bench fail', 'skip');
                    pct += pctStep;
                    continue;
                }

                const tb = benchRes.benchmark;
                const delta = (tb.avgLatency - bestLatency).toFixed(2);
                const deltaNum = parseFloat(delta);
                const deltaStr = deltaNum > 0 ? '+' + delta + 'ms' : delta + 'ms';
                const deltaColor = deltaNum < 0 ? 'var(--success)' : deltaNum > 0 ? 'var(--error)' : 'var(--text-muted)';
                azSetMeasured(tb.avgLatency, delta);

                /* 8 - Decide: keep or revert */
                if (tb.score < bestScore) {
                    keptCount++;
                    azUpdateProgress(testNum, tests.length, label + ' \u2714 kept');
                    azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', tb.avgLatency + 'ms',
                        '<span style="color:' + deltaColor + ';font-weight:700">' + deltaStr + '</span>',
                        '\u2714 Kept', 'kept');
                    bestScore = tb.score;
                    bestLatency = tb.avgLatency;
                    setting.value = resolvedTarget;
                } else {
                    revertedCount++;
                    azUpdateProgress(testNum, tests.length, label + ' \u21A9 reverted');
                    azAddTimelineRow(label, currentVal, resolvedTarget, bestLatency + 'ms', tb.avgLatency + 'ms',
                        '<span style="color:' + deltaColor + ';font-weight:700">' + deltaStr + '</span>',
                        '\u21A9 Reverted', 'reverted');
                    const revertRes = await window.netTune.setSingleSetting(currentNic, test.cat, editKey, rawVal);
                    if (!revertRes.ok) {
                        addLogEntry('error', 'Revert failed for ' + label);
                    }
                    if (test.dropsLink) {
                        showReconnectOverlay(label + ' (reverting)');
                        await waitForNetwork(targetIp, signal, 15, 2000, (attempt, elapsedMs) => {
                            updateReconnectOverlay(attempt === 'waitingForCable' ? 'waitingForCable' : attempt, elapsedMs);
                        });
                        hideReconnectOverlay();
                    } else {
                        await new Promise(r => setTimeout(r, 1000));
                    }
                }
                pct += pctStep;
            }

            /* ══ SUMMARY ══════════════════════════════════════════ */
            azUpdateProgress(tests.length, tests.length, 'Complete');
            renderOptBeforeAfterDashboard(initialLatency, bestLatency, initialScore, bestScore, keptCount, revertedCount, tests.length);
            await loadAllSettings();

        } catch (err) {
            if (err.message === 'Aborted') {
                addLogEntry('warn', 'Analysis stopped by user');
            } else {
                addLogEntry('error', 'Analyzer error: ' + err.message);
            }
        } finally {
            azShowIdle();
            optAbortController = null;
            resumeLatencyMonitor();
        }
    }

    function addResultRow(setting, originalVal, testedVal, baseline, measured, delta, actionText) {
        // Legacy wrapper \u2014 redirect to timeline
        const type = actionText.includes('Kept') ? 'kept' : actionText.includes('Reverted') ? 'reverted' : actionText.includes('Confirmed') ? 'confirmed' : 'skip';
        azAddTimelineRow(setting, originalVal, testedVal, baseline, measured, delta, actionText, type);
    }

    function updateLiveCard(settingName, originalVal, testedVal, blLatency) {
        azSetModule(settingName, originalVal, testedVal, blLatency);
    }

    function updateLiveMeasured(measuredLatency, delta) {
        azSetMeasured(measuredLatency, delta);
    }

    function stopOptimizer() {
        if (optAbortController) optAbortController.abort();
    }

    function updateOptStatus(text, pct) {
        // Legacy \u2014 now handled by azUpdateProgress
    }

    /* ─── NIC Reconnect Overlay ─────────────────────────────────── */
    function showReconnectOverlay(settingName) {
        const card = document.getElementById('az-module');
        if (!card) return;
        hideReconnectOverlay();
        const ov = document.createElement('div');
        ov.id = 'opt-reconnect-overlay';
        ov.className = 'opt-reconnect-overlay';
        ov.innerHTML = `
            <div id="opt-rc-icon" class="opt-reconnect-icon">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M1 1l22 22"/>
                    <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/>
                    <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/>
                    <path d="M10.71 5.05A16 16 0 0 1 22.56 9"/>
                    <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/>
                    <path d="M8.53 16.11a6 6 0 0 1 6.95 0"/>
                    <line x1="12" y1="20" x2="12.01" y2="20"/>
                </svg>
            </div>
            <div class="opt-reconnect-label">Adapter bouncing for<br><strong>${escapeHtml(settingName)}</strong></div>
            <div id="opt-rc-timer" class="opt-reconnect-timer">0s</div>
            <div id="opt-rc-sub" class="opt-reconnect-sub">Waiting for adapter…</div>
        `;
        card.appendChild(ov);
    }

    function updateReconnectOverlay(state, elapsedMs) {
        const timer = document.getElementById('opt-rc-timer');
        const sub = document.getElementById('opt-rc-sub');
        const icon = document.getElementById('opt-rc-icon');
        if (!timer) return;
        const sec = Math.round(elapsedMs / 1000);
        timer.textContent = sec + 's';
        if (state === 'waitingForCable') {
            if (icon) icon.className = 'opt-reconnect-icon';
            if (sub) { sub.textContent = 'Cable disconnected — waiting…'; sub.className = 'opt-reconnect-sub'; }
        } else {
            if (icon) icon.className = 'opt-reconnect-icon reconnecting';
            if (sub) { sub.textContent = 'Reconnecting… attempt ' + state + ' / 15'; sub.className = 'opt-reconnect-sub'; }
        }
        if (sec >= 20 && sub) {
            sub.textContent += ' — taking longer than expected';
            sub.className = 'opt-reconnect-sub slow-warning';
        }
    }

    function hideReconnectOverlay() {
        const ov = document.getElementById('opt-reconnect-overlay');
        if (ov) ov.remove();
    }

    /* ─── NIC Properties Table ───────────────────────────────────── */
    function renderNicTableHTML(props) {
        if (!props || props.length === 0) return '';

        let html = `<div class="settings-card"><div style="margin-bottom:12px;"><h3 style="margin:0; font-size:16px; color:var(--text-primary);">NIC Properties</h3></div><table class="data-table"><thead><tr>
            <th>Property</th><th>Current Value</th><th>Edit</th><th>Command</th><th class="th-regedit" title="Open in Registry Editor">Reg</th>
        </tr></thead><tbody>`;

        for (const p of props) {
            const dirtyKey = `nic:${p.displayName}`;
            const isDirty = dirtySettings[dirtyKey] !== undefined;
            const dirtyVal = isDirty ? dirtySettings[dirtyKey].newValue : null;
            const effectiveVal = isDirty ? dirtyVal : p.value;
            const cmdStr = getCommandString('nic', p.displayName, effectiveVal || p.value);

            html += `<tr class="${isDirty ? 'row-dirty' : ''}">
                <td>
                    <div class="prop-header">
                        <span class="prop-name">${escapeHtml(p.displayName)}</span>
                        ${tooltipIcon(p.displayName)}
                    </div>
                    ${p.registryKeyword ? `<span class="prop-reg">${escapeHtml(p.registryKeyword)}</span>` : ''}
                    ${recBadge('nic', p.displayName)}
                </td>
                <td>
                    <span class="current-val ${isDirty ? 'old-value' : ''}">${escapeHtml(p.value || '')}</span>
                    ${isDirty ? `<span class="pending-val">→ ${escapeHtml(dirtyVal)}</span>` : ''}
                </td>
                <td class="cell-edit">${renderEditControl(p, 'nic', dirtyVal)}</td>
                <td class="cell-cmd"><code class="cmd-preview" title="${escapeAttr(cmdStr)}">${escapeHtml(cmdStr)}</code></td>
                <td class="cell-regedit">${regeditIcon(p.registryPath, p.registryKeyword)}</td>
            </tr>`;
        }

        html += '</tbody></table></div>';
        return html;
    }

    /* ─── Netsh Table — ALL editable ─────────────────────────────── */
    function renderNetshTableHTML(settings) {
        if (!settings || settings.length === 0) return '';

        let html = `<div class="settings-card"><div style="margin-bottom:12px;"><h3 style="margin:0; font-size:16px; color:var(--text-primary);">TCP/IP Tweaks (Netsh)</h3></div><table class="data-table"><thead><tr>
            <th>Setting</th><th>Current Value</th><th>Edit</th><th>Command</th><th class="th-regedit" title="Open in Registry Editor">Reg</th>
        </tr></thead><tbody>`;

        for (const s of settings) {
            // Settings without a netshKey are read-only — we don't know which netsh key to set
            const isMapped = !!s.netshKey;
            const editKey = s.netshKey || s.displayName;
            const dirtyKey = `netsh:${editKey}`;
            const isDirty = isMapped && dirtySettings[dirtyKey] !== undefined;
            const dirtyVal = isDirty ? dirtySettings[dirtyKey].newValue : null;
            const effectiveVal = isDirty ? dirtyVal : s.value;

            const validValues = isMapped ? getNetshValidValues(s.netshKey) : [];
            const cmdStr = isMapped ? getCommandString('netsh', editKey, effectiveVal || s.value) : '—';
            const tooltipName = s.displayName;
            const rowClass = isDirty ? 'row-dirty' : (!isMapped ? 'row-readonly' : '');

            html += `<tr class="${rowClass}">
                <td>
                    <div class="prop-header">
                        <span class="prop-name">${escapeHtml(s.displayName)}</span>
                        ${tooltipIcon(tooltipName)}
                    </div>
                    ${isMapped ? `<span class="prop-reg">${escapeHtml(s.netshKey)}</span>` : '<span class="prop-reg" style="color:var(--text-muted)">(read-only)</span>'}
                    ${isMapped ? recBadge('netsh', s.netshKey) : ''}
                </td>
                <td>
                    <span class="current-val ${isDirty ? 'old-value' : ''}">${escapeHtml(s.value || '')}</span>
                    ${isDirty ? `<span class="pending-val">→ ${escapeHtml(dirtyVal)}</span>` : ''}
                </td>
                <td class="cell-edit">
                    ${!isMapped
                    ? '<span class="info-label" title="This setting cannot be changed via netsh set global">🔒 Read-only</span>'
                    : validValues.length > 0
                        ? renderDropdown(editKey, 'netsh', s.value, validValues, dirtyVal)
                        : renderTextInput(editKey, 'netsh', s.value, dirtyVal)
                }
                </td>
                <td class="cell-cmd">${isMapped ? `<code class="cmd-preview" title="${escapeAttr(cmdStr)}">${escapeHtml(cmdStr)}</code>` : '<span style="color:var(--text-muted)">—</span>'}</td>
                <td class="cell-regedit">${isMapped ? regeditIcon(getNetshRegistryPath(s.netshKey), s.netshKey) : '<span class="regedit-placeholder"></span>'}</td>
            </tr>`;
        }

        html += '</tbody></table></div>';
        return html;
    }

    /* ─── Registry Table ─────────────────────────────────────────── */
    function renderRegistryTableHTML(settings) {
        if (!settings || settings.length === 0) return '';

        let html = `<div class="settings-card"><div style="margin-bottom:12px;"><h3 style="margin:0; font-size:16px; color:var(--text-primary);">Registry & System</h3></div><table class="data-table"><thead><tr>
            <th>Setting</th><th>Current Value</th><th>Edit</th><th>Command</th><th class="th-regedit" title="Open in Registry Editor">Reg</th>
        </tr></thead><tbody>`;

        for (const s of settings) {
            const dirtyKey = `${s.category}:${s.displayName}`;
            const isDirty = dirtySettings[dirtyKey] !== undefined;
            const dirtyVal = isDirty ? dirtySettings[dirtyKey].newValue : null;
            const rawVal = s.rawValue !== undefined && s.rawValue !== null ? String(s.rawValue) : '';
            const effectiveVal = isDirty ? dirtyVal : rawVal;
            const cmdStr = getCommandString(s.category, s.displayName, effectiveVal || '0');

            html += `<tr class="${isDirty ? 'row-dirty' : ''}">
                <td>
                    <div class="prop-header">
                        <span class="prop-name">${escapeHtml(s.displayName)}</span>
                        ${tooltipIcon(s.displayName)}
                    </div>
                    <span class="prop-reg">${escapeHtml(s.category === 'registry-interface' ? 'Per-Adapter' : 'System-Wide')}</span>
                    ${recBadge(s.category, s.displayName)}
                </td>
                <td>
                    <span class="current-val ${isDirty ? 'old-value' : ''}">${escapeHtml(s.value || '')}</span>
                    ${isDirty ? `<span class="pending-val">→ ${escapeHtml(dirtyVal)}</span>` : ''}
                </td>
                <td class="cell-edit">${renderTextInput(s.displayName, s.category, rawVal, dirtyVal)}</td>
                <td class="cell-cmd"><code class="cmd-preview" title="${escapeAttr(cmdStr)}">${escapeHtml(cmdStr)}</code></td>
                <td class="cell-regedit">${regeditIcon(s.registryPath, s.displayName)}</td>
            </tr>`;
        }

        html += '</tbody></table></div>';
        return html;
    }

    /* ─── Power Table ────────────────────────────────────────────── */
    function renderPowerTableHTML(settings) {
        if (!settings || settings.length === 0) return '';

        let html = `<div class="settings-card"><div style="margin-bottom:12px;"><h3 style="margin:0; font-size:16px; color:var(--text-primary);">Power Management</h3></div><table class="data-table"><thead><tr>
            <th>Setting</th><th>Current Value</th><th>Edit</th><th>Command</th>
        </tr></thead><tbody>`;

        for (const s of settings) {
            const editKey = s.displayName;
            const dirtyKey = `power:${editKey}`;
            const isDirty = dirtySettings[dirtyKey] !== undefined;
            const dirtyVal = isDirty ? dirtySettings[dirtyKey].newValue : null;
            const effectiveVal = isDirty ? dirtyVal : s.value;

            const actionCmd = isDirty && dirtyVal === 'Disabled'
                ? `Disable-NetAdapterPowerManagement -Name "${currentNic}"`
                : `Enable-NetAdapterPowerManagement -Name "${currentNic}"`;

            html += `<tr class="${isDirty ? 'row-dirty' : ''}">
                <td>
                    <div class="prop-header">
                        <span class="prop-name">${escapeHtml(s.displayName)}</span>
                        ${tooltipIcon(s.displayName)}
                    </div>
                    ${recBadge('power', s.displayName)}
                </td>
                <td>
                    <span class="current-val ${isDirty ? 'old-value' : ''}">${escapeHtml(s.value || '')}</span>
                    ${isDirty ? `<span class="pending-val">→ ${escapeHtml(dirtyVal)}</span>` : ''}
                </td>
                <td class="cell-edit">
                    ${renderDropdown(editKey, 'power', s.value, ['Enabled', 'Disabled'], dirtyVal)}
                </td>
                <td class="cell-cmd"><code class="cmd-preview" title="${escapeAttr(actionCmd)}">${escapeHtml(actionCmd)}</code></td>
            </tr>`;
        }

        html += '</tbody></table></div>';
        return html;
    }

    /* ─── Edit Controls ──────────────────────────────────────────── */
    function renderEditControl(prop, category, dirtyVal) {
        const validValues = prop.validValues || [];
        if (validValues.length > 0) {
            return renderDropdown(prop.displayName, category, prop.value, validValues, dirtyVal);
        }
        return renderTextInput(prop.displayName, category, prop.value || '', dirtyVal);
    }

    function renderDropdown(name, category, currentValue, options, dirtyVal) {
        const id = `edit-${category}-${name}`.replace(/[^a-zA-Z0-9-]/g, '_');
        const recVal = getRecommendedValue(category, name);

        let html = `<select class="edit-select" id="${id}" data-name="${escapeAttr(name)}" data-category="${escapeAttr(category)}" data-original="${escapeAttr(currentValue || '')}">`;
        for (const opt of options) {
            const selected = (dirtyVal !== null ? dirtyVal === opt : currentValue === opt) ? 'selected' : '';
            const isRec = recVal !== null && String(recVal).toLowerCase() === String(opt).toLowerCase();
            const label = isRec ? `★ ${opt}  — recommended` : opt;
            html += `<option value="${escapeAttr(opt)}" ${selected} ${isRec ? 'class="opt-recommended"' : ''}>${escapeHtml(label)}</option>`;
        }
        html += '</select>';
        return html;
    }

    function renderTextInput(name, category, currentValue, dirtyVal) {
        const id = `edit-${category}-${name}`.replace(/[^a-zA-Z0-9-]/g, '_');
        const val = dirtyVal !== null ? dirtyVal : (currentValue || '');
        const recVal = getRecommendedValue(category, name);
        const placeholder = recVal !== null ? `★ Rec: ${recVal}` : '';
        return `<input type="text" class="edit-input" id="${id}" value="${escapeAttr(val)}" placeholder="${escapeAttr(placeholder)}" data-name="${escapeAttr(name)}" data-category="${escapeAttr(category)}" data-original="${escapeAttr(currentValue || '')}" />`;
    }

    function wireEditControls() {
        document.querySelectorAll('.edit-select').forEach(el => {
            el.addEventListener('change', () => onSettingChange(el));
        });
        document.querySelectorAll('.edit-input').forEach(el => {
            el.addEventListener('change', () => onSettingChange(el));
            el.addEventListener('blur', () => onSettingChange(el));
        });
    }

    function onSettingChange(el) {
        const name = el.dataset.name;
        const category = el.dataset.category;
        const original = el.dataset.original;
        const newVal = el.value;
        const key = `${category}:${name}`;

        if (newVal === original) {
            delete dirtySettings[key];
        } else {
            dirtySettings[key] = { category, name, originalValue: original, newValue: newVal };
        }

        updateApplyBar();
        const row = el.closest('tr');
        if (row) {
            row.classList.toggle('row-dirty', newVal !== original);
            const cmdCell = row.querySelector('.cmd-preview');
            if (cmdCell) {
                const cmd = getCommandString(category, name, newVal);
                cmdCell.textContent = cmd;
                cmdCell.title = cmd;
            }
        }
    }

    /* ─── Netsh Valid Values ──────────────────────────────────────── */
    function getNetshValidValues(key) {
        const map = {
            'autotuninglevel': ['disabled', 'highlyrestricted', 'restricted', 'normal', 'experimental'],
            'ecncapability': ['disabled', 'enabled', 'default'],
            'timestamps': ['disabled', 'enabled'],
            'rss': ['disabled', 'enabled'],
            'chimney': ['disabled', 'enabled', 'automatic'],
            'rsc': ['disabled', 'enabled'],
            'nonsackrttresiliency': ['disabled', 'enabled'],
        };
        return map[key] || [];
    }

    /* ─── Apply Bar & Pending Changes ────────────────────────────── */
    function updateApplyBar() {
        const changes = Object.values(dirtySettings);
        const count = changes.length;
        const panelBody = document.getElementById('panel-content');
        const btnTogglePending = document.getElementById('btn-toggle-pending');
        const popup = document.getElementById('pending-popup');

        if (count > 0) {
            dom.applyBar.classList.remove('hidden');
            const presetLabel = activePresetName ? ` (${activePresetName} preset)` : '';
            btnTogglePending.textContent = `${count} change${count > 1 ? 's' : ''} pending${presetLabel}`;
            if (panelBody) panelBody.classList.add('has-apply-bar');

            // Populate popup
            let html = '';
            for (const c of changes) {
                const catLabel = { nic: 'NIC', netsh: 'TCP/IP', 'registry-interface': 'Registry', 'registry-system': 'Registry', power: 'Power' }[c.category] || c.category;
                html += `
                    <div class="pending-item">
                        <span class="pi-cat">${catLabel}</span>
                        <span class="pi-name" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</span>
                        <span class="pi-val">${escapeHtml(c.newValue)}</span>
                    </div>
                `;
            }
            popup.innerHTML = html;
        } else {
            dom.applyBar.classList.add('hidden');
            popup.classList.add('hidden');
            resetApplyBarPosition();
            if (panelBody) panelBody.classList.remove('has-apply-bar');
        }
    }

    // Toggle popup visibility
    document.getElementById('btn-toggle-pending')?.addEventListener('click', (e) => {
        e.stopPropagation();
        document.getElementById('pending-popup')?.classList.toggle('hidden');
    });

    // Close popup when clicking outside
    document.addEventListener('click', (e) => {
        const popup = document.getElementById('pending-popup');
        const toggleBtn = document.getElementById('btn-toggle-pending');
        if (popup && toggleBtn && !popup.classList.contains('hidden') && !popup.contains(e.target) && e.target !== toggleBtn) {
            popup.classList.add('hidden');
        }
    });

    function discardChanges() {
        dirtySettings = {};
        activePresetName = null;
        document.querySelectorAll('.preset-pill').forEach(p => p.classList.remove('active'));
        updateApplyBar();
        renderCurrentTab();
    }

    async function applyDirtyChanges() {
        if (!isAdmin) {
            addLogEntry('error', 'Administrator privileges required to apply changes.');
            return;
        }
        const changes = Object.values(dirtySettings);
        if (changes.length === 0) return;

        setBusy(true);
        dom.btnApplyChanges.classList.add('loading');

        // Auto-backup before applying
        addLogEntry('info', 'Creating backup before applying changes...');
        await window.netTune.backup(currentNic);
        addLogEntry('success', 'Backup created.');

        let successCount = 0, failCount = 0;
        let hadNicChanges = false;
        const resultLog = [];

        for (const change of changes) {
            const cmd = getCommandString(change.category, change.name, change.newValue);
            addLogEntry('info', `⟩ ${cmd}`);

            const result = await window.netTune.setSingleSetting(currentNic, change.category, change.name, change.newValue);

            const entry = {
                category: change.category,
                name: change.name,
                oldValue: change.originalValue,
                newValue: change.newValue,
                ok: false,
                message: ''
            };

            if (result.ok) {
                successCount++;
                entry.ok = true;
                entry.newValue = result.results?.[0]?.newValue || change.newValue;
                entry.message = result.results?.[0]?.message || `Set to ${change.newValue}`;
                addLogEntry('success', `✓ ${change.name} → ${entry.newValue}`);
                if (change.category === 'nic') hadNicChanges = true;
            } else {
                failCount++;
                entry.message = result.results?.[0]?.message || result.errors?.[0] || 'Unknown error';
                addLogEntry('error', `✗ ${change.name}: ${entry.message}`);
            }
            resultLog.push(entry);
        }

        // If NIC properties changed, wait for adapter to settle
        if (hadNicChanges) {
            addLogEntry('info', 'Waiting for adapter to settle after NIC changes...');
            await new Promise(r => setTimeout(r, 3000));
        }

        const wasPreset = activePresetName;
        dirtySettings = {};
        activePresetName = null;
        document.querySelectorAll('.preset-pill').forEach(p => p.classList.remove('active'));
        updateApplyBar();
        dom.btnApplyChanges.classList.remove('loading');

        addLogEntry(failCount === 0 ? 'success' : 'warn',
            `Applied ${successCount} change(s)${failCount > 0 ? `, ${failCount} failed` : ''}`);

        // Reload settings from the system
        await loadAllSettings();
        setBusy(false);

        // Show results summary
        renderResultsSummary(resultLog, successCount, failCount, wasPreset);
    }

    async function renderResultsSummary(resultLog, successCount, failCount, presetName) {
        const backupPath = await window.netTune.getBackupPath();
        const hasRegistryChanges = resultLog.some(r =>
            r.category === 'registry-system' || r.category === 'registry-interface');

        let rows = '';
        for (const r of resultLog) {
            const cls = r.ok ? 'row-success' : 'row-fail';
            const catLabel = { nic: 'NIC', netsh: 'TCP/IP', 'registry-interface': 'Registry', 'registry-system': 'Registry' }[r.category] || r.category;
            rows += `<tr class="${cls}">
                <td>${escapeHtml(r.name)}</td>
                <td><span class="old-val">${escapeHtml(r.oldValue || '(not set)')}</span></td>
                <td>${r.ok
                    ? `<span class="new-val">${escapeHtml(r.newValue)}</span>`
                    : `<span class="fail-msg">✗ ${escapeHtml(r.message)}</span>`}</td>
                <td>${catLabel}</td>
            </tr>`;
        }

        dom.panelContent.innerHTML = `
            <div class="results-summary">
                <h3>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
                        <polyline points="22 4 12 14.01 9 11.01"/>
                    </svg>
                    ${presetName ? `${presetName} Preset Applied` : 'Changes Applied'}
                </h3>

                <div class="results-stats">
                    <div class="stat-card">
                        <div class="stat-num">${successCount}</div>
                        <div class="stat-label">Succeeded</div>
                    </div>
                    ${failCount > 0 ? `
                    <div class="stat-card stat-fail">
                        <div class="stat-num">${failCount}</div>
                        <div class="stat-label">Failed</div>
                    </div>` : ''}
                    <div class="stat-card">
                        <div class="stat-num">${resultLog.length}</div>
                        <div class="stat-label">Total</div>
                    </div>
                </div>

                <table class="results-table">
                    <thead>
                        <tr>
                            <th>Setting</th>
                            <th>Previous</th>
                            <th>New Value</th>
                            <th>Type</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>

                <div class="results-footer">
                    <div class="backup-info">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                            <polyline points="7 10 12 15 17 10"/>
                            <line x1="12" y1="15" x2="12" y2="3"/>
                        </svg>
                        Backup saved to: <code>${escapeHtml(backupPath)}</code>
                    </div>
                    <div class="results-actions">
                        <button class="btn btn-sm btn-open-folder" id="btn-open-backup">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                            </svg>
                            Open Folder
                        </button>
                        ${hasRegistryChanges ? `
                        <button class="btn btn-sm btn-restart" id="btn-restart">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <polyline points="1 4 1 10 7 10"/>
                                <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>
                            </svg>
                            Restart PC
                        </button>` : ''}
                        <button class="btn btn-sm btn-back" id="btn-back-settings">â† Back to Settings</button>
                    </div>
                </div>

                ${hasRegistryChanges ? `
                <div style="margin-top:12px; padding:10px 14px; background:rgba(245,158,11,0.06); border:1px solid rgba(245,158,11,0.15); border-radius:var(--radius-md); font-size:11px; color:var(--warning);">
                    ⚠ Registry changes may require a restart to take full effect.
                </div>` : ''}
            </div>
        `;

        dom.panelTitle.textContent = 'Apply Results';
        dom.panelCount.textContent = '';

        // Wire buttons
        document.getElementById('btn-open-backup')?.addEventListener('click', () => {
            window.netTune.openFolder(backupPath);
        });
        document.getElementById('btn-restart')?.addEventListener('click', () => {
            window.netTune.restartComputer();
        });
        document.getElementById('btn-back-settings')?.addEventListener('click', () => {
            renderCurrentTab();
        });
    }

    /* ─── Preset Click — preview changes, don't apply yet ──────── */
    function onPresetClick(presetName) {
        if (!currentNic) { addLogEntry('warn', 'Select a network adapter first.'); return; }
        if (allSettings.nic.length === 0) { addLogEntry('warn', 'Settings not loaded yet.'); return; }

        const preset = PRESETS[presetName];
        if (!preset) { addLogEntry('error', `Unknown preset: ${presetName}`); return; }

        // Highlight the selected pill
        document.querySelectorAll('.preset-pill').forEach(p => p.classList.remove('active'));
        document.querySelector(`[data-preset="${presetName}"]`)?.classList.add('active');
        activePresetName = presetName;

        // Clear previous dirty state
        dirtySettings = {};
        let changeCount = 0;

        // 1. NIC properties
        if (preset.nic) {
            for (const [propName, targetVal] of Object.entries(preset.nic)) {
                const match = allSettings.nic.find(s => s.displayName === propName);
                if (!match) continue; // adapter doesn't have this property
                const currentVal = match.value || '';
                if (currentVal !== targetVal) {
                    dirtySettings[`nic:${propName}`] = {
                        category: 'nic', name: propName,
                        originalValue: currentVal, newValue: targetVal
                    };
                    changeCount++;
                }
            }
        }

        // 2. Netsh TCP globals
        if (preset.netsh) {
            for (const [key, targetVal] of Object.entries(preset.netsh)) {
                const match = allSettings.netsh.find(s => s.netshKey === key);
                if (!match) continue;
                const currentVal = match.value || '';
                if (currentVal.toLowerCase() !== targetVal.toLowerCase()) {
                    dirtySettings[`netsh:${key}`] = {
                        category: 'netsh', name: key,
                        originalValue: currentVal, newValue: targetVal
                    };
                    changeCount++;
                }
            }
        }

        // 3. Per-interface registry
        if (preset['registry-interface']) {
            for (const [key, targetVal] of Object.entries(preset['registry-interface'])) {
                const match = allSettings['registry-interface'].find(s => s.displayName === key);
                const currentRaw = match ? (match.rawValue !== undefined && match.rawValue !== null ? String(match.rawValue) : '') : '';
                const currentDisplay = match ? (match.value || '') : '';
                if (currentRaw !== targetVal && currentDisplay !== targetVal) {
                    dirtySettings[`registry-interface:${key}`] = {
                        category: 'registry-interface', name: key,
                        originalValue: currentRaw || currentDisplay, newValue: targetVal
                    };
                    changeCount++;
                }
            }
        }

        // 4. System registry
        if (preset['registry-system']) {
            for (const [key, targetVal] of Object.entries(preset['registry-system'])) {
                const match = allSettings['registry-system'].find(s => s.displayName === key);
                const currentRaw = match ? (match.rawValue !== undefined && match.rawValue !== null ? String(match.rawValue) : '') : '';
                if (currentRaw !== targetVal) {
                    dirtySettings[`registry-system:${key}`] = {
                        category: 'registry-system', name: key,
                        originalValue: currentRaw, newValue: targetVal
                    };
                    changeCount++;
                }
            }
        }

        addLogEntry('info', `${presetName} preset: ${changeCount} change(s) staged — review and click Apply`);
        updateApplyBar();
        renderCurrentTab();
    }

    /* ─── Button States ──────────────────────────────────────────── */
    function updateButtonStates() {
        const hasNic = !!dom.nicSelect.value;
        dom.btnBackup.disabled = !hasNic || busy;
        dom.btnRestore.disabled = !hasNic || busy;
        dom.btnRefresh.disabled = busy;
    }

    function setBusy(isBusy) { busy = isBusy; updateButtonStates(); }

    /* ─── Legacy Actions ─────────────────────────────────────────── */
    async function onBackup() {
        if (!currentNic) return;
        setBusy(true);
        const result = await window.netTune.backup(currentNic);
        setBusy(false);

        if (result.ok) {
            const info = result.results?.[0] || {};
            addLogEntry('success', `Backup saved: ${info.settingsCount || 0} settings`);
            dom.panelTitle.textContent = 'Backup Complete';
            dom.panelContent.innerHTML = `
                <div class="empty-state" style="gap: 16px;">
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--success)" stroke-width="1.5">
                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
                    </svg>
                    <p style="color: var(--success); font-weight: 600;">Backup saved successfully</p>
                    <p style="font-size: 11px; color: var(--text-muted); word-break: break-all;">${escapeHtml(result.backupPath || info.path || '')}</p>
                </div>`;
        } else {
            renderError(result.errors);
        }
    }

    async function onRestore() {
        if (!currentNic) return;
        setBusy(true);
        const result = await window.netTune.restore(currentNic);
        setBusy(false);

        if (result.ok !== undefined) {
            renderResultsTable(result.results || [], 'Restore');
            dom.panelTitle.textContent = result.ok ? 'Restore Complete' : 'Restore — Errors Occurred';
            setTimeout(() => loadAllSettings(), 1000);
        }
    }

    /* ─── Renderers ──────────────────────────────────────────────── */
    function renderResultsTable(results, actionName) {
        if (!results || results.length === 0) {
            dom.panelContent.innerHTML = '<div class="empty-state"><p>No results</p></div>';
            dom.panelCount.textContent = '';
            return;
        }
        dom.panelCount.textContent = `${results.length} settings`;

        let html = `<table class="data-table"><thead><tr>
            <th>Setting</th><th>Category</th><th>Status</th><th>Details</th>
        </tr></thead><tbody>`;

        for (const r of results) {
            const badgeClass = getBadgeClass(r.status);
            let details = r.message || r.reason || '';
            if (r.previousValue && r.newValue) details = `${r.previousValue} → ${r.newValue}`;
            else if (r.previousValue && r.restoredValue) details = `${r.previousValue} → ${r.restoredValue}`;

            html += `<tr>
                <td><span class="prop-name">${escapeHtml(r.displayName || '')}</span></td>
                <td><span class="prop-reg">${escapeHtml(r.category || '')}</span></td>
                <td><span class="badge ${badgeClass}">${escapeHtml(r.status || '')}</span></td>
                <td style="font-size: 11px; color: var(--text-secondary);">${escapeHtml(details)}</td>
            </tr>`;
        }

        html += '</tbody></table>';
        dom.panelContent.innerHTML = html;
    }

    function renderError(errors) {
        const list = (errors || ['Unknown error']).map(e => `<li>${escapeHtml(e)}</li>`).join('');
        dom.panelContent.innerHTML = `
            <div class="empty-state" style="gap: 12px;">
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--error)" stroke-width="1.5">
                    <circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>
                </svg>
                <ul style="list-style: none; text-align: left; color: var(--error); font-size: 12px;">${list}</ul>
            </div>`;
        dom.panelTitle.textContent = 'Error'; dom.panelCount.textContent = '';
    }

    /* ─── Log (Live HUD Toasts) ─────────────────────────────────────── */
    function addLogEntry(level, message, timestamp) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const toast = document.createElement('div');
        toast.className = `toast-card ${level}`;
        toast.innerHTML = `
            <div>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" class="toast-icon" stroke="currentColor" stroke-width="2">
                    ${level === 'success' ? '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>' :
                level === 'error' ? '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>' :
                    level === 'warn' ? '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>' :
                        '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'}
                </svg>
            </div>
            <div>${escapeHtml(message)}</div>
        `;
        container.appendChild(toast);
        // Fade out after 4s
        setTimeout(() => toast.classList.add('fade-out'), 4000);
        // Remove from DOM at 4.3s
        setTimeout(() => toast.remove(), 4300);
    }

    function clearLog() {
        const container = document.getElementById('toast-container');
        if (container) container.innerHTML = '';
    }

    /* ─── Helpers ─────────────────────────────────────────────────── */
    function getBadgeClass(status) {
        switch ((status || '').toLowerCase()) {
            case 'success': return 'badge-success';
            case 'failed': return 'badge-failed';
            case 'skipped': return 'badge-skipped';
            case 'nochange': return 'badge-nochange';
            case 'willchange': return 'badge-willchange';
            default: return 'badge-skipped';
        }
    }

    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str || '';
        return div.innerHTML;
    }

    function escapeAttr(str) {
        return (str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    document.addEventListener('DOMContentLoaded', init);
})();
