// 只读开发检查。运行时与打包过程不依赖 Git，也不自动更新基线。
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const BASE = 'dc747ebf227e80b312420315165554715786ab8b';
const android = name => 'android/src/com/prts/stronghold/mobile/' + name + '.java';
const core = [
  'electron/native/window-capture.cpp', 'electron/window-frames.cs', 'electron/window-frames.cjs',
  'electron/game-overlay.cjs', 'src/desktop/shopOverlayGeometry.ts', 'src/desktop/framePointFit.ts',
  ...['AndroidOverlayGeometry', 'OverlayFrameState', 'OverlayFrameVisibility', 'OverlayOcclusion',
    'OverlayCalibrationState', 'OverlayPointPick', 'OverlayTextures', 'OverlayVisibilityController',
    'OverlayVisibilityRules', 'PrtsOcclusionAccessibilityService'].map(android),
  'public/catalog/pc-overlay-rules.json', 'public/catalog/android-overlay-rules.json',
  'public/catalog/overlay-textures.json',
];
// 这些文件还承担 UI、协议和偏好等工作，提示复核调用关系，不冻结整份文件。
const integrations = [
  android('OverlayService'), android('BattleCaptureState'), android('SessionBridge'),
  'electron/covenant-ocr.cjs', 'electron/hud-overlay.cjs', 'src/desktop/GameOverlayApp.tsx',
  'src/desktop/useShopOverlayController.ts', 'src/desktop/shopTargetStore.ts',
  'src/desktop/battleBanSync.ts', 'src/desktop/banSyncEvidence.ts',
  'src/desktop/FramePointPicker.tsx', 'src/desktop/framePickerEdit.ts', 'src/mobile/androidHudPrefs.ts',
];

function inspect(cwd, base = BASE, env = process.env) {
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const files = [...core, ...integrations];
  const tracked = new Set(git('ls-tree', '-r', '--name-only', '-z', base, '--', ...files).split('\0'));
  const absent = files.filter(file => !tracked.has(file));
  if (absent.length) throw new Error('基线缺少文件 ' + absent.join(', '));
  const diff = (...args) => git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z',
    ...args, base, '--', ...files).split('\0');
  // 暂存了改动又在工作区还原时，仍要报告下一次提交将写入的内容。
  const changed = new Set([...diff(), ...diff('--cached')]);
  return { core: core.filter(f => changed.has(f)), review: integrations.filter(f => changed.has(f)) };
}

if (require.main === module) {
  const reportOnly = process.argv.includes('--report');
  try {
    const result = inspect(path.resolve(__dirname, '..'));
    console.log('描框基线 ' + BASE.slice(0, 7) + '　核心差异 ' + result.core.length + '　关联文件差异 ' + result.review.length);
    for (const file of result.core) console.warn('  核心改动  ' + file);
    for (const file of result.review) console.warn('  复核调用  ' + file);
    if (result.core.length || result.review.length) console.warn('请核对描框核心与关联调用差异后再提交（详见 CONTRIBUTING.md）。');
    if (result.core.length && !reportOnly) process.exitCode = 1;
  } catch (error) {
    console.warn('描框基线未核验。请检查 Git 和基线提交是否可用，浅克隆需补齐历史。', error.message);
    if (!reportOnly) process.exitCode = 2;
  }
}

module.exports = { inspect, core, integrations, BASE };
