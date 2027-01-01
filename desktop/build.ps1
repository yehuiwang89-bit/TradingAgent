$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$cache = 'dist\cache'
$build = 'dist\win-x64'
$app = "$build\app"
$cli = Join-Path (npm root -g) 'tradingagents'
if (!(Test-Path "$cli\dist\cli\main.js") -or (Get-Content "$cli\package.json" -Raw | ConvertFrom-Json).version -ne '1.0.4') {
    throw '需要已验证的 TradingAgents CLI 1.0.4'
}
$node = (Get-Command node.exe).Source
if ((node -p 'process.arch') -ne 'x64' -or (node -v) -ne 'v24.18.0') { throw '请使用 Windows x64 Node.js v24.18.0，确保随包许可文件对应。' }
function Get-BuildDependency($uri,$file,$hash) {
    if (!(Test-Path $file)) { Invoke-WebRequest $uri -OutFile $file -TimeoutSec 180 }
    if ((Get-FileHash $file).Hash -ne $hash) { throw "依赖校验失败 $file" }
}
New-Item -ItemType Directory -Force $cache | Out-Null
Get-BuildDependency 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.3650.58/microsoft.web.webview2.1.0.3650.58.nupkg' "$cache\webview2.zip" '911A472128C82AC8BAA0C486C23342CC9DD6E7DC50D754E676726642CA065C60'
Get-BuildDependency 'https://raw.githubusercontent.com/nodejs/node/v24.18.0/LICENSE' "$cache\node-LICENSE.txt" '148EACF7863EF4329224A29398623077200A27194AA075569FAF4A0A85566CA5'
tar -xf "$cache\webview2.zip" -C $cache lib/net462/Microsoft.Web.WebView2.Core.dll lib/net462/Microsoft.Web.WebView2.WinForms.dll runtimes/win-x64/native/WebView2Loader.dll LICENSE.txt NOTICE.txt
if ($LASTEXITCODE) { throw 'WebView2 SDK 解压失败' }
python desktop\icon.py
if ($LASTEXITCODE) { throw '图标生成失败' }
if (Test-Path $build) {
    $path = (Resolve-Path $build).Path
    if ($path -ne (Join-Path $PWD 'dist\win-x64') -or (Get-Item $path).LinkType -or (Get-Item dist).LinkType) { throw '打包目录异常' }
    Remove-Item -LiteralPath $path -Recurse -Force
}
New-Item -ItemType Directory -Force "$app\public","$app\cli","$app\licenses" | Out-Null
Copy-Item "$cache\lib\net462\Microsoft.Web.WebView2.*.dll","$cache\runtimes\win-x64\native\WebView2Loader.dll" $build
Copy-Item "$cache\LICENSE.txt","$cache\NOTICE.txt","$cache\node-LICENSE.txt" "$app\licenses"
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /utf8output /target:winexe /platform:x64 /codepage:65001 /win32icon:dist\TradingAgent.ico "/out:$build\TradingAgent.exe" "/r:$build\Microsoft.Web.WebView2.Core.dll" "/r:$build\Microsoft.Web.WebView2.WinForms.dll" desktop\TradingAgent.cs
if ($LASTEXITCODE) { throw '启动器编译失败' }
Copy-Item $node,server.mjs,stocks.mjs,watchlist.mjs,package.json,analysis.mjs,news.mjs,news-pdf.mjs,macro.mjs,market-live.mjs,calendar.mjs,public-data.mjs,desktop\main.mjs $app
Copy-Item public\app.js,public\news.js,public\macro.js,public\style.css,public\tesla.svg,public\nvidia.svg,public\spacex.svg,public\spcx.png,desktop\logo.svg "$app\public"
$html = (Get-Content public\index.html -Raw -Encoding utf8).Replace('TradingAgents','TradingAgent').Replace('<html lang="zh-CN">','<html lang="zh-CN" data-desktop>')
$html | Set-Content "$app\public\index.html" -Encoding utf8NoBOM
Copy-Item "$cli\package.json","$cli\LICENSE" "$app\cli"
function Copy-RuntimeFiles($source,$target) {
    robocopy $source $target /E /R:1 /W:1 /XJ /NFL /NDL /NJH /NJS /NP /XD .bin .git /XF *.ts *.map .npmrc .env* .package-lock.json | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "复制失败 $source" }
}
Copy-RuntimeFiles "$cli\dist" "$app\cli\dist"
Copy-RuntimeFiles "$cli\node_modules" "$app\cli\node_modules"
$packages = (Get-Content package-lock.json -Raw | ConvertFrom-Json -AsHashtable).packages.Keys
foreach ($pkg in $packages) {
    if ($pkg -like 'node_modules/*') { Copy-RuntimeFiles $pkg "$app\$pkg" }
}
& "$app\node.exe" "$app\cli\dist\cli\main.js" --version
if ($LASTEXITCODE) { throw '内置 CLI 自检失败' }
makensis -V2 -INPUTCHARSET UTF8 desktop\setup.nsi
if ($LASTEXITCODE) { throw '生成安装包失败' }
Get-Item dist\TradingAgent-Setup-2.0.0-x64.exe | Select-Object FullName,Length
