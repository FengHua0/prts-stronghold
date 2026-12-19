# Build for the external 64-bit viewport watcher, independent of Electron's Node ABI.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'work/windows-capture'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$vswhere = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Windows capture requires MSVC x64 and the Windows SDK with C++/WinRT.' }
& (Join-Path $vs 'Common7/Tools/Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation
Push-Location $out
try {
    $source = Join-Path $root 'electron/native/window-capture.cpp'
    & cl.exe /nologo /std:c++17 /EHsc /permissive- /utf-8 /O2 /MT /LD /W4 /guard:cf /DUNICODE /D_UNICODE $source /Fe:window-capture.dll /link /DYNAMICBASE /NXCOMPAT /guard:cf windowsapp.lib d3d11.lib dwmapi.lib user32.lib
    if ($LASTEXITCODE -ne 0) { throw 'Windows capture compilation failed.' }
} finally {
    Pop-Location
}
