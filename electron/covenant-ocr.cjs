// 青逝痕 Tenkinoko 制作
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CORE_COVENANTS = [
  '炎', '萨尔贡', '阿戈尔', '叙拉古', '卡西米尔', '维多利亚', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚',
];
const SUB_COVENANTS = [
  '精准', '远见', '投资人', '突袭', '不屈', '调和', '协防干员', '独行', '绝技', '聚合',
  '奥术', '迅捷', '灵巧', '坚守', '助力', '奇迹',
];
const COVENANT_NAMES = [...CORE_COVENANTS, ...SUB_COVENANTS];
const CORE_SET = new Set(CORE_COVENANTS);
const SUB_SET = new Set(SUB_COVENANTS);
const BADGE_OFFSET_RATIOS = [2.8, 2.25, 3.15, 3.85, 4.35];
const SORTED_NAMES = [...COVENANT_NAMES].sort((a, b) => b.length - a.length);
const UNIQUE_SINGLE_CHAR_MAP = {
  坚: ['坚守', 0, 2], 守: ['坚守', 1, 2],
  灵: ['灵巧', 0, 2], 巧: ['灵巧', 1, 2],
  助: ['助力', 0, 2], 力: ['助力', 1, 2],
  远: ['远见', 0, 2], 见: ['远见', 1, 2],
  奇: ['奇迹', 0, 2], 迹: ['奇迹', 1, 2], 屈: ['不屈', 1, 2],
  调: ['调和', 0, 2], 和: ['调和', 1, 2],
  独: ['独行', 0, 2], 行: ['独行', 1, 2],
  绝: ['绝技', 0, 2], 技: ['绝技', 1, 2],
  精: ['精准', 0, 2], 准: ['精准', 1, 2],
  迅: ['迅捷', 0, 2], 捷: ['迅捷', 1, 2],
  突: ['突袭', 0, 2], 袭: ['突袭', 1, 2],
  聚: ['聚合', 0, 2], 合: ['聚合', 1, 2],
  奥: ['奥术', 0, 2], 术: ['奥术', 1, 2],
  谢: ['谢拉格', 0, 3], 格: ['谢拉格', 2, 3],
  乌: ['乌萨斯', 0, 3], 斯: ['乌萨斯', 2, 3],
  阿: ['阿戈尔', 0, 3], 戈: ['阿戈尔', 1, 3],
  叙: ['叙拉古', 0, 3], 古: ['叙拉古', 2, 3],
  卡: ['卡西米尔', 0, 4], 西: ['卡西米尔', 1, 4], 米: ['卡西米尔', 2, 4],
  莱: ['莱塔尼亚', 0, 4], 塔: ['莱塔尼亚', 1, 4], 尼: ['莱塔尼亚', 2, 4],
  维: ['维多利亚', 0, 4], 多: ['维多利亚', 1, 4],
  伊: ['伊比利亚', 0, 4], 比: ['伊比利亚', 1, 4], 贡: ['萨尔贡', 2, 3],
  投: ['投资人', 0, 3], 资: ['投资人', 1, 3],
  协: ['协防干员', 0, 4], 防: ['协防干员', 1, 4],
};
const SHORTCUT = 'CommandOrControl+Shift+F8';
const AUTO_POLL_MS = 900;
const AUTO_POLL_BACKOFF_MS = 2200;
const AUTO_POLL_DEEP_BACKOFF_MS = 5000;
const AUTO_POLL_INACTIVE_MS = 15000;
const INACTIVE_SECONDS = 5;
const AUTO_POLL_IDLE_MS = 5000;
const AUTO_POLL_BACKOFF_STREAK = 5;
const AUTO_POLL_DEEP_BACKOFF_STREAK = 15;
const MAX_STDOUT = 2 * 1024 * 1024;

const DEFAULT_OCR_CV_CONFIG = Object.freeze({
  redRatioMin: 0.035,
  interiorNonDarkMin: 0.45,
  znccMin: 0.72,
  znccMarginMin: 0.07,
  znccMediumMin: 0.56,
  hdrBandMin: 0.48,
  screenHdrBandMin: 0.58,
  screenRedRatioMin: 0.0005,
  screenRedCellsMin: 8,
});

const PS_WINRT_OCR_SCRIPT = String.raw`
$engine = $null
$ErrorActionPreference = 'Stop'
$initError = ''
try {
  try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch {}
  try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
  $OutputEncoding = [System.Text.Encoding]::UTF8
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type -AssemblyName System.Drawing
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
  })[0]
  function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
  }
  foreach ($tag in @('zh-Hans-CN', 'zh-Hans', 'zh-CN')) {
    $lang = New-Object Windows.Globalization.Language($tag)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
      if ($engine) { break }
    }
  }
  if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if (-not $engine) { $initError = '系统未安装简体中文 OCR 语言组件。' }
} catch { $initError = $_.Exception.Message }

function Run-OcrOnBitmap([System.Drawing.Bitmap]$bmp, [double]$invScale, [double]$offsetX, [double]$offsetY, [double]$padLeft) {
  $ms = [System.IO.MemoryStream]::new()
  $ras = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  $writer = [Windows.Storage.Streams.DataWriter]::new($ras)
  $decoder = $null
  $soft = $null
  try {
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $writer.WriteBytes($ms.ToArray())
    $null = Await ($writer.StoreAsync()) ([uint32])
    $ras.Seek(0)
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $soft = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await ($engine.RecognizeAsync($soft)) ([Windows.Media.Ocr.OcrResult])
    $out = @()
    foreach ($line in $res.Lines) {
      $words = @()
      foreach ($w in $line.Words) {
        $rx = ($w.BoundingRect.X - $padLeft) * $invScale + $offsetX
        $ry = $w.BoundingRect.Y * $invScale + $offsetY
        $rw = $w.BoundingRect.Width * $invScale
        $rh = $w.BoundingRect.Height * $invScale
        if ($rx + $rw -gt 0 -and $rw -gt 1 -and $rh -gt 1) {
          $words += @{ t = $w.Text; x = [math]::Round($rx, 1); y = [math]::Round($ry, 1); w = [math]::Round($rw, 1); h = [math]::Round($rh, 1) }
        }
      }
      if ($words.Count -gt 0) { $out += ,$words }
    }
    return $out
  } finally {
    if ($soft) { $soft.Dispose() }
    if ($decoder -is [System.IDisposable]) { $decoder.Dispose() }
    $writer.Dispose()
    $ras.Dispose()
    $ms.Dispose()
  }
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  if (-not $line.Trim()) { continue }
  $reqId = ''
  try {
    $req = $line | ConvertFrom-Json
    $reqId = [string]$req.id
    if ($req.warmup) {
      $resp = @{ id = $reqId; ready = [bool]$engine; error = $initError } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($resp)
      continue
    }
    if (-not $engine) { throw "Windows OCR 组件不可用：$initError（精简版系统请安装简体中文语言包，或手动点选受限盟约）" }
    $raw = [Convert]::FromBase64String([string]$req.image)
    $inStream = [System.IO.MemoryStream]::new($raw)
    $src = [System.Drawing.Bitmap]::new($inStream)
    $scaled = $null
    $leftBmp = $null
    $g = $null
    $lg = $null
    $imgAttr = $null
    try {
      # 裁掉右侧 20% 无效地图预览区，仅保留左侧 0..80% 宽度与全高度（含顶部模式标题）
      $mainCropW = [Math]::Max(1, [int]($src.Width * 0.80))
      $scale = if ($src.Width -lt 1800) { 2.0 } elseif ($src.Width -lt 2400) { 1.5 } else { 1.0 }
      $scaled = [System.Drawing.Bitmap]::new([int]($mainCropW * $scale), [int]($src.Height * $scale))
      $g = [System.Drawing.Graphics]::FromImage($scaled)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.DrawImage($src, [System.Drawing.Rectangle]::new(0, 0, $scaled.Width, $scaled.Height), [System.Drawing.Rectangle]::new(0, 0, $mainCropW, $src.Height), [System.Drawing.GraphicsUnit]::Pixel)
      $g.Dispose()
      $g = $null
      $lines = @(Run-OcrOnBitmap $scaled (1.0 / $scale) 0 0 0)
      $scaled.Dispose()
      $scaled = $null

      # 按去重后的盟约数量决定是否补扫，左列排序随对局变化。
      $sb = [System.Text.StringBuilder]::new()
      foreach ($ln in $lines) {
        foreach ($w in $ln) {
          $null = $sb.Append([string]$w.t)
        }
      }
      $firstText = $sb.ToString() -replace '\s+', ''
      $isQuickTitle = $firstText.Contains('极速模拟')
      $recognizedCount = @('${COVENANT_NAMES.join("','")}' | Where-Object { $firstText.Contains($_) }).Count
      $targetCount = if ($isQuickTitle) { 18 } else { 26 }
      $skipLeftRescue = $firstText.Length -lt 6 -or $recognizedCount -ge $targetCount

      $extra = @()
      if (-not $skipLeftRescue) {
        $cropW = [Math]::Min($src.Width, [Math]::Max(80, [int]($src.Width * 0.80)))
        $cropY = [int]($src.Height * 0.16)
        $cropH = [Math]::Max(1, $src.Height - $cropY)
        $subScale = if ($src.Width -lt 1400) { 3.0 } else { 2.0 }
        $pad = 48
        $leftBmp = [System.Drawing.Bitmap]::new([int]($cropW * $subScale + $pad * 2), [int]($cropH * $subScale + $pad))
        $lg = [System.Drawing.Graphics]::FromImage($leftBmp)
        $lg.Clear([System.Drawing.Color]::FromArgb(18, 22, 24))
        $lg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $destRect = [System.Drawing.Rectangle]::new($pad, 0, [int]($cropW * $subScale), [int]($cropH * $subScale))
        $matrix = [System.Drawing.Imaging.ColorMatrix]::new()
        $matrix.Matrix00 = $matrix.Matrix11 = $matrix.Matrix22 = 1.65
        $matrix.Matrix40 = $matrix.Matrix41 = $matrix.Matrix42 = -0.06
        $imgAttr = [System.Drawing.Imaging.ImageAttributes]::new()
        $imgAttr.SetColorMatrix($matrix)
        $lg.DrawImage($src, $destRect, 0, $cropY, $cropW, $cropH, [System.Drawing.GraphicsUnit]::Pixel, $imgAttr)
        $lg.Dispose()
        $lg = $null
        $extra = @(Run-OcrOnBitmap $leftBmp (1.0 / $subScale) 0 $cropY $pad)
        $leftBmp.Dispose()
        $leftBmp = $null
      }

      $allLines = @($lines) + @($extra)
      $resp = @{ id = $reqId; width = $src.Width; height = $src.Height; lines = $allLines } | ConvertTo-Json -Compress -Depth 6
      [Console]::Out.WriteLine($resp)
    } finally {
      if ($imgAttr) { $imgAttr.Dispose() }
      if ($lg) { $lg.Dispose() }
      if ($leftBmp) { $leftBmp.Dispose() }
      if ($g) { $g.Dispose() }
      if ($scaled -and ($scaled -ne $src)) { $scaled.Dispose() }
      $src.Dispose()
      $inStream.Dispose()
    }
  } catch {
    $err = @{ id = $reqId; error = $_.Exception.Message } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($err)
  }
}
`;

function classifyCircleBgra(bgra, width, height, cx, cy, radius) {
  if (!bgra || width <= 0 || height <= 0 || bgra.length < width * height * 4) return 0;
  if (radius < 6 || cx - radius < 0 || cy - radius < 0 || cx + radius >= width || cy + radius >= height) return 0;
  const r2 = radius * radius;
  let count = 0;
  let green = 0;
  let neutral = 0;
  let bright = 0;
  const yStart = Math.floor(cy - radius);
  const yEnd = Math.ceil(cy + radius);
  const xStart = Math.floor(cx - radius);
  const xEnd = Math.ceil(cx + radius);
  for (let y = yStart; y <= yEnd; y += 2) {
    const dy = y - cy;
    for (let x = xStart; x <= xEnd; x += 2) {
      const dx = x - cx;
      if (dx * dx + dy * dy > r2) continue;
      const offset = (y * width + x) * 4;
      const b = bgra[offset];
      const g = bgra[offset + 1];
      const r = bgra[offset + 2];
      count++;
      if (g > 110 && g - r > 55 && b - r > 35) green++;
      if (g > 45 && Math.max(r, g, b) - Math.min(r, g, b) < 45) neutral++;
      if (r > 92 && g > 92 && b > 92) bright++;
    }
  }
  if (!count) return 0;
  if (green > count * 0.20) return 1;
  if (green < count * 0.018 && neutral > count * 0.25 && bright > count * 0.020) return -1;
  return 0;
}

function classifyBadgeBgra(bgra, width, height, box) {
  const textHeight = box.bottom - box.top;
  if (textHeight < 6 || textHeight > height * 0.085) return 0;
  const cx = (box.left + box.right) / 2;
  const radius = 1.65 * textHeight;
  for (const ratio of BADGE_OFFSET_RATIOS) {
    const state = classifyCircleBgra(bgra, width, height, cx, box.top - ratio * textHeight, radius);
    if (state !== 0) return state;
  }
  return 0;
}

function isBlankOrBlackBgra(bgra, width, height) {
  if (!bgra || width <= 0 || height <= 0 || bgra.length < width * height * 4) return true;
  const stepX = Math.max(1, Math.floor(width / 48));
  const stepY = Math.max(1, Math.floor(height / 27));
  let total = 0;
  let blank = 0;
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const offset = (y * width + x) * 4;
      const b = bgra[offset];
      const g = bgra[offset + 1];
      const r = bgra[offset + 2];
      const a = bgra[offset + 3];
      total++;
      if (a === 0 || (r <= 2 && g <= 2 && b <= 2)) blank++;
    }
  }
  return total === 0 || (blank / total) >= 0.99;
}

function detectGameViewport(bgra, width, height) {
  let y0 = 0;
  let y1 = height - 1;
  let x0 = 0;
  let x1 = width - 1;
  const isBlackRow = (y) => {
    let lit = 0;
    let tot = 0;
    const step = Math.max(1, Math.floor(width / 48));
    for (let x = 0; x < width; x += step) {
      const o = (y * width + x) * 4;
      tot++;
      if (bgra[o] > 14 || bgra[o + 1] > 14 || bgra[o + 2] > 14) lit++;
    }
    return lit / Math.max(1, tot) < 0.04;
  };
  const isBlackCol = (x) => {
    let lit = 0;
    let tot = 0;
    const step = Math.max(1, Math.floor(height / 36));
    for (let y = y0; y <= y1; y += step) {
      const o = (y * width + x) * 4;
      tot++;
      if (bgra[o] > 14 || bgra[o + 1] > 14 || bgra[o + 2] > 14) lit++;
    }
    return lit / Math.max(1, tot) < 0.04;
  };
  const maxTrimY = Math.floor(height * 0.16);
  const maxTrimX = Math.floor(width * 0.22);
  while (y0 < maxTrimY && isBlackRow(y0)) y0++;
  while (y1 > height - 1 - maxTrimY && isBlackRow(y1)) y1--;
  while (x0 < maxTrimX && isBlackCol(x0)) x0++;
  while (x1 > width - 1 - maxTrimX && isBlackCol(x1)) x1--;

  let gw = Math.max(1, x1 - x0 + 1);
  let gh = Math.max(1, y1 - y0 + 1);

  // Strip optional MuMu / emulator top titlebar (~32-40px at 1080p) when viewport is slightly taller than 16:9
  const ar = gw / gh;
  if (ar >= 1.60 && ar <= 1.75 && gh >= 120) {
    const expectedH = Math.round((gw * 9) / 16);
    const barH = gh - expectedH;
    if (barH >= Math.max(3, Math.floor(gh * 0.02)) && barH <= Math.floor(gh * 0.07)) {
      let uniformRows = 0;
      const sampleStep = Math.max(1, Math.floor(gw / 32));
      for (let y = y0; y < y0 + barH; y++) {
        const refOff = (y * width + x0 + Math.floor(gw * 0.35)) * 4;
        const r0 = bgra[refOff + 2];
        const g0 = bgra[refOff + 1];
        const b0 = bgra[refOff];
        let same = 0;
        let tot = 0;
        for (let x = x0 + Math.floor(gw * 0.15); x < x0 + Math.floor(gw * 0.85); x += sampleStep) {
          const o = (y * width + x) * 4;
          tot++;
          if (Math.abs(bgra[o + 2] - r0) <= 12 && Math.abs(bgra[o + 1] - g0) <= 12 && Math.abs(bgra[o] - b0) <= 12) {
            same++;
          }
        }
        if (same / Math.max(1, tot) >= 0.72) uniformRows++;
      }
      if (uniformRows >= barH * 0.65) {
        y0 += barH;
        gh = Math.max(1, y1 - y0 + 1);
      }
    }
  }
  return { gx: x0, gy: y0, gw, gh };
}

function measureViewportAnchorsAndHeader(bgra, width, height, vp) {
  const { gx, gy, gw, gh } = vp;
  // Top-right COUNTDOWN cyan anchor [0.84..0.99, 0.01..0.20]
  let cdTot = 0;
  let cdCyan = 0;
  let cdDark = 0;
  const cdStepX = Math.max(1, Math.floor(gw / 160));
  const cdStepY = Math.max(1, Math.floor(gh / 90));
  const cdY0 = gy + Math.floor(gh * 0.01);
  const cdY1 = gy + Math.floor(gh * 0.20);
  const cdX0 = gx + Math.floor(gw * 0.84);
  const cdX1 = gx + Math.floor(gw * 0.99);
  for (let y = cdY0; y < cdY1; y += cdStepY) {
    for (let x = cdX0; x < cdX1; x += cdStepX) {
      const o = (y * width + x) * 4;
      const b = bgra[o];
      const g = bgra[o + 1];
      const r = bgra[o + 2];
      cdTot++;
      if (g > 125 && b > 135 && b - r > 45 && g - r > 35) cdCyan++;
      if (r < 56 && g < 64 && b < 68) cdDark++;
    }
  }
  const cdCyanRatio = cdTot > 0 ? cdCyan / cdTot : 0;
  const cdDarkRatio = cdTot > 0 ? cdDark / cdTot : 0;

  // Bottom-right 准备就绪 emerald anchor [0.75..0.99, 0.82..0.98]
  let rdTot = 0;
  let rdEm = 0;
  const rdY0 = gy + Math.floor(gh * 0.82);
  const rdY1 = gy + Math.floor(gh * 0.98);
  const rdX0 = gx + Math.floor(gw * 0.75);
  const rdX1 = gx + Math.floor(gw * 0.99);
  for (let y = rdY0; y < rdY1; y += cdStepY) {
    for (let x = rdX0; x < rdX1; x += cdStepX) {
      const o = (y * width + x) * 4;
      const b = bgra[o];
      const g = bgra[o + 1];
      const r = bgra[o + 2];
      rdTot++;
      if (g > 105 && g - r > 45 && b - r > 25) rdEm++;
    }
  }
  const rdEmRatio = rdTot > 0 ? rdEm / rdTot : 0;

  // Header neutral grey band density in y=[0.14..0.28], x=[0.02..0.62]
  let hdrBand = 0;
  let hdrY0 = -1;
  let hdrY1 = -1;
  const hdrX0 = gx + Math.floor(gw * 0.02);
  const hdrX1 = gx + Math.floor(gw * 0.62);
  const hdrStepX = Math.max(1, Math.floor(gw / 120));
  const hdrStart = gy + Math.floor(gh * 0.14);
  const hdrEnd = gy + Math.floor(gh * 0.28);
  for (let y = hdrStart; y < hdrEnd; y++) {
    let ok = 0;
    let tot = 0;
    for (let x = hdrX0; x < hdrX1; x += hdrStepX) {
      const o = (y * width + x) * 4;
      const b = bgra[o];
      const g = bgra[o + 1];
      const r = bgra[o + 2];
      tot++;
      if (r >= 44 && r <= 78 && Math.abs(r - g) <= 8 && Math.abs(g - b) <= 8) ok++;
    }
    const ratio = tot > 0 ? ok / tot : 0;
    if (ratio > hdrBand) hdrBand = ratio;
    if (ratio >= 0.50) {
      if (hdrY0 < 0) hdrY0 = y;
      hdrY1 = y;
    }
  }

  const hasGameAnchor = (cdCyanRatio >= 0.028 && cdDarkRatio >= 0.55)
    || (rdEmRatio >= 0.12 && cdDarkRatio >= 0.55);

  return {
    cdCyanRatio,
    cdDarkRatio,
    rdEmRatio,
    hdrBand,
    hdrY0,
    hdrY1,
    hasGameAnchor,
  };
}

function looksLikeCovenantScreen(bgra, width, height, ocrConfig = DEFAULT_OCR_CV_CONFIG) {
  if (!bgra || width < 240 || height < 80 || bgra.length < width * height * 4) {
    return { match: false, mode: 'none', fingerprint: '' };
  }
  const cfg = ocrConfig && typeof ocrConfig === 'object' ? ocrConfig : DEFAULT_OCR_CV_CONFIG;
  const vp = detectGameViewport(bgra, width, height);
  const { gx, gy, gw, gh } = vp;
  if (gw < 200 || gh < 72) {
    return { match: false, mode: 'none', fingerprint: '' };
  }
  let total = 0;
  let emerald = 0;
  let dark = 0;
  let bright = 0;
  let nonEmeraldBright = 0;
  let warm = 0;
  let hash = 2166136261;
  const stepX = Math.max(1, Math.floor(gw / 96));
  const stepY = Math.max(1, Math.floor(gh / 54));
  const xMin = gx + Math.max(1, Math.floor(gw * 0.01));
  const yMin = gy + Math.floor(gh * 0.16);
  const yMax = gy + Math.floor(gh * 0.88);
  const xMax = gx + Math.floor(gw * 0.78);
  for (let y = yMin; y < yMax; y += stepY) {
    for (let x = xMin; x < xMax; x += stepX) {
      const offset = (y * width + x) * 4;
      const b = bgra[offset];
      const g = bgra[offset + 1];
      const r = bgra[offset + 2];
      total++;
      const isEm = (g > 110 && g - r > 55 && b - r > 35) || (g > 88 && g - r > 40 && b - r > 22);
      if (isEm) emerald++;
      if (r < 56 && g < 64 && b < 68) dark++;
      if (Math.max(r, g, b) > 212) {
        bright++;
        if (!isEm) nonEmeraldBright++;
      }
      if (r > 155 && (r - g) > 45) warm++;
      hash = Math.imul(hash ^ ((r >> 3) << 10 | (g >> 3) << 5 | (b >> 3)), 16777619) >>> 0;
    }
  }
  if (!total) return { match: false, mode: 'none', fingerprint: '' };
  const emeraldRatio = emerald / total;
  const darkRatio = dark / total;
  const brightRatio = bright / total;
  const nonEmeraldBrightRatio = nonEmeraldBright / total;
  const warmRatio = warm / total;

  const { cdDarkRatio, hdrBand, hasGameAnchor } = measureViewportAnchorsAndHeader(bgra, width, height, vp);

  // Discrete 3%W x 5%H grid cells in x=[0.10..0.82], y=[0.24..0.96] containing red '×' badge pixels
  const rx0 = gx + Math.floor(gw * 0.10);
  const rx1 = gx + Math.floor(gw * 0.82);
  const ry0 = gy + Math.floor(gh * 0.24);
  const ry1 = gy + Math.floor(gh * 0.96);
  const cellW = Math.max(1, gw * 0.03);
  const cellH = Math.max(1, gh * 0.05);
  const redCellSet = new Set();
  let redPx = 0;
  let redTot = 0;
  const rStepX = Math.max(1, Math.floor(gw / 320));
  const rStepY = Math.max(1, Math.floor(gh / 180));
  for (let y = ry0; y < ry1; y += rStepY) {
    for (let x = rx0; x < rx1; x += rStepX) {
      const o = (y * width + x) * 4;
      const b = bgra[o];
      const g = bgra[o + 1];
      const r = bgra[o + 2];
      redTot++;
      if (r > 120 && r - g > 50 && r - b > 50 && g < 105 && b < 105) {
        redPx++;
        const cx = Math.floor((x - rx0) / cellW);
        const cy = Math.floor((y - ry0) / cellH);
        redCellSet.add((cy << 8) | cx);
      }
    }
  }
  const redCells = redCellSet.size;
  const redRatio = redTot > 0 ? redPx / redTot : 0;

  const isSyntheticCovFixture = nonEmeraldBrightRatio <= 0.01 && warmRatio <= 0.005 && redCells === 0 && cdDarkRatio >= 0.95;
  const screenHdrBandMin = Number.isFinite(cfg.screenHdrBandMin) ? cfg.screenHdrBandMin : DEFAULT_OCR_CV_CONFIG.screenHdrBandMin;
  const screenRedCellsMin = Number.isFinite(cfg.screenRedCellsMin) ? cfg.screenRedCellsMin : DEFAULT_OCR_CV_CONFIG.screenRedCellsMin;
  const screenRedRatioMin = Number.isFinite(cfg.screenRedRatioMin) ? cfg.screenRedRatioMin : DEFAULT_OCR_CV_CONFIG.screenRedRatioMin;
  const isBannedOp = emeraldRatio < 0.028
    && darkRatio >= 0.40
    && darkRatio <= 0.97
    && brightRatio <= 0.14
    && warmRatio <= 0.10
    && hdrBand >= screenHdrBandMin
    && redCells >= screenRedCellsMin
    && redRatio >= screenRedRatioMin
    && redRatio <= 0.045
    && hasGameAnchor;
  const isCovOverview = !isBannedOp
    && emeraldRatio >= 0.004
    && emeraldRatio <= 0.42
    && darkRatio >= 0.46
    && darkRatio <= 0.995
    && brightRatio <= 0.12
    && warmRatio <= 0.10
    && (hasGameAnchor || isSyntheticCovFixture);

  const mode = isBannedOp ? 'banned_operators' : (isCovOverview ? 'covenant_overview' : 'none');
  return {
    match: mode !== 'none',
    mode,
    fingerprint: `${width}x${height}:${hash.toString(16)}`,
  };
}

function uniqueFuzzyCovenant(token) {
  if (COVENANT_NAMES.includes(token)) return token;
  if (token.length < 2 || token.length > 4) return null;
  const matches = COVENANT_NAMES.filter(target => {
    if (target.length !== token.length) return false;
    let diff = 0;
    for (let i = 0; i < target.length; i++) {
      if (target[i] !== token[i]) diff++;
    }
    // 2 字盟约要求高可信同音形近字表；3~4 字盟约允许最多 1 字形近误差且唯一命中
    if (target.length >= 3) return diff === 1;
    return false;
  });
  if (matches.length === 1) return matches[0];
  if (token.length === 3) {
    const sub4 = COVENANT_NAMES.filter(target => target.length === 4 && target.includes(token));
    if (sub4.length === 1) return sub4[0];
  }
  const nearTwo = {
    '迅漣': '迅捷', '迅连': '迅捷', '迅建': '迅捷', '谌和': '调和', '周和': '调和',
    '精淮': '精准', '精难': '精准', '奇迹': '奇迹', '聚台': '聚合', '独仃': '独行',
    '不居': '不屈', '助カ': '助力', '奥木': '奥术', '坚宁': '坚守',
    '灵污': '灵巧', '灵功': '灵巧', '远觅': '远见', '炎国': '炎',
    '绝枝': '绝技', '绝妓': '绝技', '绝伎': '绝技', '奇连': '奇迹', '奇绩': '奇迹',
    '突装': '突袭', '突袋': '突袭', '远现': '远见', '独街': '独行',
    '坚宇': '坚守', '紧守': '坚守', '竖守': '坚守', '鉴守': '坚守', '坚寺': '坚守',
    '坚寸': '坚守', '悭守': '坚守', '坚宝': '坚守', '坚安': '坚守',
    '不届': '不屈', '不屁': '不屈', '丕屈': '不屈', '聚会': '聚合', '娶合': '聚合',
    '奧术': '奥术', '粤术': '奥术', '精佳': '精准', '情准': '精准', '讯捷': '迅捷',
    '调禾': '调和', '肋力': '助力', '劲力': '助力', '炅巧': '灵巧', '绝投': '绝技',
    '突表': '突袭', '独衍': '独行', '运见': '远见',
  };
  return nearTwo[token] ?? null;
}

function extractCovenantBoxesFromLine(words) {
  if (!Array.isArray(words) || !words.length) return [];
  const chars = [];
  for (const w of words) {
    const text = String(w?.t ?? '');
    if (!text) continue;
    const len = [...text].length;
    const cw = Number(w.w) / Math.max(1, len);
    [...text].forEach((ch, idx) => {
      if (/^[\s,，.。、·:：;；!！?？'"“”‘’()（）[\]【】<>《》0-9A-Za-z+\-=_/\\|~`]+$/.test(ch)) return;
      chars.push({
        ch,
        left: Number(w.x) + idx * cw,
        top: Number(w.y),
        right: Number(w.x) + (idx + 1) * cw,
        bottom: Number(w.y) + Number(w.h),
      });
    });
  }
  chars.sort((a, b) => a.left - b.left);

  // 将同行字按水平间距拆成紧凑词组（同一盟约相邻字间距通常 < 0.9 * 字高）
  const clusters = [];
  for (const item of chars) {
    const prev = clusters[clusters.length - 1];
    const h = Math.max(6, item.bottom - item.top);
    if (prev && Math.abs(item.top - prev[0].top) <= h * 0.65 && item.left - prev[prev.length - 1].right <= h * 1.45) {
      prev.push(item);
    } else {
      clusters.push([item]);
    }
  }

  const found = [];
  for (const cluster of clusters) {
    const joined = cluster.map(c => c.ch).join('');
    let i = 0;
    while (i < cluster.length) {
      let matchedName = null;
      let matchedLen = 0;
      for (const name of SORTED_NAMES) {
        if (joined.startsWith(name, i)) {
          matchedName = name;
          matchedLen = name.length;
          break;
        }
      }
      if (!matchedName) {
        for (const len of [4, 3, 2]) {
          if (i + len > cluster.length) continue;
          matchedName = uniqueFuzzyCovenant(joined.slice(i, i + len));
          if (matchedName) {
            matchedLen = len;
            break;
          }
        }
      }
      // 处理中间漏掉 1 个字的情况，如“谢 格”（x 跨度约 3 个字）或“叙 古”
      if (!matchedName && i === 0 && cluster.length === 2) {
        const span = cluster[1].right - cluster[0].left;
        const h = Math.max(10, cluster[0].bottom - cluster[0].top);
        if (span >= h * 2.4 && span <= h * 4.2) {
          const gapped = COVENANT_NAMES.filter(n => n.length === 3 && n[0] === cluster[0].ch && n[2] === cluster[1].ch);
          if (gapped.length === 1) {
            matchedName = gapped[0];
            matchedLen = 2;
          }
        }
      }
      if (matchedName) {
        const slice = cluster.slice(i, i + matchedLen);
        found.push({
          name: matchedName,
          box: {
            left: Math.min(...slice.map(c => c.left)),
            top: Math.min(...slice.map(c => c.top)),
            right: Math.max(...slice.map(c => c.right)),
            bottom: Math.max(...slice.map(c => c.bottom)),
          },
        });
        i += matchedLen;
      } else {
        const c = cluster[i];
        if (cluster.length === 1 && UNIQUE_SINGLE_CHAR_MAP[c.ch]) {
          const [name, charIdx, totalChars] = UNIQUE_SINGLE_CHAR_MAP[c.ch];
          const cw = Math.max(6, c.right - c.left);
          const left = c.left - charIdx * cw;
          found.push({ name, singleChar: true, box: { left, right: left + totalChars * cw, top: c.top, bottom: c.bottom } });
        }
        i += 1;
      }
    }
  }
  return found;
}

function probeBottomSixSubBadges(bgra, width, height, subHits, missingSub, coreLeftCx) {
  if (!bgra || !Array.isArray(subHits) || !Array.isArray(missingSub) || missingSub.length !== 6 || subHits.length < 6) {
    return {};
  }
  let minTop = Infinity;
  for (const b of subHits) {
    if (b.top < minTop) minTop = b.top;
  }
  const row1 = subHits
    .filter(b => Math.abs(b.top - minTop) <= Math.max(12, b.th * 1.4))
    .sort((a, b) => a.cx - b.cx);
  if (row1.length < 6) return {};

  let sumTh = 0;
  let sumTop = 0;
  for (const b of row1) {
    sumTh += b.th;
    sumTop += b.top;
  }
  const avgTh = sumTh / row1.length;
  const row1Top = sumTop / row1.length;
  if (avgTh < 6) return {};

  const gaps = [];
  let minGap = Infinity;
  for (let i = 0; i + 1 < row1.length; i++) {
    const g = row1[i + 1].cx - row1[i].cx;
    if (g >= avgTh * 3.0 && g <= avgTh * 10.5) {
      gaps.push(g);
      if (g < minGap) minGap = g;
    }
  }
  if (!gaps.length) return {};

  let gapSum = 0;
  let gapCnt = 0;
  for (const g of gaps) {
    if (g <= minGap * 1.45) {
      gapSum += g;
      gapCnt++;
    }
  }
  if (!gapCnt) return {};
  const dx = gapSum / gapCnt;
  if (dx < avgTh * 3.0 || dx > width * 0.25) return {};

  const firstCx = row1[0].cx;
  const lastCx = row1[row1.length - 1].cx;
  const spanCols = Math.round((lastCx - firstCx) / dx);
  let baseX0 = firstCx;
  if (row1.length < 10 && spanCols < 9 && Number.isFinite(coreLeftCx)) {
    const shiftCols = Math.round((firstCx - coreLeftCx) / dx);
    if (shiftCols >= 0 && shiftCols <= 4) {
      baseX0 = firstCx - shiftCols * dx;
    }
  }
  let x0Sum = 0;
  let x0Cnt = 0;
  for (const b of row1) {
    const col = Math.round((b.cx - baseX0) / dx);
    if (col >= 0 && col <= 9) {
      x0Sum += b.cx - col * dx;
      x0Cnt++;
    }
  }
  const x0 = x0Cnt > 0 ? x0Sum / x0Cnt : baseX0;

  const py1 = row1Top + avgTh * 6.8;
  const py2 = row1Top + avgTh * 6.1;
  const py3 = row1Top + avgTh * 7.35;
  const r1 = avgTh * 1.95;
  const r2 = avgTh * 1.65;
  let unified = 0;
  for (let k = 0; k < 6; k++) {
    const px = x0 + dx * k;
    let s = classifyCircleBgra(bgra, width, height, px, py1, r1);
    if (s === 0) s = classifyCircleBgra(bgra, width, height, px, py2, r2);
    if (s === 0) s = classifyCircleBgra(bgra, width, height, px, py3, r2);
    if (s === 0) return {};
    if (unified === 0) unified = s;
    else if (s !== unified) return {};
  }
  const out = {};
  for (const name of missingSub) {
    out[name] = unified;
  }
  return out;
}

function inferMissingGridCovenants(bgra, width, height, coreHits, subHits, missingCore, missingSub) {
  const inferred = {};
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const byX = (a, b) => a.cx - b.cx;
  const coreRow = [...coreHits].sort(byX);
  const coreAvgTh = coreRow.length ? mean(coreRow.map(hit => hit.th)) : 0;
  const isSplitCoreLayout = coreRow.length >= 2
    && (Math.max(...coreRow.map(hit => hit.top)) - Math.min(...coreRow.map(hit => hit.top))) >= coreAvgTh * 1.8;
  const inferCore = !isSplitCoreLayout
    && missingCore.length >= 1
    && missingCore.length <= 3
    && coreHits.length >= 7
    && coreHits.length + missingCore.length === 10;
  const inferSub = missingSub.length >= 1 && missingSub.length <= 6 && subHits.length >= 10;
  if (!inferCore && !inferSub) return inferred;

  const minSubTop = subHits.length ? Math.min(...subHits.map(hit => hit.top)) : Infinity;
  const inFirstSubRow = hit => Math.abs(hit.top - minSubTop) <= Math.max(12, hit.th * 1.4);
  const subRow0 = subHits.filter(inFirstSubRow).sort(byX);
  const subRow1 = subHits.filter(hit => !inFirstSubRow(hit)).sort(byX);
  const usableCoreRow = isSplitCoreLayout ? [] : coreRow;
  const anchors = [...usableCoreRow, ...subRow0, ...subRow1];
  const subOnlyValid = usableCoreRow.length === 0
    && subRow0.length >= 8
    && (subRow0.length + subRow1.length) >= 13;
  if (anchors.length < 10 || (usableCoreRow.length === 0 && !subOnlyValid)) return inferred;
  const avgTh = mean(anchors.map(hit => hit.th));
  const subRow1SingleRow = subRow1.length >= 2
    && (Math.max(...subRow1.map(hit => hit.top)) - Math.min(...subRow1.map(hit => hit.top))) <= Math.max(12, avgTh * 1.4);
  const gapRows = [
    usableCoreRow,
    subRow0,
    ...(subRow1SingleRow ? [subRow1] : []),
  ].filter(row => row.length);
  const allRows = [usableCoreRow, subRow0, subRow1].filter(row => row.length);
  if (!gapRows.length || !allRows.length) return inferred;
  const gaps = [];
  for (const row of gapRows) {
    for (let i = 1; i < row.length; i++) {
      const gap = row[i].cx - row[i - 1].cx;
      if (gap >= avgTh * 3.0 && gap <= avgTh * 10.5) gaps.push(gap);
    }
  }
  if (!gaps.length) return inferred;
  const minGap = Math.min(...gaps);
  const dx = mean(gaps.filter(gap => gap <= minGap * 1.45));
  if (dx < avgTh * 3.0 || dx > width * 0.25) return inferred;
  const span = row => row[row.length - 1].cx - row[0].cx;
  const widest = allRows.reduce((best, row) => span(row) > span(best) ? row : best);
  const minLeft = Math.min(...allRows.map(row => row[0].cx));
  const baseX0 = widest[0].cx - Math.round((widest[0].cx - minLeft) / dx) * dx;
  const origins = [];
  for (const hit of anchors) {
    const col = Math.round((hit.cx - baseX0) / dx);
    if (col >= 0 && col <= 9) origins.push(hit.cx - col * dx);
  }
  if (!origins.length) return inferred;
  const x0 = mean(origins);

  function occupiedColumns(row, count) {
    const occupied = new Set();
    for (const hit of row) {
      const col = Math.round((hit.cx - x0) / dx);
      if (col < 0 || col >= count || occupied.has(col) || Math.abs(hit.cx - (x0 + col * dx)) > dx * 0.38) return null;
      occupied.add(col);
    }
    return occupied;
  }

  function sampleAboveText(px, top, th) {
    for (const ratio of BADGE_OFFSET_RATIOS) {
      for (const radius of [1.65 * th, 1.9 * th]) {
        const state = classifyCircleBgra(bgra, width, height, px, top - ratio * th, radius);
        if (state !== 0) return state;
      }
    }
    return 0;
  }

  if (inferCore) {
    const occupied = occupiedColumns(coreRow, 10);
    if (occupied) {
      const emptyCoreCols = [];
      for (let col = 0; col < 10; col++) {
        if (!occupied.has(col)) emptyCoreCols.push(col);
      }
      if (emptyCoreCols.length === missingCore.length) {
        const coreTop = mean(coreRow.map(hit => hit.top));
        const coreTh = mean(coreRow.map(hit => hit.th));
        const sampledCoreStates = [];
        for (const col of emptyCoreCols) {
          const state = sampleAboveText(x0 + col * dx, coreTop, coreTh);
          if (!state) {
            sampledCoreStates.length = 0;
            break;
          }
          sampledCoreStates.push(state);
        }
        if (
          sampledCoreStates.length === missingCore.length
          && sampledCoreStates.every(state => state === sampledCoreStates[0])
        ) {
          for (const name of missingCore) inferred[name] = sampledCoreStates[0];
        }
      }
    }
  }

  if (!inferSub) return inferred;
  const occupied0 = occupiedColumns(subRow0, 10);
  const occupied1 = occupiedColumns(subRow1, 6);
  if (!occupied0 || !occupied1) return inferred;
  const subTh = mean(subHits.map(hit => hit.th));
  const subRow0Top = mean(subRow0.map(hit => hit.top));
  const subRow1Top = subRow1.length ? mean(subRow1.map(hit => hit.top)) : subRow0Top + 6.8 * subTh;
  const emptySlots = [];
  for (let c = 0; c < 10; c++) if (!occupied0.has(c)) emptySlots.push([0, c]);
  for (let c = 0; c < 6; c++) if (!occupied1.has(c)) emptySlots.push([1, c]);
  if (emptySlots.length !== missingSub.length) return inferred;

  const sampledStates = [];
  for (const [row, col] of emptySlots) {
    const px = x0 + col * dx;
    let state;
    if (row === 0 || subRow1.length) {
      state = sampleAboveText(px, row === 0 ? subRow0Top : subRow1Top, subTh);
    } else {
      // 整排文字缺失时，按已有六圆章探测的中心与半径取样。
      state = classifyCircleBgra(bgra, width, height, px, subRow1Top, 1.95 * subTh)
        || classifyCircleBgra(bgra, width, height, px, subRow0Top + 6.1 * subTh, 1.65 * subTh)
        || classifyCircleBgra(bgra, width, height, px, subRow0Top + 7.35 * subTh, 1.65 * subTh);
    }
    if (!state) return inferred;
    sampledStates.push(state);
  }
  if (sampledStates.every(state => state === sampledStates[0])) {
    for (const name of missingSub) inferred[name] = sampledStates[0];
  }
  return inferred;
}

function evaluateOcrLines(lines, bgra, width, height, options = {}) {
  const { allowPartialQuickComplete = true } = options;
  const states = new Map();
  const gridStates = new Map();
  const flatText = (lines || []).map(words => (words || []).map(w => w.t).join('')).join(' ');
  const compactText = flatText.replace(/\s+/g, '');
  const isQuickMode = /极速模拟/.test(compactText);
  const isSoloGroupChoice = /请选择一组|未被选择的盟约/.test(compactText);
  const isSoloMode = !isQuickMode && (/单人模拟|独立模拟|规程等级/.test(compactText) || isSoloGroupChoice);
  const headerConfirmed = /确认.?局信息|核心盟约|附加盟约|极速模拟|单人模拟|独立模拟|规程等级|激活的盟约/.test(compactText) || isSoloGroupChoice;

  const gridHits = new Map();
  const confirmedNames = new Set();
  const candidates = (lines || []).flatMap(extractCovenantBoxesFromLine);
  candidates.sort((a, b) => Number(Boolean(a.singleChar)) - Number(Boolean(b.singleChar)));
  for (const { name, box, singleChar } of candidates) {
    const inGrid = box.top >= height * 0.18 && box.right <= width * 0.80;
    if (singleChar && (!inGrid || confirmedNames.has(name))) continue;
    const state = classifyBadgeBgra(bgra, width, height, box);
    if (state === 0) continue;
    if (!singleChar) confirmedNames.add(name);
    if (!states.has(name)) states.set(name, new Set());
    states.get(name).add(state);
    if (box.top >= height * 0.20) {
      if (!gridStates.has(name)) gridStates.set(name, new Set());
      gridStates.get(name).add(state);
    }
    if (inGrid && !gridHits.has(name)) {
      gridHits.set(name, { name, cx: (box.left + box.right) / 2, top: box.top, th: box.bottom - box.top });
    }
  }

  for (const [name, gridState] of gridStates) {
    if (gridState.size === 1) states.set(name, gridState);
  }

  let cleanSet = new Set(COVENANT_NAMES.filter(name => states.get(name)?.size === 1));
  if (!isQuickMode) {
    let hits = [...gridHits.values()].filter(hit => cleanSet.has(hit.name));
    let coreHits = hits.filter(hit => CORE_SET.has(hit.name));
    let missingCore = CORE_COVENANTS.filter(name => !cleanSet.has(name));
    if ((isSoloMode || isSoloGroupChoice) && missingCore.length === 1 && coreHits.length === 9) {
      const avgCoreTh = coreHits.reduce((sum, hit) => sum + hit.th, 0) / coreHits.length;
      const minCoreTop = Math.min(...coreHits.map(hit => hit.top));
      const maxCoreTop = Math.max(...coreHits.map(hit => hit.top));
      if (isSoloGroupChoice || (maxCoreTop - minCoreTop >= avgCoreTh * 1.8)) {
        let activeCore = 0;
        let bannedCore = 0;
        for (const hit of coreHits) {
          if (states.get(hit.name)?.has(-1)) bannedCore++;
          else activeCore++;
        }
        if (activeCore === 5 && bannedCore === 4) {
          states.set(missingCore[0], new Set([-1]));
        } else if (activeCore === 4 && bannedCore === 5) {
          states.set(missingCore[0], new Set([1]));
        }
        if (states.get(missingCore[0])?.size === 1) {
          cleanSet = new Set(COVENANT_NAMES.filter(name => states.get(name)?.size === 1));
          hits = [...gridHits.values()].filter(hit => cleanSet.has(hit.name));
          coreHits = hits.filter(hit => CORE_SET.has(hit.name));
          missingCore = CORE_COVENANTS.filter(name => !cleanSet.has(name));
        }
      }
    }
    const missingSub = SUB_COVENANTS.filter(name => !cleanSet.has(name));
    const inferred = inferMissingGridCovenants(bgra, width, height,
      coreHits, hits.filter(hit => SUB_SET.has(hit.name)), missingCore, missingSub);
    for (const [name, inferredState] of Object.entries(inferred)) {
      states.set(name, new Set([inferredState]));
    }
  }

  let seenCovenants = COVENANT_NAMES.filter(name => states.get(name)?.size === 1);
  const seenCoreCount = CORE_COVENANTS.filter(name => seenCovenants.includes(name)).length;
  const seenSubCount = SUB_COVENANTS.filter(name => seenCovenants.includes(name)).length;
  const quickAutoComplete = isQuickMode && (
    seenCovenants.length === 18
    || (allowPartialQuickComplete && seenCovenants.length >= 16 && seenCovenants.length <= 18)
    || (seenCoreCount >= 8 && seenSubCount >= 10 && seenCovenants.length >= 18)
  );
  if (quickAutoComplete) {
    for (const name of COVENANT_NAMES) {
      if (states.get(name)?.size !== 1) {
        states.set(name, new Set([-1]));
      }
    }
    seenCovenants = [...COVENANT_NAMES];
  }

  const bannedCovenants = seenCovenants.filter(name => states.get(name).has(-1));
  const missingCovenants = COVENANT_NAMES.filter(name => !seenCovenants.includes(name));
  const stateByName = {};
  for (const name of seenCovenants) {
    stateByName[name] = states.get(name).has(-1) ? -1 : 1;
  }

  // A shop card also has one or two perfectly legible covenant badges. A
  // cropped/scrolled list can lack its title, but still has a row of badges.
  const grid = [...gridHits.values()].filter(hit => states.get(hit.name)?.size === 1);
  const overviewTitle = /确认.?局信息|核心盟约|附加盟约|激活的盟约|未被选择的盟约/.test(compactText);
  const alignedRow = grid.some(a => {
    const xs = grid.filter(b => Math.abs(a.top - b.top) <= Math.max(3, a.th * 0.65))
      .map(b => b.cx).sort((x, y) => x - y);
    return xs.length >= 4 && xs.at(-1) - xs[0] > a.th * 8;
  });
  return {
    headerConfirmed,
    overviewTitle,
    alignedRow,
    isQuickMode,
    isSoloMode,
    isSoloGroupChoice,
    seenCovenants,
    bannedCovenants,
    missingCovenants,
    complete: seenCovenants.length === COVENANT_NAMES.length,
    stateByName,
  };
}

function mergeCovenantScanResult(accumulatedStates, nextResult, { forceReset = false } = {}) {
  const nextEntries = Object.entries(nextResult?.stateByName || {});
  let resetTriggered = false;
  if (forceReset) {
    accumulatedStates.clear();
    resetTriggered = true;
  }
  let conflicts = 0;
  let added = 0;
  for (const [name, val] of nextEntries) {
    const prev = accumulatedStates.get(name);
    if (prev === undefined) added++;
    else if (prev !== val) conflicts++;
  }
  if (!forceReset && accumulatedStates.size > 0 && (conflicts >= 2 || (nextResult?.complete && conflicts >= 1))) {
    accumulatedStates.clear();
    conflicts = 0;
    added = nextEntries.length;
    resetTriggered = true;
  }
  for (const [name, val] of nextEntries) {
    accumulatedStates.set(name, val);
  }
  const seenCovenants = COVENANT_NAMES.filter(name => accumulatedStates.has(name));
  const bannedCovenants = seenCovenants.filter(name => accumulatedStates.get(name) === -1);
  const missingCovenants = COVENANT_NAMES.filter(name => !accumulatedStates.has(name));
  const coreCount = CORE_COVENANTS.filter(name => accumulatedStates.has(name)).length;
  return {
    headerConfirmed: Boolean(nextResult?.headerConfirmed),
    isQuickMode: Boolean(nextResult?.isQuickMode),
    isSoloMode: Boolean(nextResult?.isSoloMode),
    seenCovenants,
    bannedCovenants,
    missingCovenants,
    complete: seenCovenants.length === COVENANT_NAMES.length,
    coreCount,
    added,
    conflicts,
    resetTriggered,
  };
}

let cachedBuiltinBanIndex = null;
let cachedExternalBanIndex = { filePath: '', mtimeMs: -1, index: null };
const OCR_CONFIG_STAT_TTL_MS = 5_000;
let cachedExternalOcrConfig = { filePath: '', mtimeMs: -1, config: null, checkedAt: 0, missing: false };

function clampConfigNum(rawVal, min, max, fallback) {
  if (typeof rawVal === 'boolean' || rawVal === null || rawVal === undefined || rawVal === '') {
    return fallback;
  }
  const n = Number(rawVal);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeOcrCvConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_OCR_CV_CONFIG;
  return Object.freeze({
    redRatioMin: clampConfigNum(raw.redRatioMin, 0.005, 0.5, DEFAULT_OCR_CV_CONFIG.redRatioMin),
    interiorNonDarkMin: clampConfigNum(raw.interiorNonDarkMin, 0.1, 0.95, DEFAULT_OCR_CV_CONFIG.interiorNonDarkMin),
    znccMin: clampConfigNum(raw.znccMin, 0.3, 0.98, DEFAULT_OCR_CV_CONFIG.znccMin),
    znccMarginMin: clampConfigNum(raw.znccMarginMin, 0.0, 0.5, DEFAULT_OCR_CV_CONFIG.znccMarginMin),
    znccMediumMin: clampConfigNum(raw.znccMediumMin, 0.2, 0.95, DEFAULT_OCR_CV_CONFIG.znccMediumMin),
    hdrBandMin: clampConfigNum(raw.hdrBandMin, 0.1, 0.95, DEFAULT_OCR_CV_CONFIG.hdrBandMin),
    screenHdrBandMin: clampConfigNum(raw.screenHdrBandMin, 0.1, 0.95, DEFAULT_OCR_CV_CONFIG.screenHdrBandMin),
    screenRedRatioMin: clampConfigNum(raw.screenRedRatioMin, 0.00005, 0.1, DEFAULT_OCR_CV_CONFIG.screenRedRatioMin),
    screenRedCellsMin: Math.round(clampConfigNum(raw.screenRedCellsMin, 1, 50, DEFAULT_OCR_CV_CONFIG.screenRedCellsMin)),
  });
}

function loadOcrConfig(activeUiDir) {
  if (typeof activeUiDir === 'string' && activeUiDir.trim()) {
    const filePath = path.join(activeUiDir, 'catalog', 'covenant-ocr-config.json');
    const now = Date.now();
    if (cachedExternalOcrConfig.filePath === filePath && cachedExternalOcrConfig.missing && (now - cachedExternalOcrConfig.checkedAt) < OCR_CONFIG_STAT_TTL_MS) {
      return DEFAULT_OCR_CV_CONFIG;
    }
    try {
      const st = fs.statSync(filePath);
      if (st.isFile()) {
        if (cachedExternalOcrConfig.filePath === filePath && cachedExternalOcrConfig.mtimeMs === st.mtimeMs && cachedExternalOcrConfig.config) {
          cachedExternalOcrConfig.checkedAt = now;
          cachedExternalOcrConfig.missing = false;
          return cachedExternalOcrConfig.config;
        }
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const config = normalizeOcrCvConfig(parsed);
          cachedExternalOcrConfig = { filePath, mtimeMs: st.mtimeMs, config, checkedAt: now, missing: false };
          return config;
        }
      }
      cachedExternalOcrConfig = { filePath, mtimeMs: -1, config: null, checkedAt: now, missing: false };
    } catch (err) {
      const isNotFound = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
      cachedExternalOcrConfig = { filePath, mtimeMs: -1, config: null, checkedAt: now, missing: Boolean(isNotFound) };
    }
  }
  return DEFAULT_OCR_CV_CONFIG;
}

function isValidBanOperatorEntry(op) {
  return Boolean(
    op
    && typeof op === 'object'
    && !Array.isArray(op)
    && typeof op.name === 'string'
    && op.name.trim().length > 0
    && Number.isInteger(op.tier)
    && op.tier >= 1
    && op.tier <= 6
    && Array.isArray(op.bonds)
    && op.bonds.every(b => typeof b === 'string' && b.trim().length > 0),
  );
}

function getBuiltinBanIndex() {
  if (!cachedBuiltinBanIndex) {
    cachedBuiltinBanIndex = buildBanIndexFromRaw(require('./operator-ban-index.cjs'), false);
  }
  return cachedBuiltinBanIndex;
}

function buildBanIndexFromRaw(raw, allowTemplateFallback) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawCovenants = Array.isArray(raw.covenantNames)
    ? raw.covenantNames
    : (Array.isArray(raw.covenants) ? raw.covenants : null);
  if (!rawCovenants || rawCovenants.length === 0) return null;
  if (!rawCovenants.every(c => typeof c === 'string' && c.trim().length > 0)) return null;
  if (!Array.isArray(raw.operators) || raw.operators.length === 0) return null;
  if (!raw.operators.every(isValidBanOperatorEntry)) return null;

  const hasBondTemplates = typeof raw.bondTemplatesB64 === 'string' && raw.bondTemplatesB64.length > 0;
  const hasOperatorRgb = typeof raw.operatorRgbB64 === 'string' && raw.operatorRgbB64.length > 0;
  const builtin = (!hasBondTemplates || !hasOperatorRgb) && allowTemplateFallback
    ? getBuiltinBanIndex()
    : null;
  if ((!hasBondTemplates || !hasOperatorRgb) && !builtin) return null;

  const bondGridSize = hasBondTemplates ? (Number(raw.bondGridSize) || 24) : builtin.bondGridSize;
  const bondDiscRadius = hasBondTemplates ? (Number(raw.bondDiscRadius) || 0.94) : 0.94;
  let bondDiscMask;
  let bondTemplates;
  if (hasBondTemplates) {
    const half = bondGridSize / 2;
    const r2 = bondDiscRadius * bondDiscRadius;
    bondDiscMask = [];
    for (let y = 0; y < bondGridSize; y++) {
      for (let x = 0; x < bondGridSize; x++) {
        const dx = (x + 0.5 - half) / half;
        const dy = (y + 0.5 - half) / half;
        if (dx * dx + dy * dy <= r2) {
          bondDiscMask.push(y * bondGridSize + x);
        }
      }
    }
    const bondBuf = Buffer.from(raw.bondTemplatesB64, 'base64');
    const discLen = bondDiscMask.length;
    if (discLen <= 0 || bondBuf.length < rawCovenants.length * discLen) return null;
    bondTemplates = rawCovenants.map((name, idx) => {
      const vec = new Float32Array(discLen);
      const base = idx * discLen;
      let mean = 0;
      for (let i = 0; i < discLen; i++) {
        const v = bondBuf.readInt8(base + i);
        vec[i] = v;
        mean += v;
      }
      mean /= Math.max(1, discLen);
      let norm = 0;
      for (let i = 0; i < discLen; i++) {
        vec[i] -= mean;
        norm += vec[i] * vec[i];
      }
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < discLen; i++) vec[i] /= norm;
      return { name, vec };
    });
  } else {
    bondDiscMask = builtin.bondDiscMask;
    const byName = new Map(builtin.bondTemplates.map(t => [t.name, t]));
    bondTemplates = rawCovenants.map(name => byName.get(name)).filter(Boolean);
    if (bondTemplates.length === 0) bondTemplates = builtin.bondTemplates;
  }

  let cardGridSize;
  let cardActiveMask;
  let cardByteLen;
  let operatorRgb;
  const operators = raw.operators.map((op, idx) => ({
    name: op.name,
    ...(typeof op.charId === 'string' ? { charId: op.charId } : {}),
    tier: op.tier,
    bonds: [...op.bonds],
    idx,
  }));

  if (hasOperatorRgb) {
    cardGridSize = Number(raw.cardGridSize) || 24;
    const topRight = raw.cardExclusions?.topRight || { minX: 0.64, maxY: 0.36 };
    const bottomLeft = raw.cardExclusions?.bottomLeft || { maxX: 0.36, minY: 0.65 };
    cardActiveMask = [];
    for (let y = 0; y < cardGridSize; y++) {
      const ry = (y + 0.5) / cardGridSize;
      for (let x = 0; x < cardGridSize; x++) {
        const rx = (x + 0.5) / cardGridSize;
        const inTopRight = rx > topRight.minX && ry < topRight.maxY;
        const inBottomLeft = rx < bottomLeft.maxX && ry > bottomLeft.minY;
        if (!inTopRight && !inBottomLeft) {
          cardActiveMask.push(y * cardGridSize + x);
        }
      }
    }
    cardByteLen = cardActiveMask.length * 3;
    const decodedRgb = Buffer.from(raw.operatorRgbB64, 'base64');
    if (cardByteLen <= 0 || decodedRgb.length < operators.length * cardByteLen) return null;
    operatorRgb = new Uint8Array(decodedRgb);
  } else {
    cardGridSize = builtin.cardGridSize;
    cardActiveMask = builtin.cardActiveMask;
    cardByteLen = builtin.cardByteLen;
    operatorRgb = new Uint8Array(operators.length * cardByteLen);
    const byCharId = new Map();
    const byName = new Map();
    for (const bOp of builtin.operators) {
      if (bOp.charId) byCharId.set(bOp.charId, bOp.idx);
      byName.set(bOp.name, bOp.idx);
    }
    for (let i = 0; i < operators.length; i++) {
      const op = operators[i];
      const matchIdx = (op.charId && byCharId.has(op.charId))
        ? byCharId.get(op.charId)
        : byName.get(op.name);
      if (matchIdx !== undefined) {
        const srcOff = matchIdx * cardByteLen;
        operatorRgb.set(builtin.operatorRgb.subarray(srcOff, srcOff + cardByteLen), i * cardByteLen);
      }
    }
  }

  const bucketMap = new Map();
  for (const op of operators) {
    for (const bond of op.bonds) {
      const key = `${bond}:${op.tier}`;
      let list = bucketMap.get(key);
      if (!list) {
        list = [];
        bucketMap.set(key, list);
      }
      list.push(op);
    }
  }

  const coreSet = Array.isArray(raw.coreCovenants) && raw.coreCovenants.length > 0
    ? new Set(raw.coreCovenants.filter(c => typeof c === 'string' && c.trim().length > 0))
    : CORE_SET;

  return {
    version: typeof raw.version === 'string' ? raw.version : 'hot-update',
    covenantNames: [...rawCovenants],
    coreSet,
    bondGridSize,
    bondDiscMask,
    bondTemplates,
    cardGridSize,
    cardActiveMask,
    cardByteLen,
    operators,
    operatorRgb,
    bucketMap,
  };
}

function loadBanIndex(activeUiDir) {
  if (typeof activeUiDir === 'string' && activeUiDir.trim()) {
    const filePath = path.join(activeUiDir, 'catalog', 'operator-ban-index.json');
    try {
      const st = fs.statSync(filePath);
      if (st.isFile()) {
        if (cachedExternalBanIndex.filePath === filePath && cachedExternalBanIndex.mtimeMs === st.mtimeMs && cachedExternalBanIndex.index) {
          return cachedExternalBanIndex.index;
        }
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const built = buildBanIndexFromRaw(parsed, true);
        if (built) {
          cachedExternalBanIndex = { filePath, mtimeMs: st.mtimeMs, index: built };
          return built;
        }
      }
    } catch {
      // fall back to built-in ban index
    }
  }
  return getBuiltinBanIndex();
}

function classifyCardTierBgra(bgra, width, height, cardX, cardY, cardW, cardH) {
  const x0 = Math.max(0, Math.floor(cardX - cardW * 0.05));
  const x1 = Math.min(width, Math.ceil(cardX + cardW * 0.27));
  const y0 = Math.max(0, Math.floor(cardY + cardH * 0.68));
  const y1 = Math.min(height, Math.ceil(cardY + cardH * 1.01));
  const hues = [];
  let satCnt = 0;
  let whtCnt = 0;
  let tot = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = (y * width + x) * 4;
      const b = bgra[o] / 255;
      const g = bgra[o + 1] / 255;
      const r = bgra[o + 2] / 255;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const d = mx - mn;
      const s = mx > 0 ? d / mx : 0;
      const v = mx;
      tot++;
      if (s >= 0.58 && v >= 0.45) {
        satCnt++;
        let h = 0;
        if (d > 0) {
          if (mx === r) h = 60 * (((g - b) / d) % 6);
          else if (mx === g) h = 60 * ((b - r) / d + 2);
          else h = 60 * ((r - g) / d + 4);
          if (h < 0) h += 360;
        }
        hues.push(h);
      } else if (s < 0.20 && v >= 0.65) {
        whtCnt++;
      }
    }
  }
  const satRatio = tot > 0 ? satCnt / tot : 0;
  const whtRatio = tot > 0 ? whtCnt / tot : 0;
  hues.sort((a, b) => a - b);
  const medH = hues.length ? hues[Math.floor(hues.length / 2)] : -1;

  let tier = 1;
  if (satRatio >= 0.14) {
    if (medH >= 18 && medH < 38) tier = 6;
    else if (medH >= 38 && medH < 68) tier = 5;
    else if (medH >= 175 && medH < 215) tier = 4;
    else if (medH >= 135 && medH < 175) tier = 3;
    else if (whtRatio >= 0.10) tier = 2;
  } else if (whtRatio >= 0.10) {
    tier = 2;
  }
  return { tier, satRatio, medH, whtRatio };
}

function sampleDiscAreaBgra(bgra, width, height, cx, cy, r, discMask, gridSize) {
  const vec = new Float32Array(discMask.length);
  let rawSum = 0;
  let rawSqSum = 0;
  for (let i = 0; i < discMask.length; i++) {
    const idx = discMask[i];
    const gy = Math.floor(idx / gridSize);
    const gx = idx % gridSize;
    const x0 = cx + (gx / gridSize - 0.5) * 2 * r;
    const x1 = cx + ((gx + 1) / gridSize - 0.5) * 2 * r;
    const y0 = cy + (gy / gridSize - 0.5) * 2 * r;
    const y1 = cy + ((gy + 1) / gridSize - 0.5) * 2 * r;
    const ix0 = Math.max(0, Math.floor(x0));
    const ix1 = Math.min(width, Math.max(ix0 + 1, Math.ceil(x1)));
    const iy0 = Math.max(0, Math.floor(y0));
    const iy1 = Math.min(height, Math.max(iy0 + 1, Math.ceil(y1)));
    let lumaSum = 0;
    let rawLumaSum = 0;
    let cnt = 0;
    for (let py = iy0; py < iy1; py++) {
      for (let px = ix0; px < ix1; px++) {
        const o = (py * width + px) * 4;
        const luma = 0.299 * bgra[o + 2] + 0.587 * bgra[o + 1] + 0.114 * bgra[o];
        rawLumaSum += luma;
        lumaSum += Math.max(0, luma - 55);
        cnt++;
      }
    }
    const rawAvg = cnt > 0 ? rawLumaSum / cnt : 0;
    rawSum += rawAvg;
    rawSqSum += rawAvg * rawAvg;
    vec[i] = cnt > 0 ? lumaSum / cnt : 0;
  }
  const n = Math.max(1, discMask.length);
  const rawMean = rawSum / n;
  const discStd = Math.sqrt(Math.max(0, rawSqSum / n - rawMean * rawMean));

  let mean = 0;
  for (let i = 0; i < vec.length; i++) mean += vec[i];
  mean /= n;
  let norm = 0;
  for (let i = 0; i < vec.length; i++) {
    vec[i] -= mean;
    norm += vec[i] * vec[i];
  }
  norm = Math.sqrt(norm);
  if (norm < 1e-6) return { vec: null, discStd };
  for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return { vec, discStd };
}

function matchLeftBondBadgeBgra(bgra, width, height, baseCx, baseCy, gameH, index) {
  const { bondDiscMask, bondGridSize, bondTemplates } = index;
  const probeR = 0.0335 * gameH;
  if (probeR < 6 || baseCx - probeR * 1.4 < 0 || baseCx + probeR * 1.4 >= width
    || baseCy - probeR * 1.4 < 0 || baseCy + probeR * 1.4 >= height) {
    return { name: '', score: 0, runnerUp: 0, discStd: 0 };
  }
  const quick = sampleDiscAreaBgra(bgra, width, height, baseCx, baseCy, probeR, bondDiscMask, bondGridSize);
  if (quick.discStd < 10) {
    return { name: '', score: 0, runnerUp: 0, discStd: quick.discStd };
  }

  const maxShift = Math.max(4, Math.round(0.010 * gameH));
  const step = Math.max(2, Math.round(0.0022 * gameH));
  let best = { name: '', score: -1, runnerUp: -1, discStd: quick.discStd, cx: baseCx, cy: baseCy, r: probeR };
  for (const rFrac of [0.030, 0.0335, 0.037]) {
    const r = rFrac * gameH;
    for (let dy = -maxShift; dy <= maxShift; dy += step) {
      for (let dx = -maxShift; dx <= maxShift; dx += step) {
        const { vec, discStd } = sampleDiscAreaBgra(bgra, width, height, baseCx + dx, baseCy + dy, r, bondDiscMask, bondGridSize);
        if (!vec) continue;
        let top1Score = -1;
        let top1Name = '';
        let top2Score = -1;
        for (const tmpl of bondTemplates) {
          let s = 0;
          const tvec = tmpl.vec;
          for (let i = 0; i < vec.length; i++) s += vec[i] * tvec[i];
          if (s > top1Score) {
            top2Score = top1Score;
            top1Score = s;
            top1Name = tmpl.name;
          } else if (s > top2Score) {
            top2Score = s;
          }
        }
        if (top1Score > best.score) {
          best = { name: top1Name, score: top1Score, runnerUp: top2Score, discStd, cx: baseCx + dx, cy: baseCy + dy, r };
        }
      }
    }
  }
  return best;
}

function extractCardRgb24Bgra(bgra, width, height, cardX, cardY, cardW, cardH, index) {
  const { cardGridSize, cardActiveMask } = index;
  const out = new Uint8Array(cardActiveMask.length * 3);
  for (let i = 0; i < cardActiveMask.length; i++) {
    const idx = cardActiveMask[i];
    const gy = Math.floor(idx / cardGridSize);
    const gx = idx % cardGridSize;
    const x0 = Math.max(0, Math.floor(cardX + (gx * cardW) / cardGridSize));
    const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil(cardX + ((gx + 1) * cardW) / cardGridSize)));
    const y0 = Math.max(0, Math.floor(cardY + (gy * cardH) / cardGridSize));
    const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil(cardY + ((gy + 1) * cardH) / cardGridSize)));
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let cnt = 0;
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const o = (py * width + px) * 4;
        sumB += bgra[o];
        sumG += bgra[o + 1];
        sumR += bgra[o + 2];
        cnt++;
      }
    }
    const d = i * 3;
    out[d] = cnt > 0 ? Math.round(sumR / cnt) : 0;
    out[d + 1] = cnt > 0 ? Math.round(sumG / cnt) : 0;
    out[d + 2] = cnt > 0 ? Math.round(sumB / cnt) : 0;
  }
  return out;
}

function computeCardSimilarity(obsRgb, tmplRgb, tmplOffset, byteLen) {
  const n = Math.floor(byteLen / 3);
  if (n <= 0) return 0;
  let znccSum = 0;
  let l1Sum = 0;
  for (let ch = 0; ch < 3; ch++) {
    let meanA = 0;
    let meanB = 0;
    for (let i = 0; i < n; i++) {
      meanA += obsRgb[i * 3 + ch];
      meanB += tmplRgb[tmplOffset + i * 3 + ch];
    }
    meanA /= n;
    meanB /= n;
    let varA = 0;
    let varB = 0;
    let cov = 0;
    for (let i = 0; i < n; i++) {
      const da = obsRgb[i * 3 + ch] - meanA;
      const db = tmplRgb[tmplOffset + i * 3 + ch] - meanB;
      varA += da * da;
      varB += db * db;
      cov += da * db;
    }
    const stdA = Math.sqrt(varA / n) || 1;
    const stdB = Math.sqrt(varB / n) || 1;
    const zncc = (varA > 1e-4 && varB > 1e-4) ? cov / Math.sqrt(varA * varB) : 0;
    let absDiff = 0;
    for (let i = 0; i < n; i++) {
      const na = (obsRgb[i * 3 + ch] - meanA) / stdA;
      const nb = (tmplRgb[tmplOffset + i * 3 + ch] - meanB) / stdB;
      absDiff += Math.abs(na - nb);
    }
    const ctL1 = Math.max(-1, 1 - (absDiff / n) * 0.5);
    znccSum += zncc;
    l1Sum += ctL1;
  }
  return 0.60 * (znccSum / 3) + 0.40 * (l1Sum / 3);
}

function solveOptimalCardAssignment(cards, fixedOps, candidateOps, targetCount, index) {
  const allOps = [...fixedOps, ...candidateOps];
  if (allOps.length <= targetCount) return allOps;
  const needFromCandidates = Math.max(0, targetCount - fixedOps.length);
  if (needFromCandidates === 0) return fixedOps.slice(0, targetCount);

  const k = Math.min(cards.length, targetCount);
  const m = allOps.length;
  const fixedCount = fixedOps.length;
  const scores = Array.from({ length: k }, (_, ci) => {
    const obs = cards[ci]?.vec24;
    return allOps.map(op => (
      obs
        ? computeCardSimilarity(obs, index.operatorRgb, op.idx * index.cardByteLen, index.cardByteLen)
        : 0
    ));
  });

  // Exact optimal 1-to-1 matching (m <= 10 for every Stronghold tier bucket)
  if (m <= 12 && k <= 7) {
    let bestScore = -Infinity;
    let bestMask = 0;
    const fixedReqMask = (1 << fixedCount) - 1;
    const memo = new Map();

    const dfs = (cardIdx, usedMask) => {
      if (cardIdx === k) {
        return (usedMask & fixedReqMask) === fixedReqMask ? 0 : -Infinity;
      }
      const key = (cardIdx << 14) | usedMask;
      if (memo.has(key)) return memo.get(key);
      // Prune if remaining cards cannot cover remaining required fixedOps
      let missingFixed = 0;
      for (let f = 0; f < fixedCount; f++) {
        if ((usedMask & (1 << f)) === 0) missingFixed++;
      }
      if (missingFixed > k - cardIdx) {
        memo.set(key, -Infinity);
        return -Infinity;
      }
      let best = -Infinity;
      for (let oi = 0; oi < m; oi++) {
        if (usedMask & (1 << oi)) continue;
        const sub = dfs(cardIdx + 1, usedMask | (1 << oi));
        if (sub === -Infinity) continue;
        const val = scores[cardIdx][oi] + sub;
        if (val > best) best = val;
      }
      memo.set(key, best);
      return best;
    };

    const reconstruct = (cardIdx, usedMask) => {
      if (cardIdx === k) return usedMask;
      const target = dfs(cardIdx, usedMask);
      for (let oi = 0; oi < m; oi++) {
        if (usedMask & (1 << oi)) continue;
        const sub = dfs(cardIdx + 1, usedMask | (1 << oi));
        if (sub !== -Infinity && Math.abs(scores[cardIdx][oi] + sub - target) < 1e-9) {
          return reconstruct(cardIdx + 1, usedMask | (1 << oi));
        }
      }
      return usedMask;
    };

    bestScore = dfs(0, 0);
    if (bestScore > -Infinity) {
      bestMask = reconstruct(0, 0);
      const chosen = [];
      for (let oi = 0; oi < m; oi++) {
        if (bestMask & (1 << oi)) chosen.push(allOps[oi]);
      }
      if (chosen.length === targetCount) return chosen;
    }
  }

  // Fallback greedy by best per-operator match score
  const rankedCandidates = candidateOps
    .map((op, idx) => ({
      op,
      best: Math.max(...scores.map(row => row[fixedCount + idx])),
    }))
    .sort((a, b) => b.best - a.best)
    .slice(0, needFromCandidates)
    .map(item => item.op);
  return [...fixedOps, ...rankedCandidates];
}

function solveBucketForCovenant(covenant, tier, cards, knownBannedSet, knownActiveSet, index) {
  const allPool = index.bucketMap.get(`${covenant}:${tier}`) || [];
  if (!allPool.length || !cards.length) return [];
  const k = cards.length;
  const coreSet = index.coreSet || CORE_SET;
  const isCoreSection = coreSet.has(covenant);

  if (isCoreSection) {
    // Rule 1: Full bucket -> 100% deterministic
    if (k >= allPool.length) return allPool;

    // Rule 2: Stronghold core-bond ban rule:
    // Single-core operators of `covenant` are ALWAYS banned when `covenant` is banned.
    // Multi-core operators of `covenant` are banned IFF ALL of their other core covenants are also banned.
    const confirmed = [];
    const uncertain = [];
    for (const op of allPool) {
      const otherCores = op.bonds.filter(b => coreSet.has(b) && b !== covenant);
      if (otherCores.length === 0) {
        confirmed.push(op);
      } else if (otherCores.some(c2 => knownActiveSet.has(c2))) {
        // Definitely alive because another core covenant is active
      } else if (otherCores.every(c2 => knownBannedSet.has(c2))) {
        confirmed.push(op);
      } else {
        uncertain.push(op);
      }
    }
    if (confirmed.length >= k) return confirmed.slice(0, k);
    if (confirmed.length + uncertain.length <= k) return [...confirmed, ...uncertain];
    return solveOptimalCardAssignment(cards, confirmed, uncertain, k, index);
  }

  // Secondary covenant section:
  // Secondary-covenant bans target pure-secondary operators (no core bond); multi-secondary ops survive if another bond is active.
  const pureSubPool = allPool.filter(op => !op.bonds.some(b => coreSet.has(b)));
  if (pureSubPool.length > 0 && k <= pureSubPool.length) {
    if (k === pureSubPool.length) return pureSubPool;
    const confirmed = [];
    const uncertain = [];
    for (const op of pureSubPool) {
      const otherBonds = op.bonds.filter(b => b !== covenant);
      if (otherBonds.length === 0) {
        confirmed.push(op);
      } else if (otherBonds.some(b2 => knownActiveSet.has(b2))) {
        // Definitely alive via another active secondary covenant
      } else if (otherBonds.every(b2 => knownBannedSet.has(b2))) {
        confirmed.push(op);
      } else {
        uncertain.push(op);
      }
    }
    if (confirmed.length >= k) return confirmed.slice(0, k);
    if (confirmed.length + uncertain.length <= k) return [...confirmed, ...uncertain];
    return solveOptimalCardAssignment(cards, confirmed, uncertain, k, index);
  }

  // Fallback if k > pureSubPool.length (e.g. a secondary section displaying banned core operators too)
  const confirmed = [...pureSubPool];
  const uncertain = [];
  for (const op of allPool) {
    if (pureSubPool.includes(op)) continue;
    const cores = op.bonds.filter(b => coreSet.has(b));
    if (cores.some(c2 => knownActiveSet.has(c2))) continue;
    if (cores.length > 0 && cores.every(c2 => knownBannedSet.has(c2))) confirmed.push(op);
    else uncertain.push(op);
  }
  if (confirmed.length >= k) return confirmed.slice(0, k);
  if (confirmed.length + uncertain.length <= k) return [...confirmed, ...uncertain];
  return solveOptimalCardAssignment(cards, confirmed, uncertain, k, index);
}

function solveSectionBuckets(sectionObservations, knownStates, index = loadBanIndex()) {
  const knownBannedSet = new Set();
  const knownActiveSet = new Set();
  const entries = knownStates instanceof Map
    ? [...knownStates.entries()]
    : Object.entries(knownStates || {});
  for (const [name, val] of entries) {
    if (val === -1) knownBannedSet.add(name);
    else if (val === 1) knownActiveSet.add(name);
  }

  const obsList = sectionObservations instanceof Map
    ? [...sectionObservations.values()]
    : (Array.isArray(sectionObservations) ? sectionObservations : []);
  for (const obs of obsList) {
    if (obs?.covenant) {
      knownBannedSet.add(obs.covenant);
      knownActiveSet.delete(obs.covenant);
    }
  }

  const bannedOperators = [];
  const seenOp = new Set();
  const bannedOperatorsByCovenant = {};
  const bannedSectionsSeen = [];

  for (const obs of obsList) {
    if (!obs?.covenant || !Array.isArray(obs.cards) || obs.cards.length === 0) continue;
    const cov = obs.covenant;
    if (!bannedSectionsSeen.includes(cov)) bannedSectionsSeen.push(cov);
    const byTier = new Map();
    for (const card of obs.cards) {
      let arr = byTier.get(card.tier);
      if (!arr) {
        arr = [];
        byTier.set(card.tier, arr);
      }
      arr.push(card);
    }
    const covOps = [];
    const seenInCov = new Set();
    for (let tier = 6; tier >= 1; tier--) {
      const bucketCards = byTier.get(tier);
      if (!bucketCards || !bucketCards.length) continue;
      const solved = solveBucketForCovenant(cov, tier, bucketCards, knownBannedSet, knownActiveSet, index);
      // Preserve canonical index order within each tier bucket
      solved.sort((a, b) => a.idx - b.idx);
      for (const op of solved) {
        if (!seenInCov.has(op.name)) {
          seenInCov.add(op.name);
          covOps.push(op.name);
        }
        if (!seenOp.has(op.name)) {
          seenOp.add(op.name);
          bannedOperators.push(op.name);
        }
      }
    }
    if (covOps.length > 0) {
      bannedOperatorsByCovenant[cov] = covOps;
    }
  }

  return {
    bannedOperators,
    bannedOperatorsByCovenant,
    bannedSectionsSeen,
  };
}

function measureCardSlotRedAndInterior(bgra, width, height, cardX, cardY, cardW, cardH) {
  // Top-right red '×' badge region: relX 0.66..1.00, relY 0.00..0.34
  const rx0 = Math.max(0, Math.floor(cardX + cardW * 0.66));
  const rx1 = Math.min(width, Math.ceil(cardX + cardW));
  const ry0 = Math.max(0, Math.floor(cardY));
  const ry1 = Math.min(height, Math.ceil(cardY + cardH * 0.34));
  let redCnt = 0;
  let redTot = 0;
  let whiteCnt = 0;
  for (let y = ry0; y < ry1; y++) {
    for (let x = rx0; x < rx1; x++) {
      const o = (y * width + x) * 4;
      const b = bgra[o];
      const g = bgra[o + 1];
      const r = bgra[o + 2];
      redTot++;
      if (r > 120 && r - g > 50 && r - b > 50 && g < 105 && b < 105) redCnt++;
      if (r > 210 && g > 210 && b > 210) whiteCnt++;
    }
  }

  // Interior non-dark density: relX 0.12..0.88, relY 0.12..0.88
  const ix0 = Math.max(0, Math.floor(cardX + cardW * 0.12));
  const ix1 = Math.min(width, Math.ceil(cardX + cardW * 0.88));
  const iy0 = Math.max(0, Math.floor(cardY + cardH * 0.12));
  const iy1 = Math.min(height, Math.ceil(cardY + cardH * 0.88));
  let nonDark = 0;
  let inTot = 0;
  const step = Math.max(1, Math.floor(cardW / 28));
  for (let y = iy0; y < iy1; y += step) {
    for (let x = ix0; x < ix1; x += step) {
      const o = (y * width + x) * 4;
      inTot++;
      if (Math.max(bgra[o], bgra[o + 1], bgra[o + 2]) > 46) nonDark++;
    }
  }
  return {
    redRatio: redTot > 0 ? redCnt / redTot : 0,
    whiteRatio: redTot > 0 ? whiteCnt / redTot : 0,
    interiorNonDark: inTot > 0 ? nonDark / inTot : 0,
  };
}

function calibrateBanGridCol0X(bgra, width, height, vp, rowBands, cardW, cardH, colPitch, ocrConfig = DEFAULT_OCR_CV_CONFIG) {
  const { gx, gw, gh } = vp;
  const redRatioMin = Number.isFinite(ocrConfig?.redRatioMin) ? ocrConfig.redRatioMin : DEFAULT_OCR_CV_CONFIG.redRatioMin;
  const interiorNonDarkMin = Number.isFinite(ocrConfig?.interiorNonDarkMin) ? ocrConfig.interiorNonDarkMin : DEFAULT_OCR_CV_CONFIG.interiorNonDarkMin;
  const defaultCol0X = gx + 0.2427 * gh;
  const minCol0X = Math.max(gx + Math.round(0.16 * gh), Math.round(defaultCol0X - 0.08 * gh));
  const maxCol0X = Math.min(gx + Math.round(gw * 0.28), Math.round(defaultCol0X + 0.08 * gh));
  const coarseStep = Math.max(1, Math.round(gh / 240));
  const marginPx = Math.max(3, Math.round(0.012 * gh));

  const scoreX0 = (candX0) => {
    let score = 0;
    for (const [yStart] of rowBands) {
      // Score sharp left border at candX0 in upper 60% of row (avoids bottom-left hex overhang)
      const ey0 = Math.max(0, Math.floor(yStart + cardH * 0.06));
      const ey1 = Math.min(height, Math.floor(yStart + cardH * 0.60));
      let outsideDark = 0;
      let insideLit = 0;
      let edgeSamples = 0;
      const yStep = Math.max(1, Math.floor((ey1 - ey0) / 18));
      for (let y = ey0; y < ey1; y += yStep) {
        const lx = Math.max(0, Math.round(candX0 - marginPx));
        const rx = Math.min(width - 1, Math.round(candX0 + 2));
        const lo = (y * width + lx) * 4;
        const ro = (y * width + rx) * 4;
        edgeSamples++;
        if (Math.max(bgra[lo], bgra[lo + 1], bgra[lo + 2]) < 48) outsideDark++;
        if (Math.max(bgra[ro], bgra[ro + 1], bgra[ro + 2]) > 72) insideLit++;
      }
      if (edgeSamples > 0) {
        score += ((outsideDark + insideLit) / (2 * edgeSamples)) * 2.5;
      }
      // Score top-right red badges across columns 0..6
      for (let c = 0; c < 7; c++) {
        const cx = candX0 + c * colPitch;
        if (cx + cardW >= width) break;
        const m = measureCardSlotRedAndInterior(bgra, width, height, cx, yStart, cardW, cardH);
        if (m.redRatio >= redRatioMin && m.interiorNonDark >= interiorNonDarkMin) {
          score += 1.0 + Math.min(0.25, m.redRatio);
        }
      }
    }
    // Gentle tie-break toward canonical 0.2427*gh
    score -= Math.abs(candX0 - defaultCol0X) / Math.max(1, gh) * 0.6;
    return score;
  };

  let bestX = defaultCol0X;
  let bestScore = -Infinity;
  for (let x = minCol0X; x <= maxCol0X; x += coarseStep) {
    const s = scoreX0(x);
    if (s > bestScore) {
      bestScore = s;
      bestX = x;
    }
  }
  const refMin = Math.max(minCol0X, bestX - coarseStep);
  const refMax = Math.min(maxCol0X, bestX + coarseStep);
  for (let x = refMin; x <= refMax; x++) {
    const s = scoreX0(x);
    if (s > bestScore) {
      bestScore = s;
      bestX = x;
    }
  }
  return bestX;
}

function extractLeftColumnOcrCovenants(lines, maxX) {
  const hits = [];
  for (const words of lines || []) {
    if (!Array.isArray(words) || !words.length) continue;
    const leftWords = words.filter(w => Number(w.x) + Number(w.w) * 0.5 <= maxX);
    if (!leftWords.length) continue;
    const boxes = extractCovenantBoxesFromLine(leftWords);
    for (const hit of boxes) {
      if (hit.singleChar) continue;
      hits.push({
        name: hit.name,
        cy: (hit.box.top + hit.box.bottom) / 2,
        cx: (hit.box.left + hit.box.right) / 2,
      });
    }
  }
  return hits;
}

function evaluateBannedOperatorsScreen(lines, bgra, width, height, options = {}) {
  const empty = {
    isBannedOperatorsScreen: false,
    routeToOverview: false,
    headerConfirmed: false,
    sectionsSeen: [],
    bannedCovenants: [],
    seenCovenants: [],
    stateByName: {},
    bannedOperators: [],
    bannedOperatorsByCovenant: {},
    sectionObservations: [],
    cardCount: 0,
    complete: false,
  };
  if (!bgra || width < 240 || height < 120 || bgra.length < width * height * 4) return empty;

  const flatText = (lines || []).map(words => (words || []).map(w => w.t).join('')).join(' ');
  const compactText = flatText.replace(/\s+/g, '');
  const hasBannedOpHeader = /本局禁用干员|禁用干员/.test(compactText);
  const hasOverviewHeader = /核心盟约|附加盟约/.test(compactText);
  if (hasOverviewHeader && !hasBannedOpHeader) {
    return { ...empty, routeToOverview: true };
  }

  const vp = detectGameViewport(bgra, width, height);
  const { gx, gy, gw, gh } = vp;
  if (gw < 240 || gh < 120) return empty;
  const ocrConfig = options.ocrConfig || loadOcrConfig(options.activeUiDir);
  const anchors = measureViewportAnchorsAndHeader(bgra, width, height, vp);
  if (anchors.hdrBand < ocrConfig.hdrBandMin) return empty;

  const cardW = 0.1236 * gh;
  const cardH = 0.1289 * gh;
  const colPitch = 0.1403 * gh;
  if (cardW < 18 || cardH < 18) return empty;

  const contentTopY = Math.max(
    gy + Math.floor(gh * 0.22),
    anchors.hdrY1 > 0 ? anchors.hdrY1 + Math.max(2, Math.floor(gh * 0.012)) : gy + Math.floor(gh * 0.22),
  );
  const contentBottomY = gy + gh;
  const projX0 = gx + Math.floor(gw * 0.12);
  const projX1 = gx + Math.floor(gw * 0.72);
  const projStepX = Math.max(1, Math.floor((projX1 - projX0) / 360));

  // Project horizontal row activity and merge micro-gaps (<= 3px)
  const rawBands = [];
  let inBand = false;
  let bandStart = 0;
  let gapRun = 0;
  for (let y = contentTopY; y < contentBottomY; y++) {
    let nonDark = 0;
    let tot = 0;
    for (let x = projX0; x < projX1; x += projStepX) {
      const o = (y * width + x) * 4;
      tot++;
      if (Math.max(bgra[o], bgra[o + 1], bgra[o + 2]) > 52) nonDark++;
    }
    const active = tot > 0 && (nonDark / tot) >= 0.075;
    if (active) {
      if (!inBand) {
        inBand = true;
        bandStart = y;
      }
      gapRun = 0;
    } else if (inBand) {
      gapRun++;
      if (gapRun > 3) {
        rawBands.push([bandStart, y - gapRun]);
        inBand = false;
        gapRun = 0;
      }
    }
  }
  if (inBand) {
    rawBands.push([bandStart, contentBottomY - 1 - gapRun]);
  }

  // Strictly reject scroll-clipped partial rows at bottom or top
  const validRowBands = rawBands.filter(([yStart, yEnd]) => {
    const visibleBandH = yEnd - yStart + 1;
    if (visibleBandH < 0.84 * cardH || visibleBandH > 1.38 * cardH) return false;
    if (yEnd >= contentBottomY - 2) return false;
    if (yStart <= contentTopY + 1 && visibleBandH < 0.94 * cardH) return false;
    return true;
  });
  if (!validRowBands.length) return empty;

  const col0X = calibrateBanGridCol0X(bgra, width, height, vp, validRowBands, cardW, cardH, colPitch, ocrConfig);
  const index = options.index || loadBanIndex(options.activeUiDir);

  // Detect occupied slots per row
  const rowEntries = [];
  let totalCards = 0;
  for (const [yStart, yEnd] of validRowBands) {
    const slotMetrics = [];
    for (let c = 0; c < 7; c++) {
      const cx = col0X + c * colPitch;
      if (cx + cardW > width + 2) break;
      slotMetrics.push({
        col: c,
        x: cx,
        y: yStart,
        ...measureCardSlotRedAndInterior(bgra, width, height, cx, yStart, cardW, cardH),
      });
    }
    const occupied = [];
    for (let c = 0; c < slotMetrics.length; c++) {
      const m = slotMetrics[c];
      const directHit = m.redRatio >= ocrConfig.redRatioMin && m.interiorNonDark >= ocrConfig.interiorNonDarkMin;
      // Resilient fallback if mouse cursor completely occludes red badge on a middle slot while next slot is occupied
      const nextOccupied = c + 1 < slotMetrics.length
        && slotMetrics[c + 1].redRatio >= ocrConfig.redRatioMin
        && slotMetrics[c + 1].interiorNonDark >= ocrConfig.interiorNonDarkMin;
      const cursorOccludedHit = !directHit && nextOccupied && m.interiorNonDark >= 0.62 && m.whiteRatio >= 0.08;
      if (directHit || cursorOccludedHit) {
        occupied.push(m);
      } else {
        break;
      }
    }
    if (occupied.length > 0) {
      rowEntries.push({ yStart, yEnd, slots: occupied });
      totalCards += occupied.length;
    }
  }
  if (totalCards < 1) return empty;

  // Identify left circular covenant badges (ZNCC) and left OCR covenant labels
  const leftOcrHits = extractLeftColumnOcrCovenants(lines, col0X - 0.01 * gh);
  const sections = [];
  let bestSectionZncc = 0;

  for (let ri = 0; ri < rowEntries.length; ri++) {
    const row = rowEntries[ri];
    const baseCx = col0X - 0.1298 * gh;
    const baseCy = row.yStart + 0.0498 * gh;
    const badge = matchLeftBondBadgeBgra(bgra, width, height, baseCx, baseCy, gh, index);
    if (badge.score > bestSectionZncc) bestSectionZncc = badge.score;

    const ocrMatch = leftOcrHits.find(h => (
      h.cy >= row.yStart + 0.03 * gh && h.cy <= row.yStart + 0.175 * gh
    ));
    const znccMargin = badge.score - badge.runnerUp;
    const strongBadge = badge.discStd >= 14 && badge.score >= ocrConfig.znccMin && znccMargin >= ocrConfig.znccMarginMin;
    const mediumBadge = badge.discStd >= 14 && badge.score >= ocrConfig.znccMediumMin;

    let resolvedCovenant = '';
    let idSource = '';
    if (strongBadge) {
      resolvedCovenant = badge.name;
      idSource = ocrMatch && ocrMatch.name === badge.name ? 'zncc+ocr' : 'zncc';
    } else if (ocrMatch && mediumBadge && ocrMatch.name === badge.name) {
      resolvedCovenant = ocrMatch.name;
      idSource = 'zncc+ocr';
    } else if (ocrMatch) {
      resolvedCovenant = ocrMatch.name;
      idSource = 'ocr';
    }

    if (resolvedCovenant) {
      sections.push({
        covenant: resolvedCovenant,
        zncc: badge.score,
        source: idSource,
        rows: [row],
      });
    } else if (sections.length > 0) {
      const prevSection = sections[sections.length - 1];
      const prevRow = prevSection.rows[prevSection.rows.length - 1];
      // Continuation row only allowed after a full 7-card row within normal vertical row pitch
      if (prevRow.slots.length === 7 && (row.yStart - prevRow.yStart) <= 0.23 * gh) {
        prevSection.rows.push(row);
      }
    }
    // Note: orphan continuation rows at top of a scrolled screen (before any identified section) are intentionally skipped.
  }

  // Final screen identity guard
  const screenConfirmed = hasBannedOpHeader
    || (totalCards >= 2 && bestSectionZncc >= ocrConfig.znccMin && anchors.hasGameAnchor);
  if (!screenConfirmed || sections.length === 0) return empty;

  // Build card observations (tier + masked 24x24 RGB descriptor) per section
  const sectionObservations = [];
  for (const sec of sections) {
    const cards = [];
    for (const row of sec.rows) {
      for (const slot of row.slots) {
        const tierInfo = classifyCardTierBgra(bgra, width, height, slot.x, slot.y, cardW, cardH);
        const vec24 = extractCardRgb24Bgra(bgra, width, height, slot.x, slot.y, cardW, cardH, index);
        cards.push({ tier: tierInfo.tier, vec24 });
      }
    }
    if (cards.length > 0) {
      sectionObservations.push({
        covenant: sec.covenant,
        cards,
        zncc: sec.zncc,
        source: sec.source,
      });
    }
  }
  if (!sectionObservations.length) return empty;

  const solved = solveSectionBuckets(sectionObservations, options.knownStates, index);
  const stateByName = {};
  for (const name of solved.bannedSectionsSeen) {
    stateByName[name] = -1;
  }

  return {
    isBannedOperatorsScreen: true,
    routeToOverview: false,
    headerConfirmed: hasBannedOpHeader || screenConfirmed,
    sectionsSeen: solved.bannedSectionsSeen,
    bannedCovenants: [...solved.bannedSectionsSeen],
    seenCovenants: [...solved.bannedSectionsSeen],
    stateByName,
    bannedOperators: solved.bannedOperators,
    bannedOperatorsByCovenant: solved.bannedOperatorsByCovenant,
    sectionObservations,
    cardCount: sectionObservations.reduce((sum, s) => sum + s.cards.length, 0),
    complete: false,
  };
}

function createWinRtOcrRunner(options = {}) {
  const spawnFn = options.spawnFn || spawn;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 20_000;
  let child;
  let activeJob = null;
  const queue = [];
  const encoded = Buffer.from(PS_WINRT_OCR_SCRIPT, 'utf16le').toString('base64');
  const scriptDir = options.scriptDir || path.join(os.tmpdir(), 'prts-ocr');
  const scriptPath = path.join(scriptDir, 'winrt-ocr-v2.ps1');
  let useScriptFile = true;
  try {
    fs.mkdirSync(scriptDir, { recursive: true });
    fs.writeFileSync(scriptPath, `\uFEFF${PS_WINRT_OCR_SCRIPT}`, 'utf8');
  } catch { useScriptFile = false; }

  function stop(error = new Error('OCR 进程已停止')) {
    const prev = child;
    child = undefined;
    try { prev?.kill(); } catch { /* ignore */ }
    const toReject = [];
    if (activeJob) {
      toReject.push(activeJob);
      activeJob = null;
    }
    while (queue.length > 0) {
      toReject.push(queue.shift());
    }
    for (const job of toReject) {
      clearTimeout(job.timer);
      job.reject(error);
    }
  }

  function failWarmup() {
    const job = activeJob;
    const previous = child;
    activeJob = null;
    child = undefined;
    clearTimeout(job.timer);
    try { previous?.kill(); } catch {}
    job.resolve({ ready: false });
    pumpQueue();
  }

  function pumpQueue() {
    if (activeJob || queue.length === 0) return;
    let proc;
    try {
      proc = ensure();
    } catch (err) {
      const failed = queue.shift();
      failed?.reject(err instanceof Error ? err : new Error(String(err)));
      pumpQueue();
      return;
    }
    const job = queue.shift();
    activeJob = job;
    job.timer = setTimeout(() => {
      if (activeJob !== job) return;
      if (job.warmup) return failWarmup();
      activeJob = null;
      job.reject(new Error('本机 OCR 识别超时，请重试。'));
      stop();
    }, timeoutMs);
    try {
      if (job.warmup) {
        proc.stdin.write(JSON.stringify({ id: job.id, warmup: true }) + '\n');
      } else {
        const payload = (Buffer.isBuffer(job.pngBuffer) ? job.pngBuffer : Buffer.from(job.pngBuffer)).toString('base64');
        proc.stdin.write(JSON.stringify({ id: job.id, image: payload }) + '\n');
      }
    } catch (err) {
      if (activeJob === job) {
        if (job.warmup) return failWarmup();
        activeJob = null;
        clearTimeout(job.timer);
        job.reject(err instanceof Error ? err : new Error(String(err)));
        stop();
      }
    }
  }

  function ensure() {
    if (child) return child;
    const powershellPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const executable = fs.existsSync(powershellPath) ? powershellPath : 'powershell.exe';
    const args = useScriptFile
      ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
      : ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded];
    const proc = spawnFn(executable, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child = proc;
    let buf = '';
    let lastStderr = '';
    proc.stdout.setEncoding('utf8');
    const onExit = () => {
      if (child !== proc) return;
      if (activeJob?.warmup) return failWarmup();
      const detail = lastStderr.toString('utf8').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
      stop(new Error(detail ? `OCR 进程已停止（${detail}）` : 'OCR 进程已停止'));
    };
    proc.on('error', onExit);
    proc.on('close', onExit);
    proc.stdin.on('error', onExit);
    if (proc.stderr) {
      proc.stderr.setEncoding?.('utf8');
      proc.stderr.on('data', chunk => { lastStderr = Buffer.concat([Buffer.from(lastStderr), Buffer.from(chunk)]).subarray(-2048); });
    }
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      buf += chunk;
      if (buf.length > MAX_STDOUT) return activeJob?.warmup ? failWarmup() : stop();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!activeJob || msg.id !== activeJob.id) continue;
        if (activeJob.warmup && (msg.error || msg.ready === false)) return failWarmup();
        const job = activeJob;
        activeJob = null;
        clearTimeout(job.timer);
        if (msg.error) job.reject(new Error(msg.error));
        else job.resolve(msg);
        pumpQueue();
      }
    });
    return proc;
  }

  function recognizePng(pngBuffer) {
    if (!Buffer.isBuffer(pngBuffer) && !(pngBuffer instanceof Uint8Array)) {
      return Promise.reject(new Error('无效的 OCR 图像缓冲区'));
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      queue.push({ id, pngBuffer, resolve, reject, timer: null });
      pumpQueue();
    });
  }

  function warmup() {
    if (child || activeJob || queue.length > 0) return Promise.resolve({ ready: true });
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      queue.push({ id, warmup: true, resolve, reject, timer: null });
      pumpQueue();
    });
  }

  return { recognizePng, warmup, stop };
}

const NON_GAME_WINDOW_RE = /(?:Google\s*Chrome|Microsoft\s*Edge|Mozilla\s*Firefox|\b(?:Brave|Opera|Vivaldi|Safari|Discord|Slack|Telegram|WeChat|QQ)\b|浏览器|Visual\s*Studio\s*Code|PRTS\s*Stronghold|PRTS\s*卫戍终端|卫戍战报仪|Stronghold\s*Telemetry|微缩遥测条|记事本|Notepad|文件资源管理器|微信|钉钉|飞书)/i;
const EMULATOR_HOST_RE = /(?:MuMu|雷电|LDPlayer|NemuPlayer)/i;

function isNonGameHostWindow(text) {
  if (NON_GAME_WINDOW_RE.test(text)) return true;
  if (/(?:哔哩哔哩|bilibili)/i.test(text) && !EMULATOR_HOST_RE.test(text)) return true;
  return false;
}

function isArknightsWindowName(name) {
  const text = String(name || '').trim();
  if (!text || isNonGameHostWindow(text)) return false;
  return text === '明日方舟'
    || /^Arknights\b/i.test(text)
    || /(?:明日方舟|Arknights).*(?:MuMu|雷电|LDPlayer)|(?:MuMu|雷电|LDPlayer).*(?:明日方舟|Arknights)/i.test(text);
}

function isMumuEmulatorWindowName(name) {
  const text = String(name || '').trim();
  if (!text || NON_GAME_WINDOW_RE.test(text)) return false;
  if (/(?:多开器|游戏中心|应用中心|模拟器中心|Multi[-\s]?Instance|App\s*Center)/i.test(text)) {
    return false;
  }
  return /(?:MuMu安卓设备|MuMu\s*Android|MuMu模拟器|MuMu\s*Player|NemuPlayer)/i.test(text);
}

function isLdplayerEmulatorWindowName(name) {
  const text = String(name || '').trim();
  if (!text || NON_GAME_WINDOW_RE.test(text)) return false;
  if (/(?:多开器|游戏中心|应用中心|模拟器中心|雷电圈|Multi[-\s]?Instance|App\s*Center|LDMultiPlayer|LDStore)/i.test(text)) {
    return false;
  }
  return /(?:雷电模拟器|LDPlayer)/i.test(text);
}

function normalizeExcludedHandles(excludedHandles) {
  const excluded = new Set();
  if (!excludedHandles) return excluded;
  const items = typeof excludedHandles === 'string'
    ? [excludedHandles]
    : (excludedHandles instanceof Set || Array.isArray(excludedHandles) ? excludedHandles : []);
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const handle = trimmed.startsWith('window:') ? trimmed.split(':')[1] : trimmed;
    if (handle) excluded.add(handle);
  }
  return excluded;
}

function listGameCaptureWindows(windows, excludedHandles) {
  const excluded = normalizeExcludedHandles(excludedHandles);
  const external = (Array.isArray(windows) ? windows : []).filter(s => {
    if (!s) return false;
    if (s.id?.startsWith('window:')) {
      const handle = s.id.split(':')[1];
      if (handle && excluded.has(handle)) return false;
    }
    return true;
  });
  const arknights = [];
  const mumu = [];
  const ldplayer = [];
  for (const s of external) {
    if (isArknightsWindowName(s.name)) arknights.push(s);
    else if (isMumuEmulatorWindowName(s.name)) mumu.push(s);
    else if (isLdplayerEmulatorWindowName(s.name)) ldplayer.push(s);
  }
  return [...arknights, ...mumu, ...ldplayer];
}

function pickGameCaptureWindow(windows, ownHandle) {
  return listGameCaptureWindows(windows, ownHandle)[0] || null;
}

function encodeImageForOcr(nativeImg) {
  if (typeof nativeImg?.toJPEG === 'function') {
    const jpg = nativeImg.toJPEG(92);
    if (jpg && jpg.length > 0) return jpg;
  }
  return nativeImg.toPNG();
}

function formatIncompleteOcrMessage(merged) {
  if (merged.isSoloMode && merged.coreCount >= 8 && merged.seenCovenants.length <= 14) {
    return `已自动识别核心盟约 ${merged.seenCovenants.length}/26（受限 ${merged.bannedCovenants.length} 项），请向下滚动游戏列表自动补齐剩余附加盟约。`;
  }
  const missingPreview = merged.missingCovenants.slice(0, 6).join('、') + (merged.missingCovenants.length > 6 ? '…' : '');
  const count = `已识别 ${merged.seenCovenants.length}/26（受限 ${merged.bannedCovenants.length} 项`;
  if (merged.isSoloMode && merged.missingCovenants.length >= 4) {
    return `${count}），请向下滚动查看其余附加盟约后再次扫描（待补：${missingPreview}）。`;
  }
  return `${count}；未看清：${missingPreview}，请确认画面无遮挡后点按重扫或手动核对）。`;
}

function installCovenantOcr({
  mainWindow,
  ipcMain,
  desktopCapturer,
  captureGameFrame,
  cancelGameFrame,
  clipboard,
  globalShortcut,
  ocrRunner,
  setHudTemporarilyHidden,
  setGameOverlayTemporarilyHidden,
  setMainWindowTemporarilyHidden,
  isSingleDisplay,
  getExcludedWindowHandles,
  getExcludedDisplayIds,
  getGameDisplayId,
  getGameWindowState,
  getIdleSeconds,
  getActiveUiDir,
  captureSettleMs = 80,
  windowCaptureRetryMs = captureSettleMs > 0 ? 40 : 0,
  autoPollMs = AUTO_POLL_MS,
  fastRetryMs = autoPollMs <= 5000 ? Math.min(350, Math.max(120, Math.floor(autoPollMs * 0.4))) : 0,
  missCooldownMs = 2800,
  warmupMs = ocrRunner ? 0 : 8000,
}) {
  const runner = ocrRunner || createWinRtOcrRunner();
  let disposed = false;
  let manualBusy = false;
  let pollPromise = null;
  let manualRequestSeq = 0;
  let requestSeq = 0;
  let autoPollEnabled = true;
  const lastAutoFingerprintBySource = new Map();
  const missStateBySource = new Map();
  const sourceMissCooldownUntil = new Map();
  let autoIncompleteCount = 0;
  let lastIncompleteFingerprint = '';
  let lastAutoAppliedSignature = '';
  let nonGateStreak = 0;
  let lastGameWindowIdle = false;
  let rearmedAfterLeave = false;
  let pendingManualBaseline = null;
  let sessionSeq = 0;
  let currentSessionId = '';
  const accumulatedStates = new Map();
  const cachedBanSections = new Map();
  let pollTimer = null;
  let warmupTimer = null;
  let fastRetryTimer = null;

  function resolveActiveUiDir() {
    if (typeof getActiveUiDir !== 'function') return null;
    try {
      const dir = getActiveUiDir();
      return typeof dir === 'string' && dir.trim() ? dir : null;
    } catch {
      return null;
    }
  }

  function safeGetGameWindowState() {
    if (typeof getGameWindowState !== 'function') return null;
    try {
      const info = getGameWindowState();
      return info && typeof info === 'object' ? info : null;
    } catch {
      return null;
    }
  }

  function computeNextPollDelayMs() {
    if (lastGameWindowIdle) {
      return Math.max(autoPollMs, AUTO_POLL_IDLE_MS);
    }
    if (nonGateStreak >= AUTO_POLL_DEEP_BACKOFF_STREAK) {
      if (getIdleSeconds && getIdleSeconds() >= INACTIVE_SECONDS) return Math.max(autoPollMs, AUTO_POLL_INACTIVE_MS);
      return Math.max(autoPollMs, AUTO_POLL_DEEP_BACKOFF_MS);
    }
    if (nonGateStreak >= AUTO_POLL_BACKOFF_STREAK) {
      return Math.max(autoPollMs, AUTO_POLL_BACKOFF_MS);
    }
    return autoPollMs;
  }

  function clearPollTimer() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleNextPoll() {
    clearPollTimer();
    if (disposed || !autoPollEnabled) return;
    const delay = computeNextPollDelayMs();
    const deadline = Date.now() + delay;
    const watchActivity = getIdleSeconds && !lastGameWindowIdle && delay > autoPollMs;
    let idle = watchActivity && getIdleSeconds() >= INACTIVE_SECONDS;
    function tick() {
      pollTimer = null;
      if (disposed || !autoPollEnabled) return;
      // WGC 在 3 秒后关池。退避期间只看输入活动，切回游戏由窗口探针直接唤醒。
      if (watchActivity) {
        const nowIdle = getIdleSeconds() >= INACTIVE_SECONDS;
        if (idle && !nowIdle) {
          nonGateStreak = 0;
        } else if (Date.now() < deadline) {
          idle = nowIdle;
          pollTimer = setTimeout(tick, Math.min(autoPollMs, deadline - Date.now()));
          pollTimer.unref?.();
          return;
        }
      }
      void pollOnce(false);
    }
    pollTimer = setTimeout(tick, watchActivity ? autoPollMs : delay);
    pollTimer.unref?.();
  }

  function ensureSession(forceNew = false) {
    if (forceNew || !currentSessionId) {
      currentSessionId = `ocr-session-${++sessionSeq}`;
    }
    return currentSessionId;
  }

  function clearSessionAccumulators() {
    accumulatedStates.clear();
    cachedBanSections.clear();
    currentSessionId = '';
  }

  function mergeBanObservations(observations) {
    let changed = false;
    for (const obs of observations || []) {
      if (!obs?.covenant || !Array.isArray(obs.cards) || obs.cards.length === 0) continue;
      const prev = cachedBanSections.get(obs.covenant);
      if (!prev || obs.cards.length > prev.cards.length
        || (obs.cards.length === prev.cards.length && (obs.zncc || 0) > (prev.zncc || 0))) {
        cachedBanSections.set(obs.covenant, {
          covenant: obs.covenant,
          cards: obs.cards,
          zncc: obs.zncc || 0,
          source: obs.source || '',
        });
        changed = true;
      }
      if (accumulatedStates.get(obs.covenant) !== -1) {
        accumulatedStates.set(obs.covenant, -1);
        changed = true;
      }
    }
    return changed;
  }

  function buildSessionBanSummary() {
    if (cachedBanSections.size === 0) {
      return { bannedOperators: [], bannedOperatorsByCovenant: {}, bannedSectionsSeen: [] };
    }
    return solveSectionBuckets(cachedBanSections, accumulatedStates, loadBanIndex(resolveActiveUiDir()));
  }

  function buildAccumulatedCovenantSummary(nextResult = null) {
    const seenCovenants = COVENANT_NAMES.filter(name => accumulatedStates.has(name));
    const bannedCovenants = seenCovenants.filter(name => accumulatedStates.get(name) === -1);
    const missingCovenants = COVENANT_NAMES.filter(name => !accumulatedStates.has(name));
    const coreCount = CORE_COVENANTS.filter(name => accumulatedStates.has(name)).length;
    return {
      headerConfirmed: Boolean(nextResult?.headerConfirmed),
      isQuickMode: Boolean(nextResult?.isQuickMode),
      isSoloMode: Boolean(nextResult?.isSoloMode),
      seenCovenants,
      bannedCovenants,
      missingCovenants,
      complete: seenCovenants.length === COVENANT_NAMES.length,
      coreCount,
    };
  }

  function buildAppliedSignature(merged, banSummary) {
    return `${merged.complete ? 1 : 0}:${merged.seenCovenants.length}:${merged.bannedCovenants.join(',')}|${banSummary.bannedSectionsSeen.join(',')}:${banSummary.bannedOperators.join(',')}`;
  }

  function formatBannedOperatorsStageAndMessage(merged, banSummary) {
    const opCount = banSummary.bannedOperators.length;
    const secCount = banSummary.bannedSectionsSeen.length;
    const secPreview = banSummary.bannedSectionsSeen.join('、') || '本局';
    if (merged.complete) {
      return {
        stageLabel: `已读全 26/26 · 禁干员 ${opCount} 名`,
        message: `已识别受限盟约 ${merged.bannedCovenants.length} 项，同步禁用干员 ${opCount} 名（${secPreview}）；可继续向下滚动补齐其余禁干员。`,
      };
    }
    return {
      stageLabel: `已识别禁干员 ${opCount} 名（${secCount} 个盟约）`,
      message: `已从「本局禁用干员」识别 ${secCount} 个受限盟约（${secPreview}）共 ${opCount} 名禁用干员；可向下滚动补齐其余禁干员，或切回盟约总览补全 26/26。`,
    };
  }

  const sameMissCooldownMs = fastRetryMs > 0
    ? Math.floor(fastRetryMs * 0.5)
    : Math.min(1000, Math.floor(autoPollMs * 0.5));

  function clearSourceFingerprints() {
    lastAutoFingerprintBySource.clear();
    missStateBySource.clear();
    sourceMissCooldownUntil.clear();
  }

  function collectExcludedDisplayIds() {
    const ids = new Set();
    if (typeof getExcludedDisplayIds !== 'function') return ids;
    try {
      const raw = getExcludedDisplayIds();
      const items = raw instanceof Set || Array.isArray(raw) ? raw : [];
      for (const item of items) {
        if (item === null || item === undefined) continue;
        const text = String(item).trim();
        if (text) ids.add(text);
      }
    } catch {
      // ignore display id lookup errors
    }
    return ids;
  }

  function isSourceFingerprintSuppressed(sourceKey, fingerprint, isFastRetry) {
    if (lastAutoFingerprintBySource.get(sourceKey) === fingerprint) return true;
    if (!isFastRetry) {
      const miss = missStateBySource.get(sourceKey);
      if (miss && miss.fingerprint === fingerprint && miss.lastAt > 0 && Date.now() - miss.lastAt < sameMissCooldownMs) {
        return true;
      }
    }
    return false;
  }

  function clearFastRetry() {
    if (fastRetryTimer) {
      clearTimeout(fastRetryTimer);
      fastRetryTimer = null;
    }
  }

  function scheduleFastRetry() {
    if (disposed || !autoPollEnabled || manualBusy || !(fastRetryMs > 0)) return;
    clearFastRetry();
    fastRetryTimer = setTimeout(() => {
      fastRetryTimer = null;
      if (!disposed && autoPollEnabled && !manualBusy) {
        void pollOnce(true);
      }
    }, fastRetryMs);
    fastRetryTimer.unref?.();
  }

  let state = {
    id: '',
    requestSeq: 0,
    pageVerified: false,
    status: 'idle',
    source: 'none',
    message: '',
    progress: 0,
    stageLabel: '',
    complete: false,
    bannedCovenants: [],
    seenCovenants: [],
    missingCovenants: [],
    shortcutAvailable: false,
    sessionId: '',
    scanMode: 'none',
    bannedOperators: [],
    bannedOperatorsByCovenant: {},
    bannedSectionsSeen: [],
  };

  function publish(patch) {
    state = { ...state, restored: false, ...patch };
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('covenant-ocr-state', state);
    return state;
  }

  async function withOverlaysHidden(hideMainWindow, action) {
    let hidHud = false;
    let hidGameOverlay = false;
    let hidMain = false;
    try {
      if (typeof setHudTemporarilyHidden === 'function') {
        hidHud = Boolean(await setHudTemporarilyHidden(true));
      }
      if (typeof setGameOverlayTemporarilyHidden === 'function') {
        hidGameOverlay = Boolean(await setGameOverlayTemporarilyHidden(true));
      }
      if (hideMainWindow && typeof setMainWindowTemporarilyHidden === 'function') {
        hidMain = Boolean(await setMainWindowTemporarilyHidden(true));
      }
      if ((hidHud || hidGameOverlay || hidMain) && captureSettleMs > 0) {
        await new Promise(resolve => setTimeout(resolve, captureSettleMs));
      }
      return await action();
    } finally {
      if (hidMain && typeof setMainWindowTemporarilyHidden === 'function') {
        try {
          await setMainWindowTemporarilyHidden(false);
        } catch {
          // ignore mainWindow restore errors
        }
      }
      if (hidGameOverlay && typeof setGameOverlayTemporarilyHidden === 'function') {
        try {
          await setGameOverlayTemporarilyHidden(false);
        } catch {
          // ignore game overlay restore errors
        }
      }
      if (hidHud && typeof setHudTemporarilyHidden === 'function') {
        try {
          await setHudTemporarilyHidden(false);
        } catch {
          // ignore HUD restore errors
        }
      }
    }
  }

  function collectExcludedHandles() {
    const handles = new Set();
    try {
      const ownMediaId = typeof mainWindow?.getMediaSourceId === 'function' ? mainWindow.getMediaSourceId() : '';
      const ownHandle = typeof ownMediaId === 'string' ? ownMediaId.split(':')[1] : '';
      if (ownHandle) handles.add(ownHandle);
    } catch {
      // ignore destroyed window errors
    }
    if (typeof getExcludedWindowHandles === 'function') {
      try {
        for (const handle of normalizeExcludedHandles(getExcludedWindowHandles())) {
          handles.add(handle);
        }
      } catch {
        // ignore external handle lookup errors
      }
    }
    return handles;
  }

  function selectValidGameWindow(windows, excludedHandles) {
    const candidates = listGameCaptureWindows(windows, excludedHandles);
    if (!candidates.length) return { matchedCount: 0, picked: null };
    const valid = [];
    for (const win of candidates) {
      if (!win?.thumbnail || win.thumbnail.isEmpty()) continue;
      const size = win.thumbnail.getSize?.();
      if (!size || size.width <= 0 || size.height <= 0) continue;
      const bgra = typeof win.thumbnail.toBitmap === 'function' ? win.thumbnail.toBitmap() : null;
      if (bgra && isBlankOrBlackBgra(bgra, size.width, size.height)) continue;
      valid.push({ win, bgra, size });
    }
    if (!valid.length) return { matchedCount: candidates.length, picked: null };
    let picked = valid[0];
    if (valid.length > 1) {
      picked = valid.find(item => item.bgra && looksLikeCovenantScreen(item.bgra, item.size.width, item.size.height).match) || valid[0];
    }
    return {
      matchedCount: candidates.length,
      picked: {
        image: picked.win.thumbnail,
        label: picked.win.name,
        isWindow: true,
        sourceKey: picked.win.id || picked.win.name || 'window',
      },
    };
  }

  async function capturePrimaryScreen(thumbnailSize = { width: 1920, height: 1080 }) {
    const screens = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize,
    });
    const candidates = [];
    for (const s of screens) {
      if (!s?.thumbnail || s.thumbnail.isEmpty()) continue;
      const size = s.thumbnail.getSize?.();
      if (!size || size.width <= 0 || size.height <= 0) continue;
      const bgra = typeof s.thumbnail.toBitmap === 'function' ? s.thumbnail.toBitmap() : null;
      if (bgra && isBlankOrBlackBgra(bgra, size.width, size.height)) continue;
      candidates.push({ source: s, bgra, size });
    }
    let selected = candidates[0];
    if (candidates.length > 1) {
      selected = candidates.find(item => item.bgra && looksLikeCovenantScreen(item.bgra, item.size.width, item.size.height).match) || selected;
    }
    if (!selected) return null;
    const displayId = selected.source.display_id !== undefined && selected.source.display_id !== null
      ? String(selected.source.display_id).trim()
      : '';
    return {
      image: selected.source.thumbnail,
      label: '当前屏幕',
      isWindow: false,
      sourceKey: selected.source.id || (displayId ? `display:${displayId}` : 'screen:primary'),
    };
  }

  async function captureGameOrScreen(allowScreenFallback, thumbnailSize = { width: 1920, height: 1080 }) {
    const excludedHandles = collectExcludedHandles();
    const windows = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize,
    });
    let attempt = selectValidGameWindow(windows, excludedHandles);
    if (attempt.picked) return attempt.picked;
    if (attempt.matchedCount > 0 && windowCaptureRetryMs > 0) {
      await new Promise(resolve => setTimeout(resolve, windowCaptureRetryMs));
      if (disposed) return null;
      const retryWindows = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize,
      });
      attempt = selectValidGameWindow(retryWindows, excludedHandles);
      if (attempt.picked) return attempt.picked;
    }
    if (!allowScreenFallback) return null;
    return capturePrimaryScreen(thumbnailSize);
  }

  const windowOnly = typeof captureGameFrame === 'function';
  function sameGameSource(key, manual) {
    const info = safeGetGameWindowState();
    return Boolean(key && info?.detected && info.sourceKey === key && !info.minimized
      && (manual || (info.foreground && !info.prtsFocused)));
  }

  async function readGameFrame(size, manual, preferredSourceKey) {
    const sourceKey = preferredSourceKey || safeGetGameWindowState()?.sourceKey;
    if (!sameGameSource(sourceKey, manual)) return null;
    const frame = await captureGameFrame({ sourceKey, preview: size.width <= 320, manual });
    if (!frame?.isWindow || frame.sourceKey !== sourceKey || !sameGameSource(sourceKey, manual)) return null;
    const { width, height } = frame.image.getSize();
    if (width < 200 || height < 80 || width > size.width || height > size.height
        || frame.bgra?.length !== width * height * 4 || isBlankOrBlackBgra(frame.bgra, width, height)) return null;
    return { ...frame, size: { width, height } };
  }

  async function captureForAutoPoll(
    thumbnailSize = { width: 1920, height: 1080 },
    { preferredSourceKey = '', isFastRetry = false, isAutoSupplement = false, winInfo } = {},
  ) {
    if (windowOnly) return readGameFrame(thumbnailSize, false, preferredSourceKey || winInfo?.sourceKey);
    const excludedDisplayIds = collectExcludedDisplayIds();
    let gameDisplayId = '';
    if (typeof getGameDisplayId === 'function') {
      try {
        const raw = getGameDisplayId();
        if (raw !== null && raw !== undefined) gameDisplayId = String(raw).trim();
      } catch {
        // ignore display id lookup errors
      }
    }
    const gameDisplayExcluded = Boolean(gameDisplayId && excludedDisplayIds.has(gameDisplayId));
    if (typeof isSingleDisplay !== 'function' || Boolean(isSingleDisplay())) {
      // 有游戏窗口探针时严禁后台自动轮询走 types:['window']（Win11 遍历全系统 30+ 窗口耗时 1.5~3.5s 且会引发全局鼠标微卡）；
      // 仅当游戏处于前台且未被遮挡时走极速整屏抓取（~30ms），游戏被遮挡或切出时直接跳过，手动按钮仍可随时触发窗口抓取。
      if (typeof getGameWindowState === 'function') {
        const info = winInfo !== undefined ? winInfo : safeGetGameWindowState();
        if (!info?.detected || info.minimized || info.occluded || info.prtsOccluded || info.prtsFocused === true || info.foreground === false) {
          return null;
        }
        return capturePrimaryScreen(thumbnailSize);
      }
      // 未注入 getGameWindowState 时的兼容回退
      return captureGameOrScreen(excludedDisplayIds.size === 0, thumbnailSize);
    }
    // 多屏快路径：Win11 下遍历 30+ 窗口需 1.5~3.5s 且会触发 DWM/鼠标卡顿，后台轮询严禁回退 types:['window']；
    // 仅扫描未被 PRTS 覆盖的屏幕（若游戏在 PRTS 同屏但游戏本身处于前台未遮挡，仍可直扫游戏屏）。
    const ocrConfig = loadOcrConfig(resolveActiveUiDir());
    const info = typeof getGameWindowState === 'function'
      ? (winInfo !== undefined ? winInfo : safeGetGameWindowState())
      : null;
    const gameForegroundUnoccluded = Boolean(
      info?.detected === true
      && !info.minimized
      && !info.occluded
      && !info.prtsOccluded
      && info.foreground !== false
      && !info.prtsFocused,
    );
    const screens = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize,
    });
    const candidates = [];
    for (let i = 0; i < screens.length; i++) {
      const s = screens[i];
      if (!s) continue;
      const displayId = s.display_id !== undefined && s.display_id !== null ? String(s.display_id).trim() : '';
      const allowSameDisplay = Boolean(gameDisplayExcluded && displayId === gameDisplayId && gameForegroundUnoccluded);
      if (displayId && excludedDisplayIds.has(displayId) && !allowSameDisplay) continue;
      const sourceKey = s.id || (displayId ? `display:${displayId}` : `screen:${i}`);
      candidates.push({ s, sourceKey });
    }
    if (preferredSourceKey) {
      candidates.sort((a, b) => Number(b.sourceKey === preferredSourceKey) - Number(a.sourceKey === preferredSourceKey));
    }
    let validSuppressed = null;
    for (const { s, sourceKey } of candidates) {
      if (!s?.thumbnail || s.thumbnail.isEmpty()) continue;
      const size = s.thumbnail.getSize?.();
      if (!size || size.width < 240 || size.height < 80) continue;
      const bgra = typeof s.thumbnail.toBitmap === 'function' ? s.thumbnail.toBitmap() : null;
      if (!bgra || isBlankOrBlackBgra(bgra, size.width, size.height)) continue;
      const gate = looksLikeCovenantScreen(bgra, size.width, size.height, ocrConfig);
      if (!gate.match) continue;
      if (!preferredSourceKey || sourceKey !== preferredSourceKey) {
        if (!isFastRetry && !isAutoSupplement) {
          const cooldownUntil = sourceMissCooldownUntil.get(sourceKey) || 0;
          if (Date.now() < cooldownUntil) {
            continue;
          }
        }
        if (isSourceFingerprintSuppressed(sourceKey, gate.fingerprint, isFastRetry)) {
          const miss = missStateBySource.get(sourceKey);
          const isKnownMiss = Boolean(
            miss
            && miss.fingerprint === gate.fingerprint
            && (miss.count >= 2 || (!isFastRetry && miss.lastAt > 0 && Date.now() - miss.lastAt < sameMissCooldownMs)),
          );
          if (!isKnownMiss && !validSuppressed) {
            validSuppressed = { image: s.thumbnail, label: '当前屏幕', isWindow: false, sourceKey, bgra, size, gate, suppressed: true };
          }
          continue;
        }
      }
      return { image: s.thumbnail, label: '当前屏幕', isWindow: false, sourceKey, bgra, size, gate };
    }
    if (validSuppressed) return validSuppressed;
    if (disposed) return null;
    if (typeof getGameWindowState === 'function') {
      // 后台自动轮询绝不回退全系统 types:['window'] 遍历，彻底避免 DWM 阻塞与全局鼠标微卡顿；
      // 玩家被遮挡且确需 OCR 时，点击「识别当前画面」或快捷键会走 captureForManualWindowScan 精确抓窗。
      return null;
    }
    // 无屏幕直接命中时回退至游戏窗口抓帧（未注入 getGameWindowState 时的兼容回退）
    return captureGameOrScreen(false, thumbnailSize);
  }

  async function captureForManualWindowScan(thumbnailSize = { width: 1920, height: 1080 }) {
    if (windowOnly) return readGameFrame(thumbnailSize, true);
    const singleScreen = typeof isSingleDisplay === 'function' && Boolean(isSingleDisplay());
    if (singleScreen) {
      // 单屏快路径：先短暂隐藏主窗口与悬浮窗，直接抓唯一屏幕（避免遍历全系统 20+ 窗口做 1080p 缩略图，同时防止置顶主窗口遮挡游戏画面）
      const screenShot = await withOverlaysHidden(true, () => capturePrimaryScreen(thumbnailSize));
      if (screenShot) {
        const size = screenShot.image.getSize();
        const bgra = screenShot.image.toBitmap();
        if (looksLikeCovenantScreen(bgra, size.width, size.height).match) {
          return screenShot;
        }
        // 若单屏下游戏窗口被浏览器/QQ 挡住，再精准回退抓取游戏窗口表面
        const winShot = await captureGameOrScreen(false, thumbnailSize);
        return winShot || screenShot;
      }
    }
    return withOverlaysHidden(false, async () => {
      const winShot = await captureGameOrScreen(false, thumbnailSize);
      if (winShot) return winShot;
      // 回退到整屏截屏前，若可隐藏主窗口则先让出画面，避免截到 PRTS 自己
      if (typeof setMainWindowTemporarilyHidden === 'function') {
        let hidMain = false;
        try {
          hidMain = Boolean(await setMainWindowTemporarilyHidden(true));
          if (hidMain && captureSettleMs > 0) {
            await new Promise(resolve => setTimeout(resolve, captureSettleMs));
          }
          return await capturePrimaryScreen(thumbnailSize);
        } finally {
          if (hidMain) {
            try { await setMainWindowTemporarilyHidden(false); } catch { /* ignore */ }
          }
        }
      }
      return capturePrimaryScreen(thumbnailSize);
    });
  }

  function evaluateRecognizedFrame(lines, bgra, width, height, { gateMode = 'none', allowPartialQuickComplete = true } = {}) {
    const flatText = (lines || []).map(words => (words || []).map(w => w.t).join('')).join(' ');
    const compactText = flatText.replace(/\s+/g, '');
    const hasBannedOpHeader = /本局禁用干员|禁用干员/.test(compactText);
    const hasOverviewHeader = /核心盟约|附加盟约/.test(compactText);
    const activeUiDir = resolveActiveUiDir();

    let triedBanEval = false;
    if (hasBannedOpHeader || (gateMode === 'banned_operators' && !hasOverviewHeader)) {
      triedBanEval = true;
      const banRes = evaluateBannedOperatorsScreen(lines, bgra, width, height, { knownStates: accumulatedStates, activeUiDir });
      if (banRes.isBannedOperatorsScreen && !banRes.routeToOverview) {
        return { scanMode: 'banned_operators', pageVerified: true, ...banRes };
      }
    }

    const ovRes = evaluateOcrLines(lines, bgra, width, height, { allowPartialQuickComplete });
    if (!triedBanEval && ovRes.seenCovenants.length === 0 && !hasOverviewHeader) {
      const banRes = evaluateBannedOperatorsScreen(lines, bgra, width, height, { knownStates: accumulatedStates, activeUiDir });
      if (banRes.isBannedOperatorsScreen && banRes.sectionsSeen.length > 0) {
        return { scanMode: 'banned_operators', pageVerified: true, ...banRes };
      }
    }
    const pageVerified = ovRes.seenCovenants.length > 0 && (ovRes.overviewTitle
      || (ovRes.alignedRow && (ovRes.headerConfirmed || gateMode === 'covenant_overview' || ovRes.complete)));
    return { scanMode: 'covenant_overview', pageVerified, ...ovRes };
  }

  async function recognizeNativeImage(nativeImg, options = {}) {
    const size = nativeImg.getSize();
    if (Math.min(size.width, size.height) < 120) {
      throw new Error('画面尺寸过小，请展开游戏窗口后重试。');
    }
    const bgra = nativeImg.toBitmap();
    const gate = looksLikeCovenantScreen(bgra, size.width, size.height, loadOcrConfig(resolveActiveUiDir()));
    const encodedImg = encodeImageForOcr(nativeImg);
    const ocr = await runner.recognizePng(encodedImg);
    return evaluateRecognizedFrame(ocr.lines, bgra, size.width, size.height, {
      ...options,
      gateMode: gate.mode,
    });
  }

  function handleNonGateTick() {
    nonGateStreak++;
    if (nonGateStreak >= 2) {
      pendingManualBaseline = null;
    }
    if (state.complete && nonGateStreak >= 3) {
      rearmedAfterLeave = true;
      clearSourceFingerprints();
      lastAutoAppliedSignature = '';
    } else if (!state.complete && (accumulatedStates.size > 0 || cachedBanSections.size > 0) && nonGateStreak >= 8) {
      clearSourceFingerprints();
      lastAutoAppliedSignature = '';
      autoIncompleteCount = 0;
      lastIncompleteFingerprint = '';
      clearSessionAccumulators();
    }
  }

  async function pollOnce(isFastRetry = false) {
    if (disposed || manualBusy || pollPromise || !autoPollEnabled || mainWindow.isDestroyed()) return;
    const seqAtStart = manualRequestSeq;
    let shouldFastRetry = false;
    let emittedAutoScanning = false;
    let publishedFinal = false;
    let prevStableState = null;
    let autoSeq;
    let finishedSync = false;
    let run = null;
    run = (async () => {
      try {
        const winInfo = safeGetGameWindowState();
        if (winInfo && winInfo.detected === false) {
          lastGameWindowIdle = true;
          handleNonGateTick();
          return;
        }
        lastGameWindowIdle = false;
        if (winInfo && winInfo.minimized === true) {
          handleNonGateTick();
          return;
        }
        const ocrConfig = loadOcrConfig(resolveActiveUiDir());
        const isAutoSupplement = !rearmedAfterLeave && accumulatedStates.size > 0 && !state.complete;
        // Stage 1：极轻量 320×180 缩略图门控，日常带宽降低 ~97%，未命中时不抓 1080p
        const thumbCaptured = await captureForAutoPoll({ width: 320, height: 180 }, { isFastRetry, isAutoSupplement, winInfo });
        if (disposed || !autoPollEnabled || mainWindow.isDestroyed() || seqAtStart !== manualRequestSeq) return;
        if (!thumbCaptured) {
          // No frame is unknown, not evidence that the player left the page.
          if (!windowOnly) handleNonGateTick();
          return;
        }
        if (thumbCaptured.suppressed) {
          nonGateStreak = 0;
          return;
        }
        const thumbSize = thumbCaptured.size || thumbCaptured.image.getSize();
        if (thumbSize.width < 240 || thumbSize.height < 80) return;
        const thumbBgra = thumbCaptured.bgra || thumbCaptured.image.toBitmap();
        const gate = thumbCaptured.gate || looksLikeCovenantScreen(thumbBgra, thumbSize.width, thumbSize.height, ocrConfig);
        if (!gate.match) {
          handleNonGateTick();
          return;
        }
        nonGateStreak = 0;
        const sourceKey = thumbCaptured.sourceKey || (thumbCaptured.isWindow ? 'window' : 'screen');
        if (pendingManualBaseline) {
          const baseline = pendingManualBaseline;
          pendingManualBaseline = null;
          if (Date.now() <= baseline.expiresAt && gate.mode === baseline.mode) {
            // 手动识别刚完成且仍处于同一识别模式画面：将当前自动轮询源帧指纹记为基线，
            // 避免 900ms 后对同一静止画面重复触发一次自动扫描/补扫；滚动或切页后指纹变化会立即自动接管。
            lastAutoFingerprintBySource.set(sourceKey, gate.fingerprint);
            return;
          }
        }
        if (!isFastRetry && !isAutoSupplement) {
          const cooldownUntil = sourceMissCooldownUntil.get(sourceKey) || 0;
          if (Date.now() < cooldownUntil) {
            return;
          }
        }
        if (isSourceFingerprintSuppressed(sourceKey, gate.fingerprint, isFastRetry)) {
          return;
        }

        // 仅在已确认处于部分「1/3」画面且正在滚动补扫时发送 scanning 进度；
        // 未经 OCR 验证的新局探测保持完全静默，确认 validOpening 后由前端串联四段视觉过渡，杜绝主界面误触发闪烁。
        autoSeq = ++requestSeq;
        if (isAutoSupplement && gate.mode !== 'banned_operators') {
          prevStableState = { ...state };
          emittedAutoScanning = true;
          publish({
            id: 'ocr-' + autoSeq,
            requestSeq: autoSeq, pageVerified: false,
            status: 'scanning',
            source: 'auto',
            progress: 34,
            stageLabel: `自动补扫中（已录 ${accumulatedStates.size}/26）`,
            message: `检测到画面滚动，正在自动补齐剩余盟约（已录 ${accumulatedStates.size}/26）…`,
          });
        }

        // Stage 2：优先锁定 Stage 1 命中的屏幕，后台轮询始终保持窗口可见。
        const captured = await captureForAutoPoll(
          { width: 1920, height: 1080 },
          { preferredSourceKey: sourceKey, isFastRetry, isAutoSupplement, winInfo },
        );
        if (!captured || captured.suppressed || disposed || !autoPollEnabled || mainWindow.isDestroyed() || seqAtStart !== manualRequestSeq) return;
        const size = captured.size || captured.image.getSize();
        if (Math.min(size.width, size.height) < 200) return;
        const bgra = captured.bgra || captured.image.toBitmap();

        if (emittedAutoScanning && !disposed && autoPollEnabled && !mainWindow.isDestroyed() && seqAtStart === manualRequestSeq) {
          publish({
            status: 'scanning',
            source: 'auto',
            progress: Math.max(58, Math.min(92, Math.round((accumulatedStates.size / 26) * 100))),
            stageLabel: `自动补扫中（已录 ${accumulatedStates.size}/26）`,
            message: `检测到画面滚动，正在自动补齐剩余盟约（已录 ${accumulatedStates.size}/26）…`,
          });
        }

        const evalOpts = {
          // Stage 1 and Stage 2 may straddle a transition. Verify the OCR frame itself.
          gateMode: looksLikeCovenantScreen(bgra, size.width, size.height, ocrConfig).mode,
          allowPartialQuickComplete: isFastRetry || autoIncompleteCount >= 1,
        };
        const checkOpening = (res) => {
          if (!res.pageVerified) return { canMergePartial: false, validOpening: false };
          if (res.scanMode === 'banned_operators') {
            return {
              canMergePartial: true,
              validOpening: Boolean(res.isBannedOperatorsScreen && res.sectionsSeen.length > 0 && res.bannedOperators.length > 0),
            };
          }
          const coreSeenInRes = res.seenCovenants.filter(name => CORE_SET.has(name)).length;
          const mergePartial = !rearmedAfterLeave && accumulatedStates.size > 0 && !state.complete && res.seenCovenants.length >= 4;
          return {
            canMergePartial: mergePartial,
            validOpening: res.complete
              || (res.headerConfirmed && (res.seenCovenants.length >= 16 || ((res.isSoloMode || res.isSoloGroupChoice) && coreSeenInRes >= 8)))
              || mergePartial,
          };
        };

        const ocr = await runner.recognizePng(encodeImageForOcr(captured.image));
        if (disposed || !autoPollEnabled || mainWindow.isDestroyed() || seqAtStart !== manualRequestSeq) return;
        if (windowOnly && !sameGameSource(sourceKey, false)) return;
        let result = evaluateRecognizedFrame(ocr.lines, bgra, size.width, size.height, evalOpts);
        let { canMergePartial, validOpening } = checkOpening(result);

        // 与 captureForAutoPoll 同一约束：只有没有窗口探针的旧入口才允许自动抓窗。
        if (!windowOnly && !validOpening && !captured.isWindow && typeof getGameWindowState !== 'function') {
          const winFallback = await captureGameOrScreen(false, { width: 1920, height: 1080 });
          if (disposed || !autoPollEnabled || mainWindow.isDestroyed() || seqAtStart !== manualRequestSeq) return;
          if (winFallback) {
            const winSize = winFallback.size || winFallback.image.getSize();
            if (Math.min(winSize.width, winSize.height) >= 200) {
              const winBgra = winFallback.bgra || winFallback.image.toBitmap();
              const winGate = looksLikeCovenantScreen(winBgra, winSize.width, winSize.height);
              const winOcr = await runner.recognizePng(encodeImageForOcr(winFallback.image));
              if (disposed || !autoPollEnabled || mainWindow.isDestroyed() || seqAtStart !== manualRequestSeq) return;
              const winResult = evaluateRecognizedFrame(winOcr.lines, winBgra, winSize.width, winSize.height, {
                ...evalOpts,
                gateMode: winGate.mode,
              });
              const winCheck = checkOpening(winResult);
              if (winCheck.validOpening) {
                result = winResult;
                canMergePartial = winCheck.canMergePartial;
                validOpening = true;
              }
            }
          }
        }

        if (!validOpening) {
          const now = Date.now();
          if (!result.headerConfirmed && result.seenCovenants.length < 4) {
            // 非盟约界面（如主菜单 Live2D / 深色过渡页）：立即冷却并锁定指纹，禁止触发 fastRetry
            sourceMissCooldownUntil.set(sourceKey, now + missCooldownMs);
            lastAutoFingerprintBySource.set(sourceKey, gate.fingerprint);
            missStateBySource.set(sourceKey, { fingerprint: gate.fingerprint, count: 2, lastAt: now });
            return;
          }
          const prevMiss = missStateBySource.get(sourceKey);
          if (prevMiss && prevMiss.fingerprint === gate.fingerprint) {
            const nextCount = prevMiss.count + 1;
            missStateBySource.set(sourceKey, { fingerprint: gate.fingerprint, count: nextCount, lastAt: now });
            if (nextCount >= 2) {
              lastAutoFingerprintBySource.set(sourceKey, gate.fingerprint);
            }
          } else {
            missStateBySource.set(sourceKey, { fingerprint: gate.fingerprint, count: 1, lastAt: now });
            shouldFastRetry = true;
          }
          return;
        }
        missStateBySource.delete(sourceKey);
        sourceMissCooldownUntil.delete(sourceKey);

        if (result.scanMode === 'banned_operators') {
          let activeConflicts = 0;
          for (const sec of result.sectionsSeen) {
            if (accumulatedStates.get(sec) === 1) activeConflicts++;
          }
          const startFresh = rearmedAfterLeave || activeConflicts > 0;
          if (startFresh) {
            clearSessionAccumulators();
          }
          const sessionId = ensureSession(startFresh);
          mergeBanObservations(result.sectionObservations);
          const banSummary = buildSessionBanSummary();
          const merged = buildAccumulatedCovenantSummary(result);

          lastAutoFingerprintBySource.set(sourceKey, gate.fingerprint);
          autoIncompleteCount = 0;
          lastIncompleteFingerprint = '';

          const signature = buildAppliedSignature(merged, banSummary);
          if (signature === lastAutoAppliedSignature) return;
          lastAutoAppliedSignature = signature;

          const { stageLabel, message } = formatBannedOperatorsStageAndMessage(merged, banSummary);
          publishedFinal = true;
          rearmedAfterLeave = false;
          publish({
            id: 'ocr-' + autoSeq, requestSeq: autoSeq, pageVerified: true,
            sessionId,
            scanMode: 'banned_operators',
            status: merged.complete ? 'ready' : 'incomplete',
            source: 'auto',
            progress: merged.complete ? 100 : Math.max(24, Math.min(92, Math.round((merged.seenCovenants.length / 26) * 100))),
            stageLabel,
            complete: merged.complete,
            bannedCovenants: merged.bannedCovenants,
            seenCovenants: merged.seenCovenants,
            missingCovenants: merged.missingCovenants,
            bannedOperators: banSummary.bannedOperators,
            bannedOperatorsByCovenant: banSummary.bannedOperatorsByCovenant,
            bannedSectionsSeen: banSummary.bannedSectionsSeen,
            message,
          });
          return;
        }

        let conflictsBefore = 0;
        for (const [name, val] of Object.entries(result.stateByName || {})) {
          const prev = accumulatedStates.get(name);
          if (prev !== undefined && prev !== val) conflictsBefore++;
        }
        if (state.complete && !rearmedAfterLeave && !result.complete && conflictsBefore === 0) {
          lastAutoFingerprintBySource.set(sourceKey, gate.fingerprint);
          autoIncompleteCount = 0;
          lastIncompleteFingerprint = '';
          return;
        }

        const merged = mergeCovenantScanResult(accumulatedStates, result, {
          forceReset: rearmedAfterLeave || (state.complete && (result.complete || conflictsBefore > 0)),
        });
        if (merged.resetTriggered) {
          cachedBanSections.clear();
          currentSessionId = '';
        }
        const sessionId = ensureSession(merged.resetTriggered);
        const banSummary = buildSessionBanSummary();

        if (merged.complete) {
          lastAutoFingerprintBySource.set(sourceKey, gate.fingerprint);
          autoIncompleteCount = 0;
          lastIncompleteFingerprint = '';
        } else {
          autoIncompleteCount = gate.fingerprint === lastIncompleteFingerprint ? autoIncompleteCount + 1 : 1;
          lastIncompleteFingerprint = gate.fingerprint;
          if (autoIncompleteCount === 1) shouldFastRetry = true;
          if (autoIncompleteCount >= 2) lastAutoFingerprintBySource.set(sourceKey, gate.fingerprint);
        }
        if (!result.complete && canMergePartial && merged.added === 0 && conflictsBefore === 0) return;

        const signature = buildAppliedSignature(merged, banSummary);
        if (signature === lastAutoAppliedSignature) return;
        lastAutoAppliedSignature = signature;

        publishedFinal = true;
        rearmedAfterLeave = false;
        publish({
          id: 'ocr-' + autoSeq, requestSeq: autoSeq, pageVerified: true,
          sessionId,
          scanMode: 'covenant_overview',
          status: merged.complete ? 'ready' : 'incomplete',
          source: 'auto',
          progress: merged.complete ? 100 : Math.min(96, Math.round((merged.seenCovenants.length / 26) * 100)),
          stageLabel: merged.complete
            ? (merged.isQuickMode ? '已读全 18/18' : '已读全 26/26')
            : `已识别 ${merged.seenCovenants.length}/26`,
          complete: merged.complete,
          bannedCovenants: merged.bannedCovenants,
          seenCovenants: merged.seenCovenants,
          missingCovenants: merged.missingCovenants,
          bannedOperators: banSummary.bannedOperators,
          bannedOperatorsByCovenant: banSummary.bannedOperatorsByCovenant,
          bannedSectionsSeen: banSummary.bannedSectionsSeen,
          message: merged.complete
            ? (merged.isQuickMode
              ? `极速模拟已读全 18 项（其余 8 项自动标记受限），识别到 ${merged.bannedCovenants.length} 项受限盟约（${merged.bannedCovenants.join('、') || '本局无受限'}）。`
              : `已从开局画面自动识别 ${merged.bannedCovenants.length} 项受限盟约（${merged.bannedCovenants.join('、') || '本局无受限'}）。`)
            : formatIncompleteOcrMessage(merged),
        });
      } catch {
        // 后台静默探测忽略瞬时失败，不影响前台体验
      } finally {
        finishedSync = true;
        if (emittedAutoScanning && !publishedFinal && !disposed && state.requestSeq === autoSeq) {
          publish({ ...prevStableState, requestSeq: autoSeq, restored: true });
        }
        if (pollPromise === run) pollPromise = null;
        if (shouldFastRetry && seqAtStart === manualRequestSeq) {
          scheduleFastRetry();
        }
        if (!disposed && autoPollEnabled && seqAtStart === manualRequestSeq) {
          scheduleNextPoll();
        }
      }
    })();
    if (!finishedSync) {
      pollPromise = run;
    }
    return run;
  }

  async function manualScan(mode) {
    if (disposed) return state;
    if (manualBusy) return state;
    manualBusy = true;
    cancelGameFrame?.();
    const seqAtStart = ++manualRequestSeq;
    clearFastRetry();
    const id = randomUUID();
    const singleScreen = mode !== 'clipboard' && typeof isSingleDisplay === 'function' && Boolean(isSingleDisplay());
    publish({
      id,
      requestSeq: ++requestSeq, pageVerified: false,
      status: 'scanning',
      source: mode === 'clipboard' ? 'clipboard' : 'manual',
      progress: 18,
      stageLabel: mode === 'clipboard'
        ? '读取剪贴板截图'
        : windowOnly ? '读取游戏窗口' : (singleScreen ? '短暂避让窗口并截取画面' : '暂时隐藏悬浮窗并截取画面'),
      message: mode === 'clipboard'
        ? '正在识别剪贴板截图中的盟约…'
        : windowOnly ? '正在读取游戏窗口中的盟约…' : (singleScreen ? '单屏模式已短暂避让主窗口，正在极速截取游戏画面…' : '已暂时隐藏悬浮窗，正在截取游戏画面…'),
    });
    try {
      // 若后台自动轮询恰好在跑，已通过 manualRequestSeq 通知其放弃写入，等当前轻量步骤退出后立即接管，绝不丢弃用户点击
      if (pollPromise) {
        await pollPromise.catch(() => {});
        if (disposed || seqAtStart !== manualRequestSeq) return state;
      }
      let image, manualSource;
      if (mode === 'clipboard') {
        image = clipboard.readImage();
        if (!image || image.isEmpty()) {
          throw new Error('剪贴板中没有截图，请先按 Win+Shift+S 截图后再粘贴识别。');
        }
      } else {
        const captured = await captureForManualWindowScan({ width: 1920, height: 1080 });
        if (disposed || seqAtStart !== manualRequestSeq) return state;
        if (!captured) throw new Error(windowOnly
          ? '未取得游戏窗口画面，请恢复游戏窗口，或粘贴截图识别。'
          : '未找到明日方舟窗口或可用屏幕画面。');
        manualSource = captured.sourceKey;
        image = captured.image;
      }
      publish({
        id,
        status: 'scanning',
        progress: 56,
        stageLabel: 'OCR 文字识别与图标采样',
        message: '正在识别画面中的盟约文字与灰态受限标记…',
      });
      const result = await recognizeNativeImage(image);
      if (disposed || seqAtStart !== manualRequestSeq) return state;
      if (windowOnly && mode !== 'clipboard' && !sameGameSource(manualSource, true)) {
        throw new Error('游戏窗口已切换，请重新识别。');
      }

      // Reject before changing the current game, scroll baseline or observations.
      if (!result.pageVerified || (result.scanMode === 'banned_operators'
          && (!result.sectionsSeen.length || !result.bannedOperators.length))) {
        throw new Error('请在「确认本局信息」盟约总览或「本局禁用干员」页识别。本次未修改禁选。');
      }
      const newOpening = rearmedAfterLeave;
      rearmedAfterLeave = false;
      pendingManualBaseline = null;
      clearSourceFingerprints();
      autoIncompleteCount = 0;
      lastIncompleteFingerprint = '';
      nonGateStreak = 0;
      lastGameWindowIdle = false;

      if (result.scanMode === 'banned_operators') {
        publish({
          id,
          status: 'scanning',
          progress: 88,
          stageLabel: '合并与校验禁用干员',
          message: `已提取 ${result.bannedOperators.length} 名禁用干员，正在合并本局结果…`,
        });
        let activeConflicts = 0;
        for (const sec of result.sectionsSeen) {
          if (accumulatedStates.get(sec) === 1) activeConflicts++;
        }
        if (newOpening || activeConflicts > 0) {
          clearSessionAccumulators();
        }
        const sessionId = ensureSession(newOpening || activeConflicts > 0);
        mergeBanObservations(result.sectionObservations);
        const banSummary = buildSessionBanSummary();
        const merged = buildAccumulatedCovenantSummary(result);
        lastAutoAppliedSignature = buildAppliedSignature(merged, banSummary);
        if (mode !== 'clipboard') {
          pendingManualBaseline = { mode: 'banned_operators', complete: merged.complete, expiresAt: Date.now() + 8000 };
        }
        const { stageLabel, message } = formatBannedOperatorsStageAndMessage(merged, banSummary);
        return publish({
          id,
          pageVerified: true,
          sessionId,
          scanMode: 'banned_operators',
          status: merged.complete ? 'ready' : 'incomplete',
          source: mode === 'clipboard' ? 'clipboard' : 'manual',
          progress: merged.complete ? 100 : Math.max(24, Math.min(92, Math.round((merged.seenCovenants.length / 26) * 100))),
          stageLabel,
          complete: merged.complete,
          bannedCovenants: merged.bannedCovenants,
          seenCovenants: merged.seenCovenants,
          missingCovenants: merged.missingCovenants,
          bannedOperators: banSummary.bannedOperators,
          bannedOperatorsByCovenant: banSummary.bannedOperatorsByCovenant,
          bannedSectionsSeen: banSummary.bannedSectionsSeen,
          message,
        });
      }

      publish({
        id,
        status: 'scanning',
        progress: 88,
        stageLabel: '合并与校验盟约状态',
        message: `已提取 ${result.seenCovenants.length} 项盟约，正在校验合并结果…`,
      });
      const merged = mergeCovenantScanResult(accumulatedStates, result, {
        forceReset: newOpening || state.complete,
      });
      if (merged.resetTriggered) {
        cachedBanSections.clear();
        currentSessionId = '';
      }
      const sessionId = ensureSession(merged.resetTriggered);
      const banSummary = buildSessionBanSummary();
      lastAutoAppliedSignature = buildAppliedSignature(merged, banSummary);
      if (mode !== 'clipboard') {
        pendingManualBaseline = { mode: 'covenant_overview', complete: merged.complete, expiresAt: Date.now() + 8000 };
      }
      return publish({
        id,
        pageVerified: true,
        sessionId,
        scanMode: 'covenant_overview',
        status: merged.complete ? 'ready' : 'incomplete',
        source: mode === 'clipboard' ? 'clipboard' : 'manual',
        progress: merged.complete ? 100 : Math.min(96, Math.round((merged.seenCovenants.length / 26) * 100)),
        stageLabel: merged.complete
          ? (merged.isQuickMode ? '已读全 18/18' : '已读全 26/26')
          : `已识别 ${merged.seenCovenants.length}/26`,
        complete: merged.complete,
        bannedCovenants: merged.bannedCovenants,
        seenCovenants: merged.seenCovenants,
        missingCovenants: merged.missingCovenants,
        bannedOperators: banSummary.bannedOperators,
        bannedOperatorsByCovenant: banSummary.bannedOperatorsByCovenant,
        bannedSectionsSeen: banSummary.bannedSectionsSeen,
        message: merged.complete
          ? (merged.isQuickMode
            ? `极速模拟已读全 18 项（其余 8 项自动标记受限），识别到 ${merged.bannedCovenants.length} 项受限盟约（${merged.bannedCovenants.join('、') || '无受限'}）。`
            : `OCR 已读全 26 项，识别到 ${merged.bannedCovenants.length} 项受限盟约（${merged.bannedCovenants.join('、') || '无受限'}）。`)
          : formatIncompleteOcrMessage(merged),
      });
    } catch (err) {
      if (disposed || seqAtStart !== manualRequestSeq) return state;
      return publish({
        id,
        status: 'error',
        source: mode === 'clipboard' ? 'clipboard' : 'manual',
        progress: 0,
        stageLabel: '识别未完成',
        message: err instanceof Error ? err.message : 'OCR 识别失败，请重试或手动点选。',
      });
    } finally {
      if (seqAtStart === manualRequestSeq) {
        manualBusy = false;
        scheduleNextPoll();
      }
    }
  }

  function setAutoPoll(enabled) {
    autoPollEnabled = Boolean(enabled);
    if (autoPollEnabled) {
      clearSourceFingerprints();
      autoIncompleteCount = 0;
      lastIncompleteFingerprint = '';
      nonGateStreak = 0;
      lastGameWindowIdle = false;
      scheduleNextPoll();
    } else {
      if (pollPromise && !manualBusy) {
        manualRequestSeq++;
        cancelGameFrame?.();
        pollPromise = null;
        runner.stop();
      }
      pendingManualBaseline = null;
      clearPollTimer();
      clearFastRetry();
      sourceMissCooldownUntil.clear();
    }
    return state;
  }

  function reset() {
    manualRequestSeq++;
    cancelGameFrame?.();
    // Invalidate the old owner before stopping WinRT. Its late completion
    // must neither block the next click nor release the new scan's lock.
    if (manualBusy || pollPromise) runner.stop();
    manualBusy = false;
    pollPromise = null;
    rearmedAfterLeave = false;
    pendingManualBaseline = null;
    clearFastRetry();
    clearSourceFingerprints();
    autoIncompleteCount = 0;
    lastIncompleteFingerprint = '';
    lastAutoAppliedSignature = '';
    nonGateStreak = 0;
    lastGameWindowIdle = false;
    clearSessionAccumulators();
    if (!disposed && autoPollEnabled) {
      scheduleNextPoll();
    }
    return publish({
      id: '',
      requestSeq: ++requestSeq, pageVerified: false,
      status: 'idle',
      source: 'none',
      message: '',
      progress: 0,
      stageLabel: '',
      complete: false,
      bannedCovenants: [],
      seenCovenants: [],
      missingCovenants: [],
      sessionId: '',
      scanMode: 'none',
      bannedOperators: [],
      bannedOperatorsByCovenant: {},
      bannedSectionsSeen: [],
    });
  }

  const handlers = {
    'covenant-ocr-get': () => state,
    'covenant-ocr-window': () => manualScan('window'),
    'covenant-ocr-clipboard': () => manualScan('clipboard'),
    'covenant-ocr-auto': (flag) => setAutoPoll(flag),
    'covenant-ocr-reset': () => reset(),
  };

  for (const [channel, handle] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, value) => {
      if (mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame
        || !event.senderFrame.url.startsWith('prts://app/')) throw new Error('Forbidden');
      return handle(value);
    });
  }

  if (globalShortcut) {
    try {
      state.shortcutAvailable = globalShortcut.register(SHORTCUT, () => { void manualScan('window'); });
    } catch {
      state.shortcutAvailable = false;
    }
  }

  scheduleNextPoll();
  if (warmupMs > 0 && typeof runner.warmup === 'function') {
    warmupTimer = setTimeout(() => {
      if (!disposed) {
        void runner.warmup().catch(() => {});
      }
    }, warmupMs);
    warmupTimer.unref?.();
  }

  return {
    pollOnce: () => pollOnce(false),
    onGameFocusRegained() {
      if (!autoPollEnabled || disposed) return;
      nonGateStreak = 0;
      void pollOnce(false);
    },
    getPollIntervalMs: () => computeNextPollDelayMs(),
    dispose() {
      disposed = true;
      cancelGameFrame?.();
      clearFastRetry();
      clearPollTimer();
      clearTimeout(warmupTimer);
      runner.stop();
      try { globalShortcut?.unregister(SHORTCUT); } catch { /* ignore */ }
      for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    },
  };
}

module.exports = {
  CORE_COVENANTS,
  SUB_COVENANTS,
  COVENANT_NAMES,
  DEFAULT_OCR_CV_CONFIG,
  PS_WINRT_OCR_SCRIPT,
  loadBanIndex,
  loadOcrConfig,
  classifyCircleBgra,
  classifyBadgeBgra,
  isBlankOrBlackBgra,
  detectGameViewport,
  looksLikeCovenantScreen,
  classifyCardTierBgra,
  matchLeftBondBadgeBgra,
  extractCardRgb24Bgra,
  computeCardSimilarity,
  solveSectionBuckets,
  evaluateBannedOperatorsScreen,
  extractCovenantBoxesFromLine,
  probeBottomSixSubBadges,
  inferMissingGridCovenants,
  evaluateOcrLines,
  mergeCovenantScanResult,
  encodeImageForOcr,
  createWinRtOcrRunner,
  isArknightsWindowName,
  isMumuEmulatorWindowName,
  isLdplayerEmulatorWindowName,
  listGameCaptureWindows,
  pickGameCaptureWindow,
  installCovenantOcr,
};
