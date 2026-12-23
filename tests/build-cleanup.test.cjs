const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const {
  configureWindowsBuildCacheEnv,
  cleanupStaleNsisTempDirs,
  cleanupWindowsBuildIntermediates,
} = require('../scripts/package-windows.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

function createSandbox(t, prefix = 'prts-build-cleanup-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('configureWindowsBuildCacheEnv creates cache directories for unset and blank overrides', (t) => {
  const defaultCacheBase = createSandbox(t);
  const env = { ELECTRON_BUILDER_CACHE: '  ' };
  const expected = {
    ELECTRON_CACHE: path.join(defaultCacheBase, 'electron'),
    ELECTRON_BUILDER_CACHE: path.join(defaultCacheBase, 'electron-builder'),
  };
  assert.deepEqual(configureWindowsBuildCacheEnv(env, { defaultCacheBase }), { applied: expected });
  assert.deepEqual(env, expected);
  for (const directory of Object.values(expected)) assert.ok(fs.statSync(directory).isDirectory());
});

test('configureWindowsBuildCacheEnv preserves explicit cache paths', (t) => {
  const defaultCacheBase = createSandbox(t);
  const overrides = { ELECTRON_CACHE: 'custom electron', ELECTRON_BUILDER_CACHE: 'custom builder' };
  const env = { ...overrides };
  assert.deepEqual(configureWindowsBuildCacheEnv(env, { defaultCacheBase }), { applied: {} });
  assert.deepEqual(env, overrides);
  assert.deepEqual(fs.readdirSync(defaultCacheBase), []);
});

test('configureWindowsBuildCacheEnv leaves the environment alone when the base is missing', (t) => {
  const defaultCacheBase = path.join(createSandbox(t), 'missing');
  const env = { ELECTRON_CACHE: ' ' };
  assert.deepEqual(configureWindowsBuildCacheEnv(env, { defaultCacheBase }), { applied: {} });
  assert.deepEqual(env, { ELECTRON_CACHE: ' ' });
  assert.equal(fs.existsSync(defaultCacheBase), false);
});

function writeSandboxFile(root, relPath, content = 'placeholder') {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
  return fullPath;
}

test('cleanupStaleNsisTempDirs removes only stale nsis-startup-* dirs and keeps fresh & protected dirs', (t) => {
  const sandbox = createSandbox(t, 'prts-nsis-cleanup-');
  const nowMs = Date.now();

  const oldDir = path.join(sandbox, 'nsis-startup-old');
  const freshDir = path.join(sandbox, 'nsis-startup-fresh');
  writeSandboxFile(sandbox, 'nsis-startup-old/stub.txt', 'old');
  writeSandboxFile(sandbox, 'nsis-startup-fresh/stub.txt', 'fresh');

  const secretFile = writeSandboxFile(sandbox, 'secrets/hot-update-ed25519.pem', 'key');
  const workerFile = writeSandboxFile(sandbox, 'windows-worker/runtime/PRTS-Worker.exe', 'exe');
  const androidFile = writeSandboxFile(sandbox, 'android/ocr-libs/a.jar', 'jar');

  const twoHoursAgo = new Date(nowMs - 2 * 60 * 60 * 1000);
  const fiveMinutesAgo = new Date(nowMs - 5 * 60 * 1000);
  fs.utimesSync(oldDir, twoHoursAgo, twoHoursAgo);
  fs.utimesSync(freshDir, fiveMinutesAgo, fiveMinutesAgo);

  const removed = cleanupStaleNsisTempDirs(sandbox, { nowMs });

  assert.deepEqual(removed, [oldDir]);
  assert.equal(fs.existsSync(oldDir), false);
  assert.equal(fs.existsSync(freshDir), true);
  assert.equal(fs.existsSync(secretFile), true);
  assert.equal(fs.existsSync(workerFile), true);
  assert.equal(fs.existsSync(androidFile), true);
});

test('cleanupWindowsBuildIntermediates deletes intermediates and preserves exe and sha256', (t) => {
  const sandbox = createSandbox(t, 'prts-win-intermediates-');

  const unpackedDll = writeSandboxFile(sandbox, 'win-unpacked/foo.dll', 'dll');
  const debugYml = writeSandboxFile(sandbox, 'builder-debug.yml', 'debug: true');
  const nsis7z = writeSandboxFile(sandbox, 'prts-stronghold-3.0.0-x64.nsis.7z', '7z');
  const blockmap = writeSandboxFile(sandbox, 'PRTS-Stronghold-Full-3.0.0-Win64.exe.blockmap', 'map');
  const exePath = writeSandboxFile(sandbox, 'PRTS-Stronghold-Full-3.0.0-Win64.exe', 'mz-binary');
  const shaPath = writeSandboxFile(sandbox, 'PRTS-Stronghold-Full-3.0.0-Win64.exe.sha256', 'deadbeef  PRTS-Stronghold-Full-3.0.0-Win64.exe\n');

  const removed = cleanupWindowsBuildIntermediates(sandbox, 'prts-stronghold', '3.0.0');

  assert.equal(fs.existsSync(unpackedDll), false);
  assert.equal(fs.existsSync(path.join(sandbox, 'win-unpacked')), false);
  assert.equal(fs.existsSync(debugYml), false);
  assert.equal(fs.existsSync(nsis7z), false);
  assert.equal(fs.existsSync(blockmap), false);
  assert.equal(removed.length, 4);

  assert.equal(fs.existsSync(exePath), true);
  assert.equal(fs.existsSync(shaPath), true);
  assert.equal(fs.readFileSync(exePath, 'utf8'), 'mz-binary');
});

test('clean-workspace.ps1 supports DryRun and cleans only whitelisted temp artifacts while preserving protected paths', (t) => {
  const sandbox = createSandbox(t, 'prts-clean-work-');
  const cleanScript = path.join(REPO_ROOT, 'scripts', 'clean-workspace.ps1');

  const removableTargets = [
    { rel: 'android/build-stronghold-20261201-120000', file: 'android/build-stronghold-20261201-120000/classes.jar' },
    { rel: 'hot-patches', file: 'hot-patches/p1/a.zip' },
    { rel: 'nsis-startup-abc', file: 'nsis-startup-abc/portable.nsi' },
    { rel: 'e2e-test', file: 'e2e-test/result.json' },
    { rel: 'verify-host', file: 'verify-host/check.txt' },
    { rel: 'verify-a.log', file: 'verify-a.log' },
    { rel: 'workshop-tmp', file: 'workshop-tmp/draft.json' },
    { rel: 'windows-3.0.0', file: 'windows-3.0.0/temp.bin' },
    { rel: 'windows-ocr', file: 'windows-ocr/cache.dat' },
    { rel: 'windows-worker/pyinstaller', file: 'windows-worker/pyinstaller/work.toc' },
    { rel: 'windows-telemetry/pyinstaller', file: 'windows-telemetry/pyinstaller/work.toc' },
  ];

  const protectedFiles = [
    'secrets/hot-update-ed25519.pem',
    'android/ocr-libs/a.jar',
    'android/web-stronghold/index.html',
    'android/web-telemetry/index.html',
    'windows-worker/venv/python.exe',
    'windows-worker/runtime/PRTS-Worker.exe',
    'windows-worker/PRTS-Worker.spec',
    'windows-telemetry/runtime/Telemetry-Worker.exe',
    'windows-telemetry/Telemetry-Worker.spec',
  ];

  for (const item of removableTargets) {
    writeSandboxFile(sandbox, item.file, 'x'.repeat(2048));
  }
  for (const rel of protectedFiles) {
    writeSandboxFile(sandbox, rel, 'protected');
  }

  const dryRun = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cleanScript, '-WorkRoot', sandbox, '-DryRun'],
    { encoding: 'utf8' },
  );
  assert.equal(dryRun.error, undefined, dryRun.error?.message);
  assert.equal(dryRun.status, 0, `DryRun failed:\n${dryRun.stdout}\n${dryRun.stderr}`);
  assert.match(dryRun.stdout, /\[DRY-RUN\]/);

  for (const item of removableTargets) {
    assert.equal(fs.existsSync(path.join(sandbox, item.file)), true, `DryRun should preserve ${item.file}`);
  }
  for (const rel of protectedFiles) {
    assert.equal(fs.existsSync(path.join(sandbox, rel)), true, `DryRun should preserve protected ${rel}`);
  }

  const realRun = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cleanScript, '-WorkRoot', sandbox],
    { encoding: 'utf8' },
  );
  assert.equal(realRun.error, undefined, realRun.error?.message);
  assert.equal(realRun.status, 0, `Cleanup failed:\n${realRun.stdout}\n${realRun.stderr}`);
  assert.match(realRun.stdout, /\[CLEANED\]/);

  for (const item of removableTargets) {
    assert.equal(fs.existsSync(path.join(sandbox, item.rel)), false, `Cleanup should remove ${item.rel}`);
  }
  for (const rel of protectedFiles) {
    assert.equal(fs.existsSync(path.join(sandbox, rel)), true, `Cleanup must preserve protected ${rel}`);
  }

  const secondRun = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cleanScript, '-WorkRoot', sandbox],
    { encoding: 'utf8' },
  );
  assert.equal(secondRun.error, undefined, secondRun.error?.message);
  assert.equal(secondRun.status, 0, `Second run on clean sandbox failed:\n${secondRun.stdout}\n${secondRun.stderr}`);
});

test('Android build fails before invoking tools when the original signing files are missing or empty', (t) => {
  const sandbox = createSandbox(t, 'prts-signing-');
  const script = path.join(REPO_ROOT, 'scripts', 'build-android.ps1');
  const run = (product, expected) => {
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Product', product,
      '-SdkRoot', path.join(sandbox, 'absent-sdk'),
    ], { env: { ...process.env, LOCALAPPDATA: sandbox }, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
  };
  for (const product of ['stronghold', 'telemetry']) {
    const { signing } = require(`../products/${product}/product.json`).android;
    const root = path.join(sandbox, signing.dir);
    run(product, /keystore/);
    assert.equal(fs.existsSync(root), false);
    writeSandboxFile(root, signing.file, '');
    run(product, /keystore/);
    writeSandboxFile(root, signing.file, 'fixture');
    run(product, /缺少签名凭据/);
    assert.deepEqual(fs.readdirSync(root), [signing.file]);
    writeSandboxFile(root, signing.passwordFile, '  ');
    run(product, /签名凭据为空/);
    writeSandboxFile(root, signing.passwordFile, 'fixture');
    run(product, /absent-sdk/);
    assert.equal(fs.readFileSync(path.join(root, signing.file), 'utf8'), 'fixture');
  }
});

test('PowerShell AST parser validates modified and added ps1 scripts with zero syntax errors', () => {
  const scripts = [
    path.join(REPO_ROOT, 'scripts', 'build-android.ps1'),
    path.join(REPO_ROOT, 'scripts', 'build-android-netdiag.ps1'),
    path.join(REPO_ROOT, 'scripts', 'build-windows-worker.ps1'),
    path.join(REPO_ROOT, 'scripts', 'clean-workspace.ps1'),
  ];

  const psCommand = [
    "$ErrorActionPreference = 'Stop'",
    '$files = $env:PRTS_PS_AST_FILES -split [IO.Path]::PathSeparator',
    'foreach ($file in $files) {',
    '  $tokens = $null',
    '  $errors = $null',
    '  $ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)',
    '  if ($errors -and $errors.Count -gt 0) {',
    '    $details = ($errors | ForEach-Object { "$($_.Extent.StartLineNumber):$($_.Extent.StartColumnNumber) $($_.Message)" }) -join "; "',
    '    throw "PowerShell syntax error in ${file}: $details"',
    '  }',
    '  if ([IO.Path]::GetFileName($file) -in "build-android.ps1", "build-android-netdiag.ps1") {',
    '    $param = $ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq "SdkRoot" }',
    '    if (!$param.DefaultValue) { throw "Missing SdkRoot default in $file" }',
    '    $default = [scriptblock]::Create($param.DefaultValue.Extent.Text)',
    '    $env:LOCALAPPDATA = "C:\\test-local"',
    '    foreach ($case in @(@("sdk root", "android home", "sdk root"), @(" ", "android home", "android home"), @($null, " ", "C:\\test-local\\Android\\Sdk"))) {',
    '      $env:ANDROID_SDK_ROOT, $env:ANDROID_HOME = $case[0], $case[1]',
    '      $actual = & $default',
    '      if ($actual -cne $case[2]) { throw "SdkRoot in ${file}: expected $($case[2]), got $actual" }',
    '    }',
    '  }',
    '  Write-Output "$file => OK"',
    '}',
  ].join('\n');

  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCommand],
    {
      encoding: 'utf8',
      env: { ...process.env, PRTS_PS_AST_FILES: scripts.join(path.delimiter) },
    },
  );

  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `PowerShell AST check failed:\n${result.stdout}\n${result.stderr}`);
  for (const script of scripts) {
    assert.ok(result.stdout.includes(`${script} => OK`), `Expected OK output for ${script}`);
  }
});

test('plaza web portal decouples heavy data-encyclopedia and data-opref from initial entry and modulepreload', () => {
  const vitePlazaConfig = fs.readFileSync(path.join(REPO_ROOT, 'vite.plaza.config.ts'), 'utf8');
  assert.match(vitePlazaConfig, /modulePreload\s*:/);
  assert.match(vitePlazaConfig, /data-opref-/);
  assert.match(vitePlazaConfig, /data-encyclopedia-/);

  const plazaAppSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'plaza', 'PlazaApp.tsx'), 'utf8');
  const plazaHomeSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'plaza', 'plazaHomeSections.tsx'), 'utf8');
  const compFavSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'desktop', 'compFavorites.ts'), 'utf8');
  assert.doesNotMatch(plazaAppSrc, /^import\s+(?!type\b)[^;]*from\s+['"]\.\.\/data\/pactEncyclopedia['"]/m);
  assert.doesNotMatch(plazaAppSrc, /^import\s+(?!type\b)[^;]*from\s+['"]\.\.\/data\/seasonCatalog['"]/m);
  assert.doesNotMatch(plazaAppSrc, /^import\s+(?!type\b)[^;]*from\s+['"]\.\.\/desktop\/lineupWorkshopModel['"]/m);
  assert.doesNotMatch(plazaAppSrc, /^import\s+(?!type\b)[^;]*from\s+['"]\.\.\/shared\/plazaSyncStore['"]/m);
  assert.doesNotMatch(plazaHomeSrc, /^import\s+(?!type\b)[^;]*from\s+['"]\.\.\/data\/pactEncyclopedia['"]/m);
  assert.doesNotMatch(compFavSrc, /^import\s+(?!type\b)[^;]*from\s+['"]\.\.\/data\/seasonCatalog['"]/m);

  const distHtmlPath = path.join(REPO_ROOT, 'dist-plaza', 'index.html');
  if (fs.existsSync(distHtmlPath)) {
    const distHtml = fs.readFileSync(distHtmlPath, 'utf8');
    assert.doesNotMatch(distHtml, /data-encyclopedia/i);
    assert.doesNotMatch(distHtml, /data-opref/i);
    const entryMatch = /src="\/assets\/(plaza-[^"]+\.js)"/.exec(distHtml);
    assert.ok(entryMatch, 'dist-plaza/index.html should reference entry plaza-*.js');
    const entryCode = fs.readFileSync(path.join(REPO_ROOT, 'dist-plaza', 'assets', entryMatch[1]), 'utf8');
    const topImports = [...entryCode.matchAll(/import\s*\{[^}]*\}\s*from\s*["']([^"']+)["']/g)].map(m => m[1]);
    for (const dep of topImports) {
      assert.doesNotMatch(dep, /data-encyclopedia-/i, `entry chunk statically imports ${dep}`);
      assert.doesNotMatch(dep, /data-opref-/i, `entry chunk statically imports ${dep}`);
    }
  }
});
