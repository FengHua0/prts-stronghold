# 青逝痕 Tenkinoko 制作
$ErrorActionPreference = 'Stop'
$requireJavaTests = ($env:PRTS_REQUIRE_JAVA_TESTS -eq '1')
if ($env:PRTS_SKIP_JAVA_TESTS -eq '1' -and -not $requireJavaTests) {
    Write-Output '[SKIP] PRTS_SKIP_JAVA_TESTS=1 已设置，跳过 Android Java 单元测试。'
    exit 0
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (-not (Get-Command Get-FileHash -ErrorAction SilentlyContinue)) {
    Import-Module "$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction SilentlyContinue
}
if (-not (Get-Command Get-FileHash -ErrorAction SilentlyContinue)) {
    function Get-FileHash([string]$LiteralPath, [string]$Algorithm = 'SHA256') {
        $sha = [System.Security.Cryptography.HashAlgorithm]::Create($Algorithm)
        $stream = [System.IO.File]::OpenRead($LiteralPath)
        try {
            $bytes = $sha.ComputeHash($stream)
            return [PSCustomObject]@{ Hash = ([BitConverter]::ToString($bytes) -replace '-', '') }
        } finally {
            $stream.Dispose()
            $sha.Dispose()
        }
    }
}
. "$PSScriptRoot\prepare-android-ocr.ps1"

$projectRoot = Split-Path -Parent $PSScriptRoot

function Find-JdkHome {
    $candidates = [Collections.Generic.List[string]]::new()
    if (-not [string]::IsNullOrWhiteSpace($env:JAVA_HOME)) {
        $candidates.Add($env:JAVA_HOME.Trim())
    }
    $jdksRoot = Join-Path $env:USERPROFILE '.jdks'
    if (Test-Path -LiteralPath $jdksRoot -PathType Container) {
        foreach ($dir in (Get-ChildItem -LiteralPath $jdksRoot -Directory -Filter 'jbr-*' | Sort-Object Name -Descending)) {
            $candidates.Add($dir.FullName)
        }
    }
    $javacCmd = Get-Command javac -ErrorAction SilentlyContinue
    if ($javacCmd -and $javacCmd.Source) {
        $binDir = Split-Path -Parent $javacCmd.Source
        $candidates.Add((Split-Path -Parent $binDir))
    }
    $exeSuffix = if ($env:OS -eq 'Windows_NT' -or $PSVersionTable.PSVersion.Major -lt 6 -or $IsWindows) { '.exe' } else { '' }
    foreach ($homeDir in $candidates) {
        if ([string]::IsNullOrWhiteSpace($homeDir)) { continue }
        $javac = Join-Path $homeDir "bin\javac$exeSuffix"
        $java = Join-Path $homeDir "bin\java$exeSuffix"
        if ((Test-Path -LiteralPath $javac -PathType Leaf) -and (Test-Path -LiteralPath $java -PathType Leaf)) {
            return $homeDir
        }
    }
    throw "未找到可用的 JDK（需要 bin\javac$exeSuffix 与 bin\java$exeSuffix）。请设置 JAVA_HOME 或安装 JBR/JDK。"
}

function Find-AndroidSdkAndJar {
    $roots = [Collections.Generic.List[string]]::new()
    foreach ($candidate in @($env:ANDROID_SDK_ROOT, $env:ANDROID_HOME, (Join-Path $env:LOCALAPPDATA 'Android\Sdk'))) {
        if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate -PathType Container)) {
            $roots.Add($candidate.Trim())
        }
    }
    foreach ($sdkRoot in $roots) {
        $platformsDir = Join-Path $sdkRoot 'platforms'
        if (!(Test-Path -LiteralPath $platformsDir -PathType Container)) { continue }
        $platforms = Get-ChildItem -LiteralPath $platformsDir -Directory -Filter 'android-*' | Sort-Object {
            if ($_.Name -match '^android-(\d+(?:\.\d+)?)') { [double]$Matches[1] } else { 0.0 }
        } -Descending
        foreach ($platform in $platforms) {
            $jarPath = Join-Path $platform.FullName 'android.jar'
            if (Test-Path -LiteralPath $jarPath -PathType Leaf) {
                $buildToolsDir = ''
                $btRoot = Join-Path $sdkRoot 'build-tools'
                if (Test-Path -LiteralPath $btRoot -PathType Container) {
                    $bt = Get-ChildItem -LiteralPath $btRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
                    if ($bt) { $buildToolsDir = $bt.FullName }
                }
                return [PSCustomObject]@{ SdkRoot = $sdkRoot; AndroidJar = $jarPath; BuildTools = $buildToolsDir }
            }
        }
    }
    throw '未找到 Android SDK platforms\android-*\android.jar。请设置 ANDROID_SDK_ROOT 或 ANDROID_HOME。'
}

function Find-OrgJsonJar {
    $gradleCaches = Join-Path $env:USERPROFILE '.gradle\caches'
    if (!(Test-Path -LiteralPath $gradleCaches -PathType Container)) {
        throw "未找到 Gradle 缓存目录：$gradleCaches"
    }
    $fastRoot = Join-Path $gradleCaches 'modules-2\files-2.1\org.json'
    $searchRoots = if (Test-Path -LiteralPath $fastRoot -PathType Container) { @($fastRoot, $gradleCaches) } else { @($gradleCaches) }
    foreach ($root in $searchRoots) {
        $found = Get-ChildItem -LiteralPath $root -Filter 'json-*.jar' -File -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -notmatch '-(?:sources|javadoc)\.jar$' } |
            Sort-Object FullName -Descending |
            Select-Object -First 1
        if ($found) { return $found.FullName }
    }
    throw "未在 $gradleCaches 中找到 org.json (json-*.jar)。"
}

function Write-StubRJava([string]$ResDir, [string]$OutFile) {
    $strings = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
    $bools = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
    $integers = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
    $colors = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
    $drawables = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
    $mipmaps = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)

    $valuesDir = Join-Path $ResDir 'values'
    if (Test-Path -LiteralPath $valuesDir -PathType Container) {
        foreach ($xmlFile in (Get-ChildItem -LiteralPath $valuesDir -Filter '*.xml' -File)) {
            [xml]$doc = Get-Content -LiteralPath $xmlFile.FullName -Raw -Encoding UTF8
            foreach ($node in $doc.resources.ChildNodes) {
                if ($node -isnot [Xml.XmlElement]) { continue }
                $name = $node.GetAttribute('name')
                if ([string]::IsNullOrWhiteSpace($name)) { continue }
                switch ($node.LocalName) {
                    'string' { $null = $strings.Add($name) }
                    'bool' { $null = $bools.Add($name) }
                    'integer' { $null = $integers.Add($name) }
                    'color' { $null = $colors.Add($name) }
                }
            }
        }
    }
    foreach ($d in (Get-ChildItem -LiteralPath $ResDir -Directory -Filter 'drawable*')) {
        foreach ($f in (Get-ChildItem -LiteralPath $d.FullName -File)) { $null = $drawables.Add($f.BaseName) }
    }
    foreach ($d in (Get-ChildItem -LiteralPath $ResDir -Directory -Filter 'mipmap*')) {
        foreach ($f in (Get-ChildItem -LiteralPath $d.FullName -File)) { $null = $mipmaps.Add($f.BaseName) }
    }

    $id = 0x7f010001
    $sb = [Text.StringBuilder]::new()
    $null = $sb.AppendLine('package com.prts.stronghold.mobile;')
    $null = $sb.AppendLine('public final class R {')
    foreach ($pair in @(
        @('string', $strings),
        @('bool', $bools),
        @('integer', $integers),
        @('color', $colors),
        @('drawable', $drawables),
        @('mipmap', $mipmaps)
    )) {
        $null = $sb.AppendLine("    public static final class $($pair[0]) {")
        foreach ($name in $pair[1]) {
            $null = $sb.AppendLine("        public static final int $name = $id;")
            $id++
        }
        $null = $sb.AppendLine('    }')
    }
    $null = $sb.AppendLine('}')
    $parent = Split-Path -Parent $OutFile
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
    [IO.File]::WriteAllText($OutFile, $sb.ToString(), [Text.UTF8Encoding]::new($false))
}

function Invoke-BuildTool([string]$Executable, [string[]]$Arguments) {
    # 单元测试阶段不打包 APK 资源，跳过 Prepare-OcrDependencies 中的 aapt2 资源编译以加速测试。
}

$exeSuffix = if ($env:OS -eq 'Windows_NT' -or $PSVersionTable.PSVersion.Major -lt 6 -or $IsWindows) { '.exe' } else { '' }
try {
    $jdkHome = Find-JdkHome
    $javacExe = Join-Path $jdkHome "bin\javac$exeSuffix"
    $javaExe = Join-Path $jdkHome "bin\java$exeSuffix"
    $sdk = Find-AndroidSdkAndJar
    $jsonJar = Find-OrgJsonJar
} catch {
    if ($requireJavaTests) {
        throw
    }
    Write-Output "[SKIP] $($_.Exception.Message)（纯前端 CI 环境已自动放行；如需强制校验请设置 PRTS_REQUIRE_JAVA_TESTS=1）"
    exit 0
}

$tempRel = "work\android\test-classes-$PID"
$tempFull = Join-Path $projectRoot $tempRel
$ocrRel = "$tempRel\ocr"
$classesDir = Join-Path $tempFull 'classes'
$genDir = Join-Path $tempFull 'gen'

Push-Location $projectRoot
try {
    New-Item -ItemType Directory -Force -Path $classesDir, $genDir, (Join-Path $projectRoot $ocrRel) | Out-Null

    $productConfig = Get-Content -LiteralPath 'products\stronghold\product.json' -Raw -Encoding UTF8 | ConvertFrom-Json
    $androidCfg = $productConfig.android
    $manifestTpl = [IO.File]::ReadAllText((Join-Path $projectRoot 'android\AndroidManifest.template.xml'))
    $manifestText = $manifestTpl.
        Replace('${package}', [string]$androidCfg.package).
        Replace('${versionCode}', [string]$androidCfg.versionCode).
        Replace('${versionName}', [string]$androidCfg.versionName).
        Replace('${icon}', [string]$androidCfg.icon).
        Replace('${roundIcon}', [string]$androidCfg.roundIcon)
    $manifestInputRel = "$tempRel\AndroidManifest.input.xml"
    [IO.File]::WriteAllText((Join-Path $projectRoot $manifestInputRel), $manifestText, [Text.UTF8Encoding]::new($false))

    $ocr = Prepare-OcrDependencies $projectRoot $ocrRel $sdk.BuildTools $manifestInputRel
    $rJavaPath = Join-Path $genDir 'com\prts\stronghold\mobile\R.java'
    Write-StubRJava (Join-Path $projectRoot 'products\stronghold\android\res') $rJavaPath

    $srcFiles = @(Get-ChildItem -LiteralPath (Join-Path $projectRoot 'android\src\com\prts\stronghold\mobile') -Filter '*.java' -File | Select-Object -ExpandProperty FullName)
    $testFiles = @(Get-ChildItem -LiteralPath (Join-Path $projectRoot 'android\tests\com\prts\stronghold\mobile') -Filter '*Test.java' -File | Sort-Object Name)
    if ($testFiles.BaseName -notcontains 'DeviceScreenMatrixTest') {
        throw 'Android Java 测试缺少 DeviceScreenMatrixTest。'
    }

    $cpSep = [IO.Path]::PathSeparator
    $compileCp = (@($jsonJar, $sdk.AndroidJar) + @($ocr.Jars)) -join $cpSep
    $allSources = @($srcFiles) + @($testFiles | ForEach-Object { $_.FullName }) + @($rJavaPath)
    $javacArgs = @('-encoding', 'UTF-8', '-source', '8', '-target', '8', '-Xlint:-options', '-classpath', $compileCp, '-d', $classesDir) + $allSources
    $argsFile = Join-Path $tempFull 'javac.args'
    [IO.File]::WriteAllLines($argsFile, @($javacArgs | ForEach-Object { '"' + $_.Replace('\', '/') + '"' }), [Text.UTF8Encoding]::new($false))

    & $javacExe '-J-Dfile.encoding=UTF-8' "@$argsFile"
    if ($LASTEXITCODE -ne 0) {
        throw "Android Java 测试编译失败，退出码 $LASTEXITCODE"
    }

    # 运行时将 org.json jar 排在 android.jar 之前，避免命中 Android Stub!
    $runtimeCp = (@($classesDir, $jsonJar, $sdk.AndroidJar) + @($ocr.Jars)) -join $cpSep
    foreach ($testFile in $testFiles) {
        $className = "com.prts.stronghold.mobile.$($testFile.BaseName)"
        & $javaExe '-Dfile.encoding=UTF-8' '-cp' $runtimeCp $className
        if ($LASTEXITCODE -ne 0) {
            throw "Android Java 单元测试失败：$className（退出码 $LASTEXITCODE）"
        }
    }
    Write-Output "PASS $($testFiles.Count) Android Java test suites."
} finally {
    Pop-Location
    if (Test-Path -LiteralPath $tempFull) {
        Remove-Item -LiteralPath $tempFull -Recurse -Force -ErrorAction SilentlyContinue
    }
}
