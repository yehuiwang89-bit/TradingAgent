param(
    [Parameter(Mandatory)][string]$App,
    [Parameter(Mandatory)][string]$DataRoot,
    [int]$NodeId, [int]$DesktopPid, [string]$Version, [string]$Digest
)
# Runs under Windows PowerShell 5.1 from a private per-update staging directory.
$ErrorActionPreference = 'Stop'
$job = Split-Path $PSScriptRoot -Leaf
$exe = Join-Path (Split-Path $App) 'TradingAgent.exe'
$log = Join-Path $DataRoot 'logs\updater.log'
$next = Join-Path $PSScriptRoot 'new'
$backup = Join-Path $App '.backup'
$candidate = Join-Path $App ('.new-' + $job)
function Write-UpdateLog([string]$Message) {
    # Log failures must never prevent restoration (e.g. a full disk).
    try { [IO.File]::AppendAllText($log, [DateTime]::UtcNow.ToString('o') + ' ' + $Message + [Environment]::NewLine) } catch {}
}
function Move-AppItem($from,$to) {
    if ([IO.Directory]::Exists($from)) { [IO.Directory]::Move($from,$to) }
    else { [IO.File]::Move($from,$to) }
}
function Expand-App {
    $zip = Join-Path $PSScriptRoot 'app.zip'
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Digest) { throw 'SHA-256 mismatch' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $size = 0L
        if ($archive.Entries.Count -gt 20000) { throw 'Too many files' }
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName.Replace('\','/')
            $size += $entry.Length
            if ($size -gt 768MB -or $name -notmatch '^(?:[a-z0-9_-]+\.mjs|package\.json|update-config\.json|apply-update\.ps1|(?:public|node_modules)/.+)$' -or
                $name -match '(^|/)(\.{1,2}|\.git|\.env[^/]*|con|prn|aux|nul|com\d|lpt\d)(/|$)|[:*?"<>|\x00-\x1f]|[. ](/|$)|//' ) { throw 'Unsafe archive path' }
            $dest = [IO.Path]::GetFullPath((Join-Path $next $name))
            if (!$dest.StartsWith($next + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid destination' }
            if (!$entry.Name) { continue }
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$dest,$false)
        }
    } finally { $archive.Dispose() }
    foreach ($file in 'server.mjs','main.mjs','paths.mjs','updater.mjs','public\index.html','public\updates.js','public\app.js','update-config.json','apply-update.ps1','node_modules\semver\package.json') {
        if (!(Get-Item -LiteralPath (Join-Path $next $file)).Length) { throw "Missing $file" }
    }
    $package = Get-Content -Raw -LiteralPath "$next\package.json" -Encoding UTF8 | ConvertFrom-Json
    if ($package.version -cne $Version -or $package.name -ne 'tradingagents-local-dashboard') { throw 'Unexpected package identity' }
}
function Wait-ForFile($name,$seconds) {
    $file = Join-Path $PSScriptRoot $name
    $until = [DateTime]::UtcNow.AddSeconds($seconds)
    do {
        if ([IO.File]::Exists($file)) {
            try { $value = [IO.File]::ReadAllText($file); if ($value) { return $value } } catch [IO.IOException] {}
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $until)
    throw "Timed out waiting for $name"
}

$old = @()
$installed = @()
$restart = $false
$launched = $null
try {
    if ((Join-Path $DataRoot "updates\staging\$job") -ne $PSScriptRoot -or $job -notmatch '^app-[a-z0-9]{6}$' -or
        (Split-Path $App -Leaf) -ne 'app' -or (Test-Path -LiteralPath $backup) -or (Test-Path -LiteralPath $candidate)) {
        throw 'Invalid staging directory or unresolved backup'
    }
    $node = Get-Process -Id $NodeId
    $shell = Get-Process -Id $DesktopPid
    if ($node.Path -ne (Join-Path $App 'node.exe') -or $shell.Path -ne $exe) { throw 'Process identity mismatch' }
    # Retain handles so a recycled PID cannot target a different process.
    $null = $node.Handle
    $null = $shell.Handle
    Expand-App
    Write-UpdateLog "v$Version SHA-256 and archive verified"
    Copy-Item -LiteralPath $next -Destination $candidate -Recurse
    $items = Get-ChildItem -LiteralPath $candidate -Force
    [IO.File]::WriteAllText("$PSScriptRoot\ready",'1')
    $null = Wait-ForFile 'commit' 10
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while ((!$node.HasExited -or !$shell.HasExited) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    foreach ($process in $node,$shell) {
        if (!$process.HasExited) {
            Write-UpdateLog "Stopping remaining PID $($process.Id)"
            $process.Kill()
            if (!$process.WaitForExit(3000)) { throw 'Process still running' }
        }
    }
    $restart = $true
    Write-UpdateLog "Node $NodeId and shell $DesktopPid exited"
    New-Item -ItemType Directory -Path $backup | Out-Null
    foreach ($item in $items) {
        $target = Join-Path $App $item.Name
        if (Test-Path -LiteralPath $target) {
            if ((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link in app' }
            Move-AppItem $target (Join-Path $backup $item.Name)
            $old += $item.Name
        }
    }
    Write-UpdateLog "Backup complete ($($old.Count) entries)"
    foreach ($item in $items) {
        Move-AppItem $item.FullName (Join-Path $App $item.Name)
        $installed += $item.Name
    }
    Write-UpdateLog "Application replaced, restarting v$Version"
    $env:TRADINGAGENTS_UPDATED = $job
    $launched = Start-Process -FilePath $exe -WorkingDirectory (Split-Path $App) -PassThru
    if ((Wait-ForFile 'started' 35) -cne $Version -or $launched.HasExited) { throw 'Version confirmation failed' }
    Write-UpdateLog "Desktop ready v$Version PID $($launched.Id)"
} catch {
    Write-UpdateLog "ERROR $($_.Exception.Message)"
    if ($restart) {
        try {
            if ($launched -and !$launched.HasExited) {
                $null = $launched.CloseMainWindow()
                if (!$launched.WaitForExit(3000)) { $launched.Kill(); $launched.WaitForExit() }
            }
            foreach ($name in $installed) { Move-AppItem (Join-Path $App $name) (Join-Path $candidate $name) }
            foreach ($name in $old) { Move-AppItem (Join-Path $backup $name) (Join-Path $App $name) }
            Write-UpdateLog "Rollback complete ($($old.Count) entries)"
            $env:TRADINGAGENTS_UPDATED = 'rollback'
            Start-Process -FilePath $exe -WorkingDirectory (Split-Path $App)
        } catch {
            Write-UpdateLog "Rollback failed, retaining backup: $($_.Exception.Message)"
            exit 2
        }
    } else {
        if (Test-Path -LiteralPath $candidate) { Remove-Item -LiteralPath $candidate -Recurse -Force }
        [IO.File]::WriteAllText("$PSScriptRoot\failed",'1')
        exit 1
    }
}
foreach ($path in $candidate,$backup,$PSScriptRoot) {
    if (Test-Path -LiteralPath $path) {
        try { Remove-Item -LiteralPath $path -Recurse -Force }
        catch { Write-UpdateLog "Cleanup failed: $($_.Exception.Message)" }
    }
}
Write-UpdateLog 'Cleanup finished'
