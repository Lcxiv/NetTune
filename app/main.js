/**
 * @file main.js — Electron Main Process
 * @summary Spawns PowerShell worker, handles all IPC, manages window lifecycle.
 *
 * KEY FUNCTIONS
 *   checkAdmin()              — runs `net session`, caches isAdmin global
 *   getScriptPath()           — resolves net-tune.ps1 path (dev vs packaged)
 *   runPowerShell(action,nic) — spawns powershell.exe, parses last JSON line from stdout
 *   sendLog(level, message)   — pushes log entries to renderer via `net:log`
 *   registerIpcHandlers()     — registers all 14 IPC channels (see list below)
 *   createWindow()            — 1100×800 dark window, context isolation on, no nodeIntegration
 *
 * IPC CHANNELS (ipcMain.handle)
 *   net:isAdmin              — returns cached boolean
 *   net:listNics             — PS Action: ListNics
 *   net:show                 — PS Action: Show(nic)
 *   net:backup               — PS Action: Backup(nic)
 *   net:preview              — PS Action: Preview(nic) + AutoNegotiation arg
 *   net:apply                — admin+confirm → PS Action: Apply(nic)
 *   net:restore              — admin+confirm → PS Action: Restore(nic)
 *   net:getAllSettings        — PS Action: GetAllSettings(nic) [mega-fetch]
 *   net:getPresets           — PS Action: GetPresets
 *   net:applyPreset          — admin+confirm → PS Action: ApplyPreset(nic, preset)
 *   net:setSingleSetting     — admin → PS Action: SetSingleSetting(nic,cat,name,val)
 *   net:benchmark            — PS Action: Benchmark(target, pings)
 *   net:openInRegedit        — kills regedit, sets LastKey registry, relaunches regedit.exe
 *   net:openFolder           — shell.openPath()
 *   net:getBackupPath        — returns %ProgramData%\NetTune\backups
 *   net:restartComputer      — confirm → shutdown /r /t 5
 *   net:exportSettings       — Save dialog → write .nettune JSON to disk
 *   net:importSettings       — Open dialog → read + validate .nettune JSON
 *
 * DEPENDENCIES
 *   electron: app, BrowserWindow, ipcMain, dialog, shell
 *   node: path, child_process.spawn, child_process.execSync
 *
 * DATA PATHS (set by net-tune.ps1)
 *   Backups: %ProgramData%\NetTune\backups\{nic}\YYYYMMDD-HHMMSS.csv
 *   Logs:    %ProgramData%\NetTune\logs\net-tune.log
 *
 * @see nettune_manual_guide.md §3 for full channel reference
 */

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execSync } = require('child_process');

/* ───────────────────────────── Globals ───────────────────────────── */

let mainWindow = null;
let isAdmin = false;

/* ──────────────────────── Admin Detection ─────────────────────────── */

function checkAdmin() {
    try {
        execSync('net session', { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

/* ──────────────────── PowerShell Runner ───────────────────────────── */

function getScriptPath() {
    const isDev = !app.isPackaged;
    if (isDev) {
        return path.join(__dirname, 'scripts', 'net-tune.ps1');
    }
    return path.join(process.resourcesPath, 'scripts', 'net-tune.ps1');
}

function runPowerShell(action, nicName, extraArgs = {}) {
    return new Promise((resolve) => {
        const scriptPath = getScriptPath();
        const args = [
            '-NoProfile',
            '-ExecutionPolicy', 'Bypass',
            '-File', scriptPath,
            '-Action', action
        ];

        if (nicName) {
            args.push('-NicName', nicName);
        }

        for (const [key, value] of Object.entries(extraArgs)) {
            args.push(`-${key}`, String(value));
        }

        sendLog('info', `Running: ${action} ${nicName || ''}`);

        const ps = spawn('powershell.exe', args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });

        let stdout = '';
        let stderr = '';

        ps.stdout.on('data', (data) => {
            stdout += data.toString();
        });

        ps.stderr.on('data', (data) => {
            stderr += data.toString();
        });

        ps.on('close', (code) => {
            // Try to find JSON in stdout (skip backup output for ApplyPreset)
            try {
                // ApplyPreset may emit two JSON objects (backup + result)
                // We want the last valid JSON
                const lines = stdout.trim().split('\n');
                let lastJson = null;
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed.startsWith('{')) {
                        try {
                            lastJson = JSON.parse(trimmed);
                        } catch { }
                    }
                }
                if (lastJson) {
                    sendLog(lastJson.ok ? 'success' : 'error', `${action}: ${lastJson.ok ? 'OK' : 'Failed'}`);
                    resolve(lastJson);
                } else {
                    throw new Error('No valid JSON found');
                }
            } catch (parseErr) {
                const errorResult = {
                    ok: false,
                    action: action,
                    nic: nicName || '',
                    results: [],
                    errors: [
                        `PowerShell exited with code ${code}`,
                        stderr.trim() || 'No error output captured',
                        `Raw stdout: ${stdout.substring(0, 500)}`
                    ],
                    timestamp: new Date().toISOString()
                };
                sendLog('error', `${action} failed: ${stderr.trim() || parseErr.message}`);
                resolve(errorResult);
            }
        });

        ps.on('error', (err) => {
            const errorResult = {
                ok: false,
                action: action,
                nic: nicName || '',
                results: [],
                errors: [`Failed to spawn PowerShell: ${err.message}`],
                timestamp: new Date().toISOString()
            };
            sendLog('error', `Spawn error: ${err.message}`);
            resolve(errorResult);
        });
    });
}

/* ──────────────────────── Log Utility ─────────────────────────────── */

function sendLog(level, message) {
    const entry = {
        timestamp: new Date().toISOString(),
        level,
        message
    };

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('net:log', entry);
    }
}

/* ──────────────────── IPC Handlers ────────────────────────────────── */

function registerIpcHandlers() {
    ipcMain.handle('net:isAdmin', () => isAdmin);

    ipcMain.handle('net:listNics', async () => {
        return await runPowerShell('ListNics');
    });

    ipcMain.handle('net:show', async (_event, nic) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };
        return await runPowerShell('Show', nic);
    });

    ipcMain.handle('net:backup', async (_event, nic) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };
        return await runPowerShell('Backup', nic);
    });

    ipcMain.handle('net:preview', async (_event, nic, options = {}) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };
        const extraArgs = {};
        if (options.autoNegotiation !== undefined) {
            extraArgs.AutoNegotiation = options.autoNegotiation ? '$true' : '$false';
        }
        return await runPowerShell('Preview', nic, extraArgs);
    });

    ipcMain.handle('net:apply', async (_event, nic, options = {}) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };

        if (!isAdmin) {
            return {
                ok: false, action: 'Apply', nic,
                results: [], errors: ['Administrator privileges required.'],
                timestamp: new Date().toISOString()
            };
        }

        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            buttons: ['Apply', 'Cancel'],
            defaultId: 1,
            title: 'Apply Network Preset',
            message: 'Apply Fortnite Low Latency preset?',
            detail: 'This will change NIC advanced properties and briefly disconnect the network adapter. A backup will be created first.'
        });

        if (response !== 0) {
            return { ok: false, action: 'Apply', nic, results: [], errors: ['Cancelled by user'], timestamp: new Date().toISOString() };
        }

        const extraArgs = {};
        if (options.autoNegotiation !== undefined) {
            extraArgs.AutoNegotiation = options.autoNegotiation ? '$true' : '$false';
        }
        return await runPowerShell('Apply', nic, extraArgs);
    });

    ipcMain.handle('net:restore', async (_event, nic) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };

        if (!isAdmin) {
            return {
                ok: false, action: 'Restore', nic,
                results: [], errors: ['Administrator privileges required.'],
                timestamp: new Date().toISOString()
            };
        }

        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            buttons: ['Restore', 'Cancel'],
            defaultId: 1,
            title: 'Restore NIC Settings',
            message: 'Restore settings from latest backup?',
            detail: 'This will revert NIC settings to the last saved backup and briefly disconnect the network adapter.'
        });

        if (response !== 0) {
            return { ok: false, action: 'Restore', nic, results: [], errors: ['Cancelled by user'], timestamp: new Date().toISOString() };
        }

        return await runPowerShell('Restore', nic);
    });

    /* ─── New Phase 1 Handlers ──────────────────────────────────── */

    ipcMain.handle('net:getAllSettings', async (_event, nic) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };
        return await runPowerShell('GetAllSettings', nic);
    });

    ipcMain.handle('net:getPresets', async () => {
        return await runPowerShell('GetPresets');
    });

    ipcMain.handle('net:applyPreset', async (_event, nic, presetName) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };
        if (!presetName) return { ok: false, errors: ['No preset name provided'] };

        if (!isAdmin) {
            return {
                ok: false, action: 'ApplyPreset', nic,
                results: [], errors: ['Administrator privileges required. Restart as admin.'],
                timestamp: new Date().toISOString()
            };
        }

        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            buttons: ['Apply Preset', 'Cancel'],
            defaultId: 1,
            title: `Apply ${presetName} Preset`,
            message: `Apply the "${presetName}" network preset?`,
            detail: 'This will change NIC properties, TCP/IP settings, and registry values. A backup will be created first. The adapter will briefly disconnect.'
        });

        if (response !== 0) {
            return { ok: false, action: 'ApplyPreset', nic, results: [], errors: ['Cancelled by user'], timestamp: new Date().toISOString() };
        }

        return await runPowerShell('ApplyPreset', nic, { PresetName: presetName });
    });

    ipcMain.handle('net:setSingleSetting', async (_event, nic, category, name, value) => {
        if (!nic) return { ok: false, errors: ['No NIC name provided'] };

        if (!isAdmin) {
            return {
                ok: false, action: 'SetSingleSetting', nic,
                results: [], errors: ['Administrator privileges required.'],
                timestamp: new Date().toISOString()
            };
        }

        return await runPowerShell('SetSingleSetting', nic, {
            SettingCategory: category,
            SettingName: name,
            SettingValue: value
        });
    });

    ipcMain.handle('net:benchmark', async (_event, target, pings) => {
        return await runPowerShell('Benchmark', '', {
            BenchmarkTarget: target,
            PingCount: pings
        });
    });

    ipcMain.handle('net:getLinkStatus', async (_event, nic) => {
        if (!nic) return 'Unknown';
        const res = await runPowerShell('GetLinkStatus', nic, {});
        if (res.ok && res.results && res.results.length > 0) {
            return res.results[0].status || 'Unknown';
        }
        return 'Unknown';
    });

    ipcMain.handle('net:openInRegedit', async (_event, regPath) => {
        if (!regPath) return { ok: false, message: 'No registry path provided' };
        try {
            // Normalize path: convert HKLM:\ PowerShell-style to HKLM\ and ensure Computer\ prefix
            let cleanPath = regPath.replace(/^HKLM:\\?/i, 'HKLM\\').replace(/^HKCU:\\?/i, 'HKCU\\');
            // Regedit expects "Computer\HKEY_LOCAL_MACHINE\..." format
            cleanPath = cleanPath.replace(/^HKLM\\/i, 'Computer\\HKEY_LOCAL_MACHINE\\');
            cleanPath = cleanPath.replace(/^HKCU\\/i, 'Computer\\HKEY_CURRENT_USER\\');

            // Kill any existing regedit so the new instance reads LastKey
            try {
                execSync('taskkill /F /IM regedit.exe', { stdio: 'ignore' });
            } catch {
                // No running instance — that's fine
            }

            // Set LastKey so regedit opens at the right location
            const setKeyCmd = `reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Regedit" /v "LastKey" /d "${cleanPath}" /f`;
            execSync(setKeyCmd, { stdio: 'ignore' });

            // Small delay to ensure registry write is flushed
            await new Promise(r => setTimeout(r, 200));

            // Launch regedit (non-blocking)
            const { exec } = require('child_process');
            exec('regedit.exe');

            sendLog('info', `Opened regedit at: ${cleanPath}`);
            return { ok: true };
        } catch (err) {
            sendLog('error', `Failed to open regedit: ${err.message}`);
            return { ok: false, message: err.message };
        }
    });

    ipcMain.handle('net:openFolder', async (_event, folderPath) => {
        if (folderPath) {
            shell.openPath(folderPath);
        }
    });

    ipcMain.handle('net:getBackupPath', async () => {
        // ⚠️ Must match $DataRoot in net-tune.ps1 — PS1 uses %ProgramData%\NetTune
        const dataRoot = path.join(process.env.ProgramData || 'C:\\ProgramData', 'NetTune');
        return path.join(dataRoot, 'backups');
    });

    ipcMain.handle('net:restartComputer', async () => {
        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            buttons: ['Restart Now', 'Cancel'],
            defaultId: 1,
            title: 'Restart Computer',
            message: 'Restart your computer now?',
            detail: 'Some registry changes require a restart to take effect. Save all work before restarting.'
        });
        if (response === 0) {
            const { exec } = require('child_process');
            exec('shutdown /r /t 5 /c "NetTune: restarting to apply network changes"');
            return { ok: true };
        }
        return { ok: false, message: 'Cancelled' };
    });

    /* ─── Export / Import Settings ──────────────────────────────── */

    ipcMain.handle('net:exportSettings', async (_event, payload) => {
        try {
            const { response, filePath } = await dialog.showSaveDialog(mainWindow, {
                title: 'Export NetTune Settings',
                defaultPath: `NetTune-${(payload && payload.adapter) || 'config'}.nettune`,
                filters: [
                    { name: 'NetTune Config', extensions: ['nettune'] },
                    { name: 'JSON Files', extensions: ['json'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
            });
            if (!filePath) {
                return { ok: false, message: 'Cancelled' };
            }
            const json = JSON.stringify(payload, null, 2);
            fs.writeFileSync(filePath, json, 'utf8');
            sendLog('success', `Settings exported to ${path.basename(filePath)}`);
            return { ok: true, path: filePath };
        } catch (err) {
            sendLog('error', `Export failed: ${err.message}`);
            return { ok: false, message: err.message };
        }
    });

    ipcMain.handle('net:importSettings', async () => {
        try {
            const { filePaths } = await dialog.showOpenDialog(mainWindow, {
                title: 'Import NetTune Settings',
                filters: [
                    { name: 'NetTune Config', extensions: ['nettune'] },
                    { name: 'JSON Files', extensions: ['json'] },
                    { name: 'All Files', extensions: ['*'] }
                ],
                properties: ['openFile']
            });
            if (!filePaths || filePaths.length === 0) {
                return { ok: false, message: 'Cancelled' };
            }
            const raw = fs.readFileSync(filePaths[0], 'utf8');
            const data = JSON.parse(raw);

            // Basic schema validation
            if (!data.settings || typeof data.settings !== 'object') {
                return { ok: false, message: 'Invalid file: missing "settings" object' };
            }
            const validCats = ['nic', 'netsh', 'registry-interface', 'registry-system', 'power'];
            const hasCat = validCats.some(c => data.settings[c] && Object.keys(data.settings[c]).length > 0);
            if (!hasCat) {
                return { ok: false, message: 'Invalid file: no recognized setting categories found' };
            }

            sendLog('info', `Imported config from ${path.basename(filePaths[0])}`);
            return { ok: true, data, path: filePaths[0] };
        } catch (err) {
            if (err instanceof SyntaxError) {
                sendLog('error', 'Import failed: file is not valid JSON');
                return { ok: false, message: 'File is not valid JSON' };
            }
            sendLog('error', `Import failed: ${err.message}`);
            return { ok: false, message: err.message };
        }
    });
}

/* ──────────────────── Window Creation ─────────────────────────────── */

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1100,
        height: 800,
        minWidth: 900,
        minHeight: 650,
        backgroundColor: '#0a0e17',
        title: 'NetTune',
        icon: path.join(__dirname, 'renderer', 'assets', 'icon.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false
        }
    });

    mainWindow.setMenuBarVisibility(false);
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

    if (process.argv.includes('--dev')) {
        mainWindow.webContents.openDevTools();
    }
}

/* ──────────────────────── App Lifecycle ───────────────────────────── */

app.whenReady().then(() => {
    isAdmin = checkAdmin();
    sendLog('info', `NetTune started. Admin: ${isAdmin}`);

    registerIpcHandlers();
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    app.quit();
});
