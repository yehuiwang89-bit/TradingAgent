function Copy-RuntimeFiles($source,$target) {
    robocopy $source $target /E /R:1 /W:1 /XJ /NFL /NDL /NJH /NJS /NP /XD .bin .git browser-extension /XF *.log *.tmp *.local *.key *.pem *.ts *.map .npmrc .env* .package-lock.json | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "复制失败 $source" }
}
function Copy-AppPayload($app) {
    $cfg = Get-Content update-config.json -Raw | ConvertFrom-Json
    foreach ($url in @($cfg.updateFeedUrl) + @($cfg.fallbackUrls)) {
        $uri = [uri]$url
        if (!$uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
            throw '出包仅允许无凭据的公开 HTTPS 更新源'
        }
    }
    New-Item -ItemType Directory -Force "$app\public" | Out-Null
    Copy-Item paths.mjs,updater.mjs,update-config.json,desktop\apply-update.ps1,server.mjs,stocks.mjs,watchlist.mjs,package.json,analysis.mjs,cloud-news.mjs,news.mjs,news-pdf.mjs,macro.mjs,market-live.mjs,calendar.mjs,public-data.mjs,desktop\main.mjs $app
    Copy-Item public\app.js,public\updates.js,public\bull.svg,public\bear.svg,public\news.js,public\macro.js,public\style.css,public\tesla.svg,public\nvidia.svg,public\spacex.svg,public\spcx.png,desktop\logo.svg "$app\public"
    $html = (Get-Content public\index.html -Raw -Encoding utf8).Replace('TradingAgents','TradingAgent').Replace('<html lang="zh-CN">','<html lang="zh-CN" data-desktop>')
    $html | Set-Content "$app\public\index.html" -Encoding utf8NoBOM
    $packages = (Get-Content package-lock.json -Raw | ConvertFrom-Json -AsHashtable).packages
    foreach ($pkg in $packages.Keys) {
        if ($pkg -like 'node_modules/*' -and !$packages[$pkg].dev) {
            Copy-RuntimeFiles $pkg "$app\$pkg"
        }
    }
}
