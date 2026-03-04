/**
 * @file preload.js — Electron Context Bridge
 * @summary Exposes window.netTune to renderer. No business logic lives here.
 *
 * EXPOSED API (window.netTune)
 *   listNics()                          — list adapters
 *   show(nic)                           — NIC advanced properties
 *   backup(nic)                         — save CSV backup
 *   preview(nic, {autoNegotiation})     — diff vs Gaming preset
 *   apply(nic, {autoNegotiation})       — apply Gaming preset (legacy)
 *   restore(nic)                        — restore from latest CSV backup
 *   getAllSettings(nic)                 — mega-fetch: NIC+netsh+registry+power
 *   getPresets()                        — list preset names/labels
 *   applyPreset(nic, presetName)        — apply named preset end-to-end
 *   setSingleSetting(nic,cat,name,val)  — set one setting (cat: nic|netsh|registry-interface|registry-system|power)
 *   benchmark(target, pings)           — ping-based latency benchmark
 *   openInRegedit(regPath)             — jump regedit to registry path
 *   openFolder(folderPath)             — open Explorer at path
 *   getBackupPath()                    — returns backup dir path
 *   restartComputer()                  — prompt + shutdown /r
 *   exportSettings(payload)            — Save dialog → write .nettune JSON
 *   importSettings()                   — Open dialog → read/validate .nettune JSON
 *   isAdmin()                          — returns boolean
 *   onLog(callback)                    — subscribe to {level, message, timestamp} log stream
 *   removeLogListener()                — unsubscribe
 *
 * @see nettune_manual_guide.md §4 for full signature table
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('netTune', {
    // NIC operations
    listNics: () => ipcRenderer.invoke('net:listNics'),
    show: (nic) => ipcRenderer.invoke('net:show', nic),
    backup: (nic) => ipcRenderer.invoke('net:backup', nic),
    preview: (nic, options) => ipcRenderer.invoke('net:preview', nic, options),
    apply: (nic, options) => ipcRenderer.invoke('net:apply', nic, options),
    restore: (nic) => ipcRenderer.invoke('net:restore', nic),

    // Phase 1 — expanded
    getAllSettings: (nic) => ipcRenderer.invoke('net:getAllSettings', nic),
    getPresets: () => ipcRenderer.invoke('net:getPresets'),
    applyPreset: (nic, presetName) => ipcRenderer.invoke('net:applyPreset', nic, presetName),
    setSingleSetting: (nic, category, name, value) => ipcRenderer.invoke('net:setSingleSetting', nic, category, name, value),
    benchmark: (target, pings) => ipcRenderer.invoke('net:benchmark', target, pings),
    getLinkStatus: (nic) => ipcRenderer.invoke('net:getLinkStatus', nic),

    // Utilities
    openInRegedit: (regPath) => ipcRenderer.invoke('net:openInRegedit', regPath),
    openFolder: (folderPath) => ipcRenderer.invoke('net:openFolder', folderPath),
    getBackupPath: () => ipcRenderer.invoke('net:getBackupPath'),
    restartComputer: () => ipcRenderer.invoke('net:restartComputer'),
    exportSettings: (payload) => ipcRenderer.invoke('net:exportSettings', payload),
    importSettings: () => ipcRenderer.invoke('net:importSettings'),

    // Admin status
    isAdmin: () => ipcRenderer.invoke('net:isAdmin'),

    // Log stream
    onLog: (callback) => {
        ipcRenderer.on('net:log', (_event, entry) => callback(entry));
    },

    removeLogListener: () => {
        ipcRenderer.removeAllListeners('net:log');
    }
});
