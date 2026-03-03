<#
.SYNOPSIS
    net-tune.ps1 — NetTune PowerShell Worker (Phase 1)

.DESCRIPTION
    Single-file backend that handles all NIC tuning operations.
    Called by Electron main.js via spawn(). Outputs one JSON object per action.
    ⚠️  $PresetDefinitions HERE must stay in sync with PRESETS in app.js renderer.

.PARAMETERS
    -Action          (required) One of the 11 validated actions below
    -NicName         Adapter display name (e.g. "Ethernet")
    -PresetName      Gaming | Streaming | Default
    -SettingCategory nic | netsh | registry-interface | registry-system | power
    -SettingName     Display name or registry key
    -SettingValue    Target value string
    -BenchmarkTarget IP to ping (default 1.1.1.1)
    -PingCount       Pings per test (default 30)

.ACTIONS
    ListNics          No NIC req — lists adapters (name, guid, status, speed, mac)
    Show              NIC req  — NIC advanced properties (displayValue, validValues)
    GetAllSettings    NIC req  — mega-fetch: NIC + netsh + registry + power in one response
    GetPresets        No NIC   — returns preset names and labels
    Backup            NIC req  — exports NIC props to %ProgramData%\NetTune\backups\{nic}\TS.csv
    Preview           NIC req  — diffs current NIC vs Gaming preset (legacy)
    Apply             NIC req  — alias for ApplyPreset -PresetName Gaming
    ApplyPreset       NIC req  — applies preset: NIC → netsh → registry → power → bounce adapter
    Restore           NIC req  — imports latest CSV backup, reverts NIC props, bounces adapter
    SetSingleSetting  NIC req  — sets one setting (has fuzzy/synonym display value matching)
    Benchmark         No NIC   — Test-Connection stats: avg/min/max/jitter/loss/score

.OUTPUT (all actions)
    { ok, action, nic, results:[], errors:[], timestamp }
    Extra fields: backupPath, guid, nicDriverRegPath, benchmark{}, preset

.KEY FUNCTIONS
    Get-AdapterInterfaceGuid    — Get-NetAdapter → WMI fallback for GUID
    Get-TcpGlobalSettings       — Parses netsh int tcp show global output
    Set-TcpGlobalSetting        — netsh int tcp set global key=value
    Get-InterfaceRegistrySettings — Reads TcpNoDelay/TcpAckFrequency/TcpDelAckTicks per GUID
    Get-SystemRegistrySettings  — Reads 15 system-wide HKLM keys
    Set-RegistryValue           — Generic DWORD set or remove (null = remove key)
    Get-AdapterPowerSettings    — WMI MSPower_DeviceEnable for power management state
    Invoke-SetSingleSetting     — Contains fuzzy/synonym/partial value matching for NIC props

.DATA PATHS
    Logs:    %ProgramData%\NetTune\logs\net-tune.log
    Backups: %ProgramData%\NetTune\backups\{nic}\YYYYMMDD-HHmmss.csv

.SCORE FORMULA (Benchmark)
    score = avgLatency + (jitter * 2) + (packetLoss * 50)   (lower = better)

.SEE ALSO
    nettune_manual_guide.md §2 for full action reference
#>
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File net-tune.ps1 -Action <action>

param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('ListNics', 'Show', 'Backup', 'Preview', 'Apply', 'Restore', 'GetAllSettings', 'SetSingleSetting', 'ApplyPreset', 'GetPresets', 'Benchmark')]
    [string]$Action,

    [Parameter(Mandatory = $false)]
    [string]$NicName,

    [Parameter(Mandatory = $false)]
    [string]$PresetName,

    [Parameter(Mandatory = $false)]
    [ValidateSet('nic', 'netsh', 'registry-interface', 'registry-system', 'power', '')]
    [string]$SettingCategory = '',

    [Parameter(Mandatory = $false)]
    [string]$SettingName,

    [Parameter(Mandatory = $false)]
    [string]$SettingValue,

    [Parameter(Mandatory = $false)]
    [bool]$AutoNegotiation = $true,

    [Parameter(Mandatory = $false)]
    [string]$BenchmarkTarget = "1.1.1.1",

    [Parameter(Mandatory = $false)]
    [int]$PingCount = 30
)

# ─────────────────────── Configuration ───────────────────────────

$DataRoot = Join-Path $env:ProgramData "NetTune"
$LogDir = Join-Path $DataRoot "logs"
$BackupRoot = Join-Path $DataRoot "backups"
$LogFile = Join-Path $LogDir "net-tune.log"

foreach ($dir in @($LogDir, $BackupRoot)) {
    if (!(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
}

# ─────────────────── Preset Definitions ──────────────────────────

$PresetDefinitions = @{
    Gaming    = @{
        label             = "Gaming / Low Latency"
        nic               = @{
            "Interrupt Moderation"         = "Disabled"
            "Interrupt Moderation Rate"    = "Off"
            "Flow Control"                 = "Disabled"
            "Jumbo Packet"                 = "1514"
            "Large Send Offload V2 (IPv4)" = "Disabled"
            "Large Send Offload V2 (IPv6)" = "Disabled"
            "Large Send Offload (IPv4)"    = "Disabled"
            "Receive Side Scaling"         = "Enabled"
            "Energy-Efficient Ethernet"    = "Disabled"
            "Energy Efficient Ethernet"    = "Disabled"
            "Packet Priority & VLAN"       = "Packet Priority & VLAN Disabled"
            "Speed & Duplex"               = "Auto Negotiation"
            "ARP Offload"                  = "Disabled"
            "NS Offload"                   = "Disabled"
            "Wake on Magic Packet"         = "Disabled"
            "Wake on Pattern Match"        = "Disabled"
            "Idle power down restriction"  = "Enabled"
            "Receive Buffers"              = "2048"
            "Transmit Buffers"             = "2048"
        }
        netsh             = @{
            "autotuninglevel"       = "disabled"
            "ecncapability"         = "disabled"
            "timestamps"            = "disabled"
            "rss"                   = "enabled"
            "chimney"               = "disabled"
            "rsc"                   = "disabled"
            "nonsackrttresiliency"  = "disabled"
            "maxsynretransmissions" = "2"
            "initialRto"            = "2000"
        }
        registryInterface = @{
            "TcpNoDelay"      = 1
            "TcpAckFrequency" = 1
            "TcpDelAckTicks"  = 0
        }
        registrySystem    = @{
            "NetworkThrottlingIndex" = @{ path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; value = 0xFFFFFFFF }
            "SystemResponsiveness"   = @{ path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; value = 0 }
            "DefaultTTL"             = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = 64 }
            "MaxUserPort"            = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = 65534 }
            "TcpTimedWaitDelay"      = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = 30 }
            "EnablePMTUDiscovery"    = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = 1 }
        }
        power             = @{
            disablePowerManagement = $true
        }
    }
    Streaming = @{
        label             = "Streaming / Throughput"
        nic               = @{
            "Interrupt Moderation"         = "Enabled"
            "Interrupt Moderation Rate"    = "Adaptive"
            "Flow Control"                 = "Rx & Tx Enabled"
            "Jumbo Packet"                 = "9014 Bytes"
            "Large Send Offload V2 (IPv4)" = "Enabled"
            "Large Send Offload V2 (IPv6)" = "Enabled"
            "Large Send Offload (IPv4)"    = "Enabled"
            "Receive Side Scaling"         = "Enabled"
            "Energy-Efficient Ethernet"    = "Disabled"
            "Energy Efficient Ethernet"    = "Disabled"
            "Speed & Duplex"               = "Auto Negotiation"
            "Receive Buffers"              = "2048"
            "Transmit Buffers"             = "2048"
        }
        netsh             = @{
            "autotuninglevel"       = "normal"
            "ecncapability"         = "disabled"
            "timestamps"            = "enabled"
            "rss"                   = "enabled"
            "chimney"               = "disabled"
            "rsc"                   = "enabled"
            "nonsackrttresiliency"  = "disabled"
            "maxsynretransmissions" = "3"
            "initialRto"            = "3000"
        }
        registryInterface = @{
            "TcpNoDelay"      = 0
            "TcpAckFrequency" = 2
        }
        registrySystem    = @{
            "NetworkThrottlingIndex" = @{ path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; value = 10 }
            "SystemResponsiveness"   = @{ path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; value = 20 }
        }
        power             = @{
            disablePowerManagement = $false
        }
    }
    Default   = @{
        label             = "Windows Default"
        nic               = @{
            "Interrupt Moderation"         = "Enabled"
            "Interrupt Moderation Rate"    = "Adaptive"
            "Flow Control"                 = "Rx & Tx Enabled"
            "Jumbo Packet"                 = "1514"
            "Large Send Offload V2 (IPv4)" = "Enabled"
            "Large Send Offload V2 (IPv6)" = "Enabled"
            "Large Send Offload (IPv4)"    = "Enabled"
            "Receive Side Scaling"         = "Enabled"
            "Energy-Efficient Ethernet"    = "Enabled"
            "Energy Efficient Ethernet"    = "Enabled"
            "Packet Priority & VLAN"       = "Packet Priority & VLAN Enabled"
            "Speed & Duplex"               = "Auto Negotiation"
            "ARP Offload"                  = "Enabled"
            "NS Offload"                   = "Enabled"
            "Wake on Magic Packet"         = "Enabled"
            "Wake on Pattern Match"        = "Enabled"
            "Idle power down restriction"  = "Disabled"
            "Receive Buffers"              = "256"
            "Transmit Buffers"             = "256"
        }
        netsh             = @{
            "autotuninglevel"       = "normal"
            "ecncapability"         = "default"
            "timestamps"            = "disabled"
            "rss"                   = "enabled"
            "chimney"               = "automatic"
            "rsc"                   = "enabled"
            "nonsackrttresiliency"  = "disabled"
            "maxsynretransmissions" = "2"
            "initialRto"            = "3000"
        }
        registryInterface = @{
            "TcpNoDelay"      = $null
            "TcpAckFrequency" = $null
            "TcpDelAckTicks"  = $null
        }
        registrySystem    = @{
            "NetworkThrottlingIndex" = @{ path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; value = 10 }
            "SystemResponsiveness"   = @{ path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; value = 20 }
            "DefaultTTL"             = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = $null }
            "MaxUserPort"            = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = $null }
            "TcpTimedWaitDelay"      = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = $null }
            "EnablePMTUDiscovery"    = @{ path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; value = $null }
        }
        power             = @{
            disablePowerManagement = $false
        }
    }
}

# ─────────────────────── Logging ─────────────────────────────────

function Write-Log {
    param([string]$Message, [string]$Level = "INFO")
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] [$Level] $Message"
    Add-Content -Path $LogFile -Value $line -ErrorAction SilentlyContinue
}

# ─────────────────────── Output Helper ───────────────────────────

function Send-Result {
    param(
        [bool]$Ok,
        [string]$ActionName,
        [string]$Nic = "",
        [array]$Results = @(),
        [array]$Errors = @(),
        [hashtable]$Extra = @{}
    )
    $output = @{
        ok        = $Ok
        action    = $ActionName
        nic       = $Nic
        results   = $Results
        errors    = $Errors
        timestamp = (Get-Date -Format "o")
    }
    foreach ($key in $Extra.Keys) {
        $output[$key] = $Extra[$key]
    }
    $json = $output | ConvertTo-Json -Depth 10 -Compress
    Write-Output $json
}

# ─────────────────── Adapter GUID Lookup ─────────────────────────

function Get-AdapterInterfaceGuid {
    param([string]$Nic)
    try {
        $adapter = Get-NetAdapter -Name $Nic -ErrorAction Stop
        $guid = $adapter.InterfaceGuid
        if ($guid) { return $guid }

        # Fallback: look up via WMI
        $wmi = Get-WmiObject -Class Win32_NetworkAdapterConfiguration | Where-Object { $_.Description -eq $adapter.InterfaceDescription -and $_.IPEnabled }
        if ($wmi) {
            $settingId = $wmi.SettingID
            return $settingId
        }
    }
    catch {
        Write-Log "GUID lookup failed for $Nic : $_" "ERROR"
    }
    return $null
}

# ─────────────────── Netsh Helpers ───────────────────────────────

function Get-TcpGlobalSettings {
    $settings = @{}
    try {
        $output = netsh int tcp show global 2>&1
        $lines = $output -split "`n"
        foreach ($line in $lines) {
            if ($line -match "^\s*(.+?)\s*:\s*(.+?)\s*$") {
                $key = $matches[1].Trim()
                $val = $matches[2].Trim()
                $settings[$key] = $val
            }
        }
    }
    catch {
        Write-Log "Failed to read TCP global: $_" "ERROR"
    }

    # Map friendly names to netsh keys
    $mapped = @()
    $keyMap = @{
        "Receive Window Auto-Tuning Level" = "autotuninglevel"
        "ECN Capability"                   = "ecncapability"
        "Timestamps"                       = "timestamps"
        "Receive-Side Scaling State"       = "rss"
        "Chimney Offload State"            = "chimney"
        "Receive Segment Coalescing State" = "rsc"
        "Non Sack Rtt Resiliency"          = "nonsackrttresiliency"
        "Max SYN Retransmissions"          = "maxsynretransmissions"
        "Initial RTO"                      = "initialRto"
    }

    foreach ($entry in $settings.GetEnumerator()) {
        $netshKey = ""
        if ($keyMap.ContainsKey($entry.Key)) {
            $netshKey = $keyMap[$entry.Key]
        }
        $mapped += @{
            category    = "netsh"
            displayName = $entry.Key
            netshKey    = $netshKey
            value       = $entry.Value
        }
    }
    return $mapped
}

function Set-TcpGlobalSetting {
    param([string]$Key, [string]$Value)
    try {
        $cmd = "netsh int tcp set global $Key=$Value"
        Write-Log "Running: $cmd"
        $result = Invoke-Expression $cmd 2>&1
        $resultStr = $result -join " "
        if ($resultStr -match "Ok" -or $resultStr -match "completed successfully" -or $LASTEXITCODE -eq 0) {
            return @{ ok = $true; message = "Set $Key to $Value" }
        }
        else {
            return @{ ok = $false; message = "netsh returned: $resultStr" }
        }
    }
    catch {
        return @{ ok = $false; message = "$_" }
    }
}

# ─────────────────── Registry Helpers ────────────────────────────

function Get-InterfaceRegistrySettings {
    param([string]$Guid)
    $results = @()
    $basePath = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\$Guid"

    if (!(Test-Path $basePath)) {
        return $results
    }

    $keys = @("TcpNoDelay", "TcpAckFrequency", "TcpDelAckTicks")
    foreach ($key in $keys) {
        $val = $null
        try {
            $val = (Get-ItemProperty -Path $basePath -Name $key -ErrorAction SilentlyContinue).$key
        }
        catch {}

        $results += @{
            category     = "registry-interface"
            displayName  = $key
            registryPath = $basePath
            value        = if ($null -ne $val) { [string]$val } else { "(not set)" }
            rawValue     = $val  # null if not set; used by renderer edit controls for comparison
            isSet        = ($null -ne $val)
        }
    }
    return $results
}

function Get-SystemRegistrySettings {
    $results = @()
    $entries = @(
        @{ name = "NetworkThrottlingIndex"; path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; default = "10" }
        @{ name = "SystemResponsiveness"; path = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"; default = "20" }
        @{ name = "DefaultTTL"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "128" }
        @{ name = "MaxUserPort"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "5000" }
        @{ name = "TcpTimedWaitDelay"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "120" }
        @{ name = "EnablePMTUDiscovery"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "1" }
        @{ name = "PowerThrottlingOff"; path = "HKLM:\SYSTEM\CurrentControlSet\Control\Power\PowerThrottling"; default = "0" }
        @{ name = "SackOpts"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "1" }
        @{ name = "Tcp1323Opts"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "1" }
        @{ name = "GlobalMaxTcpWindowSize"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "65535" }
        @{ name = "TcpWindowSize"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "65535" }
        @{ name = "DisableTaskOffload"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "0" }
        @{ name = "EnableDCA"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "1" }
        @{ name = "EnableTCPA"; path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"; default = "1" }
        @{ name = "NonBestEffortLimit"; path = "HKLM:\SOFTWARE\Policies\Microsoft\Windows\Psched"; default = "0" }
    )

    foreach ($entry in $entries) {
        $val = $null
        try {
            if (Test-Path $entry.path) {
                $val = (Get-ItemProperty -Path $entry.path -Name $entry.name -ErrorAction SilentlyContinue).($entry.name)
            }
        }
        catch {}

        $displayVal = if ($null -ne $val) {
            if ($entry.name -eq "NetworkThrottlingIndex" -and $val -eq 0xFFFFFFFF) { "4294967295 (disabled)" }
            else { [string]$val }
        }
        else { "(not set, default: $($entry.default))" }

        $results += @{
            category     = "registry-system"
            displayName  = $entry.name
            registryPath = $entry.path
            value        = $displayVal
            rawValue     = if ($null -ne $val) { $val } else { $null }
            isSet        = ($null -ne $val)
            defaultValue = $entry.default
        }
    }
    return $results
}

function Set-RegistryValue {
    param([string]$Path, [string]$Name, $Value)
    try {
        if ($null -eq $Value) {
            # Remove the value (restore to default)
            if (Test-Path $Path) {
                Remove-ItemProperty -Path $Path -Name $Name -ErrorAction SilentlyContinue
            }
            return @{ ok = $true; message = "Removed $Name (restored default)" }
        }
        if (!(Test-Path $Path)) {
            New-Item -Path $Path -Force | Out-Null
        }
        Set-ItemProperty -Path $Path -Name $Name -Value ([long]$Value) -Type DWord -ErrorAction Stop
        return @{ ok = $true; message = "Set $Name to $Value" }
    }
    catch {
        return @{ ok = $false; message = "$_" }
    }
}

# ─────────────────── Power Management ────────────────────────────

function Get-AdapterPowerSettings {
    param([string]$Nic)
    $results = @()
    try {
        $adapter = Get-NetAdapter -Name $Nic -ErrorAction Stop
        # Check power management via CIM
        $pnpDevice = Get-CimInstance -ClassName MSPower_DeviceEnable -Namespace root/WMI -ErrorAction SilentlyContinue |
        Where-Object { $_.InstanceName -like "*$($adapter.PnPDeviceID)*" }

        $powerEnabled = if ($pnpDevice) { $pnpDevice.Enable } else { "Unknown" }

        $results += @{
            category    = "power"
            displayName = "Allow computer to turn off this device"
            value       = if ($powerEnabled -eq $true) { "Enabled" } elseif ($powerEnabled -eq $false) { "Disabled" } else { "Unknown" }
        }
    }
    catch {
        Write-Log "Power settings read failed: $_" "WARN"
        $results += @{
            category    = "power"
            displayName = "Allow computer to turn off this device"
            value       = "Unknown (requires admin)"
        }
    }
    return $results
}

# ─────────────────────── Action: ListNics ────────────────────────

function Invoke-ListNics {
    Write-Log "Listing network adapters"
    try {
        $adapters = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -or $_.PhysicalMediaType } |
        Select-Object Name, InterfaceDescription, Status, LinkSpeed, MacAddress, InterfaceGuid |
        ForEach-Object {
            @{
                name        = $_.Name
                description = $_.InterfaceDescription
                status      = $_.Status
                linkSpeed   = $_.LinkSpeed
                mac         = $_.MacAddress
                guid        = "$($_.InterfaceGuid)"
            }
        }
        Send-Result -Ok $true -ActionName "ListNics" -Results $adapters
    }
    catch {
        Write-Log "ListNics failed: $_" "ERROR"
        Send-Result -Ok $false -ActionName "ListNics" -Errors @("$_")
    }
}

# ─────────────────────── Action: Show ────────────────────────────

function Invoke-Show {
    param([string]$Nic)
    Write-Log "Showing advanced properties for $Nic"
    try {
        $props = Get-NetAdapterAdvancedProperty -Name $Nic -ErrorAction Stop |
        Sort-Object DisplayName |
        ForEach-Object {
            @{
                displayName     = $_.DisplayName
                registryKeyword = $_.RegistryKeyword
                displayValue    = $_.DisplayValue
                registryValue   = "$($_.RegistryValue)"
                validValues     = @($_.ValidDisplayValues)
            }
        }
        Send-Result -Ok $true -ActionName "Show" -Nic $Nic -Results $props
    }
    catch {
        Write-Log "Show failed for $Nic : $_" "ERROR"
        Send-Result -Ok $false -ActionName "Show" -Nic $Nic -Errors @("$_")
    }
}

# ─────────────────── Action: GetAllSettings ──────────────────────

function Invoke-GetAllSettings {
    param([string]$Nic)
    Write-Log "Getting all settings for $Nic"

    $allResults = @()
    $errors = @()

    # Resolve NIC driver registry path for "Open in Regedit" feature
    $nicDriverRegPath = ""
    try {
        $adapter = Get-NetAdapter -Name $Nic -ErrorAction Stop
        $driverProp = Get-PnpDeviceProperty -InstanceId $adapter.PnPDeviceID -KeyName 'DEVPKEY_Device_Driver' -ErrorAction SilentlyContinue
        if ($driverProp -and $driverProp.Data) {
            $nicDriverRegPath = "HKLM\SYSTEM\CurrentControlSet\Control\Class\$($driverProp.Data)"
        }
    }
    catch {
        Write-Log "Driver registry path lookup failed: $_" "WARN"
    }

    # 1. NIC Advanced Properties
    try {
        $nicProps = Get-NetAdapterAdvancedProperty -Name $Nic -ErrorAction Stop |
        Sort-Object DisplayName |
        ForEach-Object {
            @{
                category        = "nic"
                displayName     = $_.DisplayName
                registryKeyword = $_.RegistryKeyword
                value           = $_.DisplayValue
                registryValue   = "$($_.RegistryValue)"
                validValues     = @($_.ValidDisplayValues)
                registryPath    = $nicDriverRegPath
            }
        }
        $allResults += $nicProps
    }
    catch {
        $errors += "NIC properties: $_"
        Write-Log "NIC properties failed: $_" "ERROR"
    }

    # 2. TCP Global (netsh)
    $tcpGlobal = Get-TcpGlobalSettings
    $allResults += $tcpGlobal

    # 3. Per-interface registry
    $guid = Get-AdapterInterfaceGuid -Nic $Nic
    if ($guid) {
        $ifReg = Get-InterfaceRegistrySettings -Guid $guid
        $allResults += $ifReg
    }
    else {
        $errors += "Could not determine adapter GUID for registry lookup"
    }

    # 4. System registry
    $sysReg = Get-SystemRegistrySettings
    $allResults += $sysReg

    # 5. Power management
    $power = Get-AdapterPowerSettings -Nic $Nic
    $allResults += $power

    $ok = $errors.Count -eq 0
    Send-Result -Ok $ok -ActionName "GetAllSettings" -Nic $Nic -Results $allResults -Errors $errors -Extra @{ guid = "$guid"; nicDriverRegPath = $nicDriverRegPath }
}

# ─────────────────── Action: SetSingleSetting ────────────────────

function Invoke-SetSingleSetting {
    param([string]$Nic, [string]$Category, [string]$Name, [string]$Value)
    Write-Log "SetSingleSetting: $Category/$Name = $Value on $Nic"

    $result = @{ displayName = $Name; category = $Category; newValue = $Value }

    try {
        switch ($Category) {
            "nic" {
                # Get the property to check valid display values
                $prop = Get-NetAdapterAdvancedProperty -Name $Nic -DisplayName $Name -ErrorAction Stop
                $validVals = @($prop.ValidDisplayValues | Where-Object { $_ -ne $null -and $_ -ne '' })
                $targetVal = $Value

                # Well-known display value mappings for properties that use non-obvious values
                $knownMappings = @{
                    'Jumbo Packet' = @{ 'Disabled' = '1514' }
                }

                # 1. Check well-known mappings first
                if ($knownMappings.ContainsKey($Name) -and $knownMappings[$Name].ContainsKey($targetVal)) {
                    $targetVal = $knownMappings[$Name][$targetVal]
                    Write-Log "Known mapping: '$Name' '$Value' -> '$targetVal'" "INFO"
                }

                # 2. If there are valid values and ours isn't in the list, try fuzzy matching
                if ($validVals.Count -gt 0 -and $targetVal -notin $validVals) {
                    $synonyms = @{
                        'Disabled' = @('Off', 'Disable', 'No', '0', 'None')
                        'Enabled'  = @('On', 'Enable', 'Yes', '1')
                        'Off'      = @('Disabled', 'Disable', 'No', '0', 'None')
                        'On'       = @('Enabled', 'Enable', 'Yes', '1')
                    }
                    $matched = $false

                    # Check synonyms
                    if ($synonyms.ContainsKey($targetVal)) {
                        foreach ($syn in $synonyms[$targetVal]) {
                            if ($syn -in $validVals) {
                                $targetVal = $syn
                                $matched = $true
                                Write-Log "Fuzzy match: '$Value' -> '$targetVal'" "WARN"
                                break
                            }
                        }
                    }

                    # Partial case-insensitive match
                    if (-not $matched) {
                        foreach ($v in $validVals) {
                            if ($v -like "*$targetVal*" -or $targetVal -like "*$v*") {
                                $targetVal = $v
                                $matched = $true
                                Write-Log "Partial match: '$Value' -> '$targetVal'" "WARN"
                                break
                            }
                        }
                    }

                    if (-not $matched) {
                        throw "No matching display value found. Valid: $($validVals -join ', ')"
                    }
                }

                Set-NetAdapterAdvancedProperty -Name $Nic -DisplayName $Name -DisplayValue $targetVal -ErrorAction Stop
                # Allow driver time to commit the change before reading back
                Start-Sleep -Seconds 2
                # Read back to confirm
                $readBack = Get-NetAdapterAdvancedProperty -Name $Nic -DisplayName $Name -ErrorAction SilentlyContinue
                $confirmedVal = if ($readBack) { $readBack.DisplayValue } else { $targetVal }
                $result.status = "Success"
                $result.message = "Set $Name to $confirmedVal"
                $result.newValue = $confirmedVal
            }
            "netsh" {
                $r = Set-TcpGlobalSetting -Key $Name -Value $Value
                $result.status = if ($r.ok) { "Success" } else { "Failed" }
                $result.message = $r.message
            }
            "registry-interface" {
                $guid = Get-AdapterInterfaceGuid -Nic $Nic
                if (!$guid) { throw "Could not find adapter GUID" }
                $path = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\$guid"
                $intVal = if ($Value -eq "" -or $Value -eq "remove") { $null } else { [long]$Value }
                $r = Set-RegistryValue -Path $path -Name $Name -Value $intVal
                $result.status = if ($r.ok) { "Success" } else { "Failed" }
                $result.message = $r.message
            }
            "registry-system" {
                # Look up the path from our system registry entries
                $pathMap = @{
                    "NetworkThrottlingIndex" = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"
                    "SystemResponsiveness"   = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"
                    "DefaultTTL"             = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "MaxUserPort"            = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "TcpTimedWaitDelay"      = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "EnablePMTUDiscovery"    = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "PowerThrottlingOff"     = "HKLM:\SYSTEM\CurrentControlSet\Control\Power\PowerThrottling"
                    "SackOpts"               = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "Tcp1323Opts"            = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "GlobalMaxTcpWindowSize" = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "TcpWindowSize"          = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "DisableTaskOffload"     = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "EnableDCA"              = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "EnableTCPA"             = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters"
                    "NonBestEffortLimit"     = "HKLM:\SOFTWARE\Policies\Microsoft\Windows\Psched"
                }
                $path = $pathMap[$Name]
                if (!$path) { throw "Unknown system registry setting: $Name" }
                $intVal = if ($Value -eq "" -or $Value -eq "remove") { $null } else { [long]$Value }
                $r = Set-RegistryValue -Path $path -Name $Name -Value $intVal
                $result.status = if ($r.ok) { "Success" } else { "Failed" }
                $result.message = $r.message
            }
            "power" {
                $adapter = Get-NetAdapter -Name $Nic -ErrorAction Stop
                $enablePower = ($Value -eq "Enabled")
                $pnpDevice = Get-CimInstance -ClassName MSPower_DeviceEnable -Namespace root/WMI -ErrorAction Stop |
                Where-Object { $_.InstanceName -like "*$($adapter.PnPDeviceID)*" }
                if ($null -eq $pnpDevice) {
                    throw "Could not find power management CIM instance for this adapter"
                }
                $pnpDevice | Set-CimInstance -Property @{ Enable = $enablePower } -ErrorAction Stop
                $result.status = "Success"
                $result.message = "Power management set to $Value"
                $result.newValue = $Value
            }
            default {
                throw "Unknown category: $Category"
            }
        }
    }
    catch {
        $result.status = "Failed"
        $result.message = "$_"
        Write-Log "SetSingleSetting failed: $_" "ERROR"
    }

    $ok = $result.status -eq "Success"
    Send-Result -Ok $ok -ActionName "SetSingleSetting" -Nic $Nic -Results @($result)
}

# ─────────────────── Action: ApplyPreset ─────────────────────────

function Invoke-ApplyPreset {
    param([string]$Nic, [string]$Preset)
    Write-Log "Applying preset '$Preset' to $Nic"

    if (!$PresetDefinitions.ContainsKey($Preset)) {
        Send-Result -Ok $false -ActionName "ApplyPreset" -Nic $Nic -Errors @("Unknown preset: $Preset. Valid: $($PresetDefinitions.Keys -join ', ')")
        return
    }

    # Auto-backup first
    Write-Log "Auto-backup before preset apply..."
    Invoke-Backup -Nic $Nic | Out-Null
    # (backup outputs its own JSON; we continue regardless)

    $def = $PresetDefinitions[$Preset]
    $results = @()
    $hasError = $false

    # 1. NIC properties
    $currentProps = $null
    try {
        $currentProps = Get-NetAdapterAdvancedProperty -Name $Nic -ErrorAction Stop
    }
    catch {
        $results += @{ displayName = "(NIC Read)"; status = "Failed"; message = "$_" }
        $hasError = $true
    }

    if ($currentProps -and $def.nic) {
        foreach ($entry in $def.nic.GetEnumerator()) {
            $match = $currentProps | Where-Object { $_.DisplayName -eq $entry.Key }
            if ($null -eq $match) {
                $results += @{ displayName = $entry.Key; category = "nic"; status = "Skipped"; message = "Not supported on this adapter" }
                continue
            }
            if ($match.DisplayValue -eq $entry.Value) {
                $results += @{ displayName = $entry.Key; category = "nic"; status = "NoChange"; message = "Already set" }
                continue
            }
            try {
                Set-NetAdapterAdvancedProperty -Name $Nic -DisplayName $entry.Key -DisplayValue $entry.Value -ErrorAction Stop
                $results += @{ displayName = $entry.Key; category = "nic"; status = "Success"; previousValue = $match.DisplayValue; newValue = $entry.Value }
                Write-Log "$($entry.Key): $($match.DisplayValue) -> $($entry.Value)"
            }
            catch {
                $hasError = $true
                $results += @{ displayName = $entry.Key; category = "nic"; status = "Failed"; message = "$_" }
                Write-Log "$($entry.Key): FAILED - $_" "ERROR"
            }
        }
    }

    # 2. Netsh TCP global
    if ($def.netsh) {
        foreach ($entry in $def.netsh.GetEnumerator()) {
            $r = Set-TcpGlobalSetting -Key $entry.Key -Value $entry.Value
            $status = if ($r.ok) { "Success" } else { "Failed" }
            if (-not $r.ok) { $hasError = $true }
            $results += @{ displayName = "TCP: $($entry.Key)"; category = "netsh"; status = $status; newValue = $entry.Value; message = $r.message }
        }
    }

    # 3. Per-interface registry
    $guid = Get-AdapterInterfaceGuid -Nic $Nic
    if ($guid -and $def.registryInterface) {
        $ifPath = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\$guid"
        foreach ($entry in $def.registryInterface.GetEnumerator()) {
            $r = Set-RegistryValue -Path $ifPath -Name $entry.Key -Value $entry.Value
            $status = if ($r.ok) { "Success" } else { "Failed" }
            if (-not $r.ok) { $hasError = $true }
            $results += @{ displayName = "Reg: $($entry.Key)"; category = "registry-interface"; status = $status; newValue = "$($entry.Value)"; message = $r.message }
        }
    }

    # 4. System registry
    if ($def.registrySystem) {
        foreach ($entry in $def.registrySystem.GetEnumerator()) {
            $r = Set-RegistryValue -Path $entry.Value.path -Name $entry.Key -Value $entry.Value.value
            $status = if ($r.ok) { "Success" } else { "Failed" }
            if (-not $r.ok) { $hasError = $true }
            $results += @{ displayName = "Sys: $($entry.Key)"; category = "registry-system"; status = $status; newValue = "$($entry.Value.value)"; message = $r.message }
        }
    }

    # 5. Bounce adapter
    try {
        Write-Log "Bouncing adapter $Nic..."
        Restart-NetAdapter -Name $Nic -Confirm:$false -ErrorAction Stop
        Start-Sleep -Seconds 3
        $results += @{ displayName = "(Adapter Restart)"; category = "system"; status = "Success"; message = "Adapter bounced" }
        Write-Log "Adapter bounced successfully"
    }
    catch {
        $results += @{ displayName = "(Adapter Restart)"; category = "system"; status = "Failed"; message = "$_" }
        Write-Log "Adapter bounce failed: $_" "ERROR"
    }

    Send-Result -Ok (-not $hasError) -ActionName "ApplyPreset" -Nic $Nic -Results $results -Extra @{ preset = $Preset }
}

# ─────────────────── Action: GetPresets ──────────────────────────

function Invoke-GetPresets {
    $presets = @()
    foreach ($entry in $PresetDefinitions.GetEnumerator()) {
        $presets += @{
            name  = $entry.Key
            label = $entry.Value.label
        }
    }
    Send-Result -Ok $true -ActionName "GetPresets" -Results $presets
}

# ─────────────────────── Action: Backup ──────────────────────────

function Invoke-Backup {
    param([string]$Nic)
    Write-Log "Creating backup for $Nic"
    try {
        $safeName = $Nic -replace '[^\w\-]', '_'
        $nicDir = Join-Path $BackupRoot $safeName
        if (!(Test-Path $nicDir)) { New-Item -ItemType Directory -Force -Path $nicDir | Out-Null }

        $ts = Get-Date -Format "yyyyMMdd-HHmmss"
        $backupPath = Join-Path $nicDir "$ts.csv"
        $jsonPath = Join-Path $nicDir "$ts.json"

        # 1. NIC advanced properties → CSV (used by Restore action)
        $props = Get-NetAdapterAdvancedProperty -Name $Nic -ErrorAction Stop |
        Select-Object DisplayName, RegistryKeyword, DisplayValue, RegistryValue
        $props | Export-Csv -Path $backupPath -NoTypeInformation -Force

        # 2. Full settings snapshot → JSON (netsh + registry; not used by Restore yet, but restorable manually)
        $snapshot = @{
            timestamp = (Get-Date -Format "o")
            nic       = $Nic
            nicProps  = @($props)
            netsh     = @(Get-TcpGlobalSettings)
        }

        # Registry per-interface
        $guid = Get-AdapterInterfaceGuid -Nic $Nic
        if ($guid) {
            $snapshot["registryInterface"] = @(Get-InterfaceRegistrySettings -Guid $guid)
        }

        # Registry system-wide
        $snapshot["registrySystem"] = @(Get-SystemRegistrySettings)

        $snapshot | ConvertTo-Json -Depth 10 | Set-Content -Path $jsonPath -Encoding UTF8 -Force

        Write-Log "Backup saved: $backupPath (+ $jsonPath)"
        Send-Result -Ok $true -ActionName "Backup" -Nic $Nic `
            -Results @(@{ path = $backupPath; jsonPath = $jsonPath; settingsCount = $props.Count }) `
            -Extra @{ backupPath = $backupPath; jsonPath = $jsonPath }
    }
    catch {
        Write-Log "Backup failed for $Nic : $_" "ERROR"
        Send-Result -Ok $false -ActionName "Backup" -Nic $Nic -Errors @("$_")
    }
}

# ─────────────────────── Action: Preview ─────────────────────────

function Invoke-Preview {
    param([string]$Nic)
    Write-Log "Previewing changes for $Nic"

    # Use Gaming preset for preview (legacy behavior)
    $preset = $PresetDefinitions["Gaming"]
    try {
        $currentProps = Get-NetAdapterAdvancedProperty -Name $Nic -ErrorAction Stop
        $diffs = @()

        foreach ($entry in $preset.nic.GetEnumerator()) {
            $match = $currentProps | Where-Object { $_.DisplayName -eq $entry.Key }
            if ($null -eq $match) {
                $diffs += @{
                    displayName  = $entry.Key
                    currentValue = "(not supported)"
                    newValue     = $entry.Value
                    status       = "Skipped"
                    reason       = "Property not found on this adapter"
                }
            }
            elseif ($match.DisplayValue -eq $entry.Value) {
                $diffs += @{
                    displayName  = $entry.Key
                    currentValue = $match.DisplayValue
                    newValue     = $entry.Value
                    status       = "NoChange"
                    reason       = "Already set to desired value"
                }
            }
            else {
                $diffs += @{
                    displayName  = $entry.Key
                    currentValue = $match.DisplayValue
                    newValue     = $entry.Value
                    status       = "WillChange"
                    reason       = ""
                }
            }
        }

        Send-Result -Ok $true -ActionName "Preview" -Nic $Nic -Results $diffs
    }
    catch {
        Write-Log "Preview failed for $Nic : $_" "ERROR"
        Send-Result -Ok $false -ActionName "Preview" -Nic $Nic -Errors @("$_")
    }
}

# ─────────────────────── Action: Apply (legacy) ──────────────────

function Invoke-Apply {
    param([string]$Nic)
    # Redirect to ApplyPreset with Gaming
    Invoke-ApplyPreset -Nic $Nic -Preset "Gaming"
}

# ─────────────────────── Action: Restore ─────────────────────────

function Invoke-Restore {
    param([string]$Nic)
    Write-Log "Restoring settings for $Nic"

    $safeName = $Nic -replace '[^\w\-]', '_'
    $nicDir = Join-Path $BackupRoot $safeName

    if (!(Test-Path $nicDir)) {
        Send-Result -Ok $false -ActionName "Restore" -Nic $Nic -Errors @("No backups found for this adapter.")
        return
    }

    $latestBackup = Get-ChildItem -Path $nicDir -Filter "*.csv" | Sort-Object Name -Descending | Select-Object -First 1
    if ($null -eq $latestBackup) {
        Send-Result -Ok $false -ActionName "Restore" -Nic $Nic -Errors @("No backup files found. Run a backup first.")
        return
    }

    Write-Log "Restoring from: $($latestBackup.FullName)"

    try {
        $backupData = Import-Csv -Path $latestBackup.FullName -ErrorAction Stop
    }
    catch {
        Send-Result -Ok $false -ActionName "Restore" -Nic $Nic -Errors @("Cannot read backup file: $_")
        return
    }

    $currentProps = Get-NetAdapterAdvancedProperty -Name $Nic -ErrorAction SilentlyContinue
    $results = @()
    $hasError = $false

    foreach ($row in $backupData) {
        $match = $currentProps | Where-Object { $_.DisplayName -eq $row.DisplayName }
        if ($null -eq $match) {
            $results += @{ displayName = $row.DisplayName; status = "Skipped"; reason = "Property no longer exists" }
            continue
        }
        if ($match.DisplayValue -eq $row.DisplayValue) {
            $results += @{ displayName = $row.DisplayName; status = "NoChange"; reason = "Already at backup value" }
            continue
        }
        try {
            Set-NetAdapterAdvancedProperty -Name $Nic -DisplayName $row.DisplayName -DisplayValue $row.DisplayValue -ErrorAction Stop
            $results += @{ displayName = $row.DisplayName; previousValue = $match.DisplayValue; restoredValue = $row.DisplayValue; status = "Success" }
            Write-Log "$($row.DisplayName): Restored to $($row.DisplayValue)"
        }
        catch {
            $hasError = $true
            $results += @{ displayName = $row.DisplayName; status = "Failed"; reason = "$_" }
            Write-Log "$($row.DisplayName): RESTORE FAILED - $_" "ERROR"
        }
    }

    # Bounce adapter
    try {
        Restart-NetAdapter -Name $Nic -Confirm:$false -ErrorAction Stop
        Start-Sleep -Seconds 3
    }
    catch {
        $results += @{ displayName = "(Adapter Restart)"; status = "Failed"; reason = "$_" }
    }

    Send-Result -Ok (-not $hasError) -ActionName "Restore" -Nic $Nic -Results $results -Extra @{ backupFile = $latestBackup.FullName }
}

# ─────────────────────── Main Dispatcher ─────────────────────────

Write-Log "Action=$Action NicName=$NicName PresetName=$PresetName"

switch ($Action) {
    "ListNics" { Invoke-ListNics }
    "Show" { if (!$NicName) { Send-Result -Ok $false -ActionName "Show" -Errors @("NicName is required") } else { Invoke-Show -Nic $NicName } }
    "Backup" { if (!$NicName) { Send-Result -Ok $false -ActionName "Backup" -Errors @("NicName is required") } else { Invoke-Backup -Nic $NicName } }
    "Preview" { if (!$NicName) { Send-Result -Ok $false -ActionName "Preview" -Errors @("NicName is required") } else { Invoke-Preview -Nic $NicName } }
    "Apply" { if (!$NicName) { Send-Result -Ok $false -ActionName "Apply" -Errors @("NicName is required") } else { Invoke-Apply -Nic $NicName } }
    "Restore" { if (!$NicName) { Send-Result -Ok $false -ActionName "Restore" -Errors @("NicName is required") } else { Invoke-Restore -Nic $NicName } }
    "GetAllSettings" { if (!$NicName) { Send-Result -Ok $false -ActionName "GetAllSettings" -Errors @("NicName is required") } else { Invoke-GetAllSettings -Nic $NicName } }
    "SetSingleSetting" {
        if (!$NicName -or !$SettingCategory -or !$SettingName) {
            Send-Result -Ok $false -ActionName "SetSingleSetting" -Errors @("NicName, SettingCategory, and SettingName are required")
        }
        else {
            Invoke-SetSingleSetting -Nic $NicName -Category $SettingCategory -Name $SettingName -Value $SettingValue
        }
    }
    "ApplyPreset" {
        if (!$NicName -or !$PresetName) {
            Send-Result -Ok $false -ActionName "ApplyPreset" -Errors @("NicName and PresetName are required")
        }
        else {
            Invoke-ApplyPreset -Nic $NicName -Preset $PresetName
        }
    }
    "GetPresets" { Invoke-GetPresets }
    "GetLinkStatus" {
        if (!$NicName) { Send-Result -Ok $false -ActionName "GetLinkStatus" -Errors @("NicName is required") }
        else {
            try {
                $adapter = Get-NetAdapter -Name $NicName -ErrorAction Stop
                Send-Result -Ok $true -ActionName "GetLinkStatus" -Nic $NicName -Results @(@{ status = $adapter.Status })
            }
            catch {
                Send-Result -Ok $false -ActionName "GetLinkStatus" -Nic $NicName -Errors @($_.Exception.Message)
            }
        }
    }
    "Benchmark" {
        try {
            # Warm up pings (discard first few to allow adapter to settle)
            $null = Test-Connection -ComputerName $BenchmarkTarget -Count 3 -ErrorAction SilentlyContinue
            
            # Actual benchmark
            $pings = Test-Connection -ComputerName $BenchmarkTarget -Count $PingCount -ErrorAction SilentlyContinue
            
            if (!$pings -or $pings.Count -eq 0) {
                throw "Could not reach target $BenchmarkTarget"
            }
            
            # On PS 5.1, Status may be null for successful pings; use ResponseTime >= 0
            $received = @($pings | Where-Object { $_.ResponseTime -ge 0 }).Count
            $loss = 100 - (($received / $PingCount) * 100)
            
            $times = @($pings | Where-Object { $_.ResponseTime -ge 0 } | Select-Object -ExpandProperty ResponseTime)
            
            if ($times.Count -eq 0) {
                throw "No valid latency data recorded"
            }
            
            $avg = ($times | Measure-Object -Average).Average
            $min = ($times | Measure-Object -Minimum).Minimum
            $max = ($times | Measure-Object -Maximum).Maximum
            
            # Calculate jitter (standard deviation approximation or avg of differences)
            $jitter = 0
            if ($times.Count -gt 1) {
                # Standard deviation
                $variance = ($times | ForEach-Object { [math]::Pow($_ - $avg, 2) } | Measure-Object -Average).Average
                $jitter = [math]::Sqrt($variance)
            }
            
            $avg = [math]::Round($avg, 2)
            $jitter = [math]::Round($jitter, 2)
            $loss = [math]::Round($loss, 2)
            
            # Score formula: lower is better. 
            # 1ms latency = 1pt, 1ms jitter = 2pts, 1% packet loss = 50pts
            $score = [math]::Round($avg + ($jitter * 2) + ($loss * 50), 2)
            
            $benchRes = @{
                target     = $BenchmarkTarget
                pings      = $PingCount
                avgLatency = $avg
                minLatency = $min
                maxLatency = $max
                jitter     = $jitter
                packetLoss = $loss
                score      = $score
            }
            
            Send-Result -Ok $true -ActionName "Benchmark" -Nic $NicName -Extra @{ benchmark = $benchRes }
        }
        catch {
            Send-Result -Ok $false -ActionName "Benchmark" -Errors @($_.Exception.Message)
        }
    }
}
