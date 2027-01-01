#requires -Version 7
param(
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$')][string]$Repo,
    [string[]]$Notes = @()
)
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
. "$PSScriptRoot\payload.ps1"
node -e "if(!require('semver').valid(process.argv[1]) || /^v|\s/.test(process.argv[1])) process.exit(1)" -- $Version
if ($LASTEXITCODE) { throw '请使用标准 SemVer 版本号' }
npm version $Version --no-git-tag-version --allow-same-version --ignore-scripts
if ($LASTEXITCODE) { throw '版本同步失败' }
$package = Get-Content package.json -Raw | ConvertFrom-Json
$config = Get-Content update-config.json -Raw | ConvertFrom-Json
$config.updateFeedUrl = "https://github.com/$Repo/releases/latest/download/latest.json"
$config | ConvertTo-Json | Set-Content update-config.json -Encoding utf8NoBOM
$out = New-Item -Force -ItemType Directory dist/releases
$temp = Join-Path $out.Parent.FullName ("payload-" + [guid]::NewGuid())
$file = "tradingagents-app-v$Version.zip"
$zip = Join-Path $out.FullName $file
try {
    Copy-AppPayload $temp
    $archive = "$temp.zip"
    [IO.Compression.ZipFile]::CreateFromDirectory($temp,$archive)
    Move-Item -LiteralPath $archive -Destination $zip -Force
} finally {
    if ((Split-Path $temp) -eq (Join-Path $PWD 'dist') -and (Test-Path -LiteralPath $temp)) {
        Remove-Item -LiteralPath $temp -Recurse -Force
    }
}
$base = "https://github.com/$Repo/releases"
[ordered]@{
    version = $Version
    minShellVersion = $package.shellVersion
    publishedAt = [DateTime]::UtcNow.ToString('o')
    notes = @($Notes)
    downloadUrls = @("$base/download/v$Version/$file")
    installerUrl = "$base/tag/v$Version"
    sha256 = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
} | ConvertTo-Json | Set-Content dist/releases/latest.json -Encoding utf8NoBOM
Write-Host "请在公开仓库 $Repo 创建 v$Version Release，上传 dist/releases/ 下的 $file 和 latest.json，并设为最新正式版。"
Write-Host "若提高了 shellVersion，请同时上传 npm run desktop 生成的完整安装包。"
Write-Host "可选手动命令（未执行） gh release create v$Version dist/releases/$file dist/releases/latest.json --repo $Repo --generate-notes"
