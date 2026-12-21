# 青逝痕 Tenkinoko 制作
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version,
    [ValidateSet('stronghold', 'telemetry')]
    [string]$Product = 'stronghold',
    [switch]$SkipWebBuild,
    [ValidatePattern('^[a-fA-F0-9]{64}$')]
    [string]$ReuseCaptureSha256,
    [switch]$TestBuild
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$previousProduct = $env:PRTS_PRODUCT
Push-Location $root
try {
    $productConfig = Get-Content -LiteralPath "products/$Product/product.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $SkipWebBuild) {
        $env:PRTS_PRODUCT = $Product
        & npm.cmd run lint
        if ($LASTEXITCODE -ne 0) { throw "类型检查失败（$LASTEXITCODE）。" }
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw "前端构建失败（$LASTEXITCODE）。" }
    }

    if ($ReuseCaptureSha256) {
        $captureHash = (Get-FileHash -LiteralPath 'work/windows-capture/window-capture.dll' -Algorithm SHA256).Hash
        if ($captureHash -ne $ReuseCaptureSha256) { throw '已有单窗口采集组件与指定 SHA-256 不一致。' }
        Write-Output "复用已核验的单窗口采集组件：$captureHash"
    } else {
        & pwsh.exe -NoProfile -File (Join-Path $PSScriptRoot 'build-window-capture.ps1')
        if ($LASTEXITCODE -ne 0) { throw 'Windows 单窗口采集组件编译失败。' }
    }

    $workerExe = "$($productConfig.desktop.workerRuntimeDir)/$($productConfig.desktop.workerName).exe"
    $required = @(
        'dist/index.html',
        'work/windows-capture/window-capture.dll',
        'dist/product.json',
        'node_modules/electron/dist/electron.exe',
        $workerExe,
        "products/$Product/electron/app.ico",
        "products/$Product/electron/startup.bmp"
    )
    if ($productConfig.desktop.useTray) {
        $required += "products/$Product/electron/tray.ico"
    }
    foreach ($file in $required) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "缺少打包输入：$file" }
    }

    $builtProduct = Get-Content -LiteralPath 'dist/product.json' -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($builtProduct.id -ne $Product) {
        throw "dist/ 构建产物属于 $($builtProduct.id)，与目标产品 $Product 不一致；请勿跳过前端构建或重新设置 PRTS_PRODUCT=$Product。"
    }

    $workerDir = $productConfig.desktop.workerRuntimeDir
    $workerCorePairs = @(
        @{ Source = 'electron/prts_battle_core/stronghold_catalog.json'; Built = "$workerDir/_internal/prts_battle_core/stronghold_catalog.json" },
        @{ Source = 'electron/prts_battle_core/enemy_power.json'; Built = "$workerDir/_internal/prts_battle_core/enemy_power.json" }
    )
    foreach ($pair in $workerCorePairs) {
        if (!(Test-Path -LiteralPath $pair.Built -PathType Leaf)) {
            throw "缺少战报 Worker 数据文件：$($pair.Built)，请先运行 ./scripts/build-windows-worker.ps1 -Product $Product。"
        }
        $srcHash = (Get-FileHash -LiteralPath $pair.Source -Algorithm SHA256).Hash
        $dstHash = (Get-FileHash -LiteralPath $pair.Built -Algorithm SHA256).Hash
        if ($srcHash -ne $dstHash) {
            throw "战报 Worker 内置数据已过期：$($pair.Built) 与 $($pair.Source) 不一致，请先运行 ./scripts/build-windows-worker.ps1 -Product $Product 重建。"
        }
    }
    $workerExeTime = (Get-Item -LiteralPath $workerExe).LastWriteTimeUtc
    $newestPy = Get-ChildItem -LiteralPath 'electron/battle-report-worker.py', 'electron/prts_battle_core' -Filter '*.py' -Recurse |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if ($newestPy -and $workerExeTime -lt $newestPy.LastWriteTimeUtc) {
        throw "战报 Worker 可执行文件已过期（早于 $($newestPy.FullName)），请先运行 ./scripts/build-windows-worker.ps1 -Product $Product 重建。"
    }

    $probe = '' | & $workerExe '--battle-report-check'
    if ($LASTEXITCODE -ne 0 -or $probe -notcontains 'PRTS_BATTLE_REPORT_READY') {
        throw "战报运行库未就绪，请先运行 ./scripts/build-windows-worker.ps1 -Product $Product。"
    }

    $argsForPack = @($Product, $Version)
    if ($TestBuild) { $argsForPack += '--test-build' }
    & node.exe './scripts/package-windows.cjs' @argsForPack
    if ($LASTEXITCODE -ne 0) { throw "Windows 打包失败（$LASTEXITCODE）。" }
} finally {
    $env:PRTS_PRODUCT = $previousProduct
    Pop-Location
}
