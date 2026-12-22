// 青逝痕 Tenkinoko 制作
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const ROOT_DIR = import.meta.dirname;
const STRONGHOLD_MANIFEST = JSON.parse(
  fs.readFileSync(path.resolve(ROOT_DIR, 'products/stronghold/product.json'), 'utf8'),
);

const WEBP_ASSET_RE = /\/assets\/(avatars|battlefields|aistudio|strategies)\/([^"'`)\s\\]+?)\.png\b/gi;
const HIGH_GROUND_BRANCH_RE = /^(速射手|秘术师|驭械术师|护佑者|行医|炮手|凝滞师|本源术师|链愈师|猎手|扩散术师|散射手|投掷手|炼金师|战术家|攻城手|群愈师|链术师|神射手|阵法术师|守望者|削弱者|回环射手|巫役|中坚术师|疗养师|医师|重射手|吟游者)$/;

function buildSlimOperatorReferenceMetaSource(): string {
  const raw = JSON.parse(
    fs.readFileSync(path.resolve(ROOT_DIR, 'src/data/operatorReference.json'), 'utf8'),
  ) as {
    date: string;
    strategies: unknown[];
    abilities: Record<string, { skills?: { name: string }[]; trait?: string[] }>;
  };
  const catalogMeta: Record<string, { skillNames: string[]; elevation: 'ground' | 'high' | 'both' }> = {};
  for (const [name, ability] of Object.entries(raw.abilities || {})) {
    const trait = (ability?.trait || []).join(' ');
    let elevation: 'ground' | 'high' | 'both' = 'ground';
    if (/全部位|可以放置于远程位/.test(trait)) {
      elevation = 'both';
    } else {
      const branch = trait.match(/描述\s+(\S+)/)?.[1] ?? '';
      if (HIGH_GROUND_BRANCH_RE.test(branch)) elevation = 'high';
    }
    catalogMeta[name] = {
      skillNames: (ability?.skills || []).map(s => s.name),
      elevation,
    };
  }
  return [
    'const HIGH_GROUND_BRANCH_RE = /^(速射手|秘术师|驭械术师|护佑者|行医|炮手|凝滞师|本源术师|链愈师|猎手|扩散术师|散射手|投掷手|炼金师|战术家|攻城手|群愈师|链术师|神射手|阵法术师|守望者|削弱者|回环射手|巫役|中坚术师|疗养师|医师|重射手|吟游者)$/;',
    'export function computeOperatorElevation(trait) {',
    "  if (/全部位|可以放置于远程位/.test(trait)) return 'both';",
    "  const branch = trait.match(/描述\\s+(\\S+)/)?.[1] ?? '';",
    "  return HIGH_GROUND_BRANCH_RE.test(branch) ? 'high' : 'ground';",
    '}',
    `export const REFERENCE_DATE = ${JSON.stringify(raw.date)};`,
    `export const REFERENCE_STRATEGIES = ${JSON.stringify(raw.strategies)};`,
    `export const OPERATOR_CATALOG_META = ${JSON.stringify(catalogMeta)};`,
    'export function strategiesFor(text) {',
    "  let remaining = text.replace(/[（(][^）)]*[）)]/g, '');",
    '  return [...REFERENCE_STRATEGIES].sort((a, b) => b.name.length - a.name.length).filter(strategy => {',
    '    if (!remaining.includes(strategy.name)) return false;',
    "    remaining = remaining.replaceAll(strategy.name, '');",
    '    return true;',
    '  });',
    '}',
  ].join('\n');
}

function buildSlimTacticalDataSource(): string {
  const raw = JSON.parse(
    fs.readFileSync(path.resolve(ROOT_DIR, 'src/data/pactEncyclopediaData.json'), 'utf8'),
  ) as {
    operators: { name: string; bonds: string[]; charId?: string; tier?: number; isHidden?: boolean }[];
    weapons: { name: string; giveBond?: string | null }[];
  };
  const slimOps = (raw.operators || []).map(op => ({
    name: op.name,
    bonds: op.bonds,
    ...(op.charId ? { charId: op.charId } : {}),
    ...(typeof op.tier === 'number' ? { tier: op.tier } : {}),
    ...(op.isHidden ? { isHidden: true } : {}),
  }));
  const slimWeapons = (raw.weapons || []).map(w => ({
    name: w.name,
    ...(w.giveBond ? { giveBond: w.giveBond } : {}),
  }));
  return `const PACT_OPERATORS = ${JSON.stringify(slimOps)} as const;\nconst PACT_WEAPONS = ${JSON.stringify(slimWeapons)} as const;`;
}

function mirrorChyanPlazaBrand() {
  const config = STRONGHOLD_MANIFEST.mirrorchyan;
  const target = config?.plaza?.url?.trim() || config?.projectUrl?.trim();
  if (!config || !target) return undefined;
  const websiteUrl = config.websiteUrl || 'https://mirrorchyan.com';
  const source = config.plaza?.source || '';
  const url = new URL(target, websiteUrl);
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  if (source && !url.searchParams.has('source')) url.searchParams.set('source', source);
  return { url: url.href, websiteUrl, source };
}

function plazaPagesPlugin(): Plugin {
  const iconSource = path.resolve(ROOT_DIR, 'products/stronghold/public', STRONGHOLD_MANIFEST.faviconFile);
  const equipSprite = path.resolve(ROOT_DIR, 'src/plaza/assets/equipPortraits.webp');
  const outDir = path.resolve(ROOT_DIR, 'dist-plaza');
  const convertScript = path.resolve(ROOT_DIR, 'scripts/convert-plaza-webp.py');

  return {
    name: 'prts-plaza-pages',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/');
      // 0. Replace full 641 KB operatorReference.json dependency in initial plaza entry with ~19 KB pre-extracted metadata
      if (normalized.endsWith('/src/data/operatorReferenceMeta.ts')) {
        return buildSlimOperatorReferenceMetaSource();
      }
      // 0b. Strip full 211 KB pactEncyclopediaData.json / officialBattlefields.json from plaza entry card/ban helpers
      if (normalized.endsWith('/src/utils/tacticalLogic.ts')) {
        return code.replace(
          /import\s*\{\s*PACT_OPERATORS(?:\s*,\s*PACT_WEAPONS)?\s*\}\s*from\s*'\.\.\/data\/pactEncyclopedia';/,
          buildSlimTacticalDataSource(),
        );
      }
      // 广场复用多个目录的样式，须从每个 CSS 模块重新定位整条雪碧图路径。
      if (/\.css(?:\?|$)/.test(normalized) && code.includes('equipPortraits.png')) {
        const relative = path.relative(path.dirname(normalized.split('?')[0]), equipSprite).replace(/\\/g, '/');
        return code.replace(/(url\(\s*["']?)(?:[^"'():?#]*\/)?equipPortraits\.png(?=[?#"')\s])/g, `$1${relative}`);
      }
      return null;
    },
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk' && item.code.includes('/assets/')) {
          item.code = item.code.replace(WEBP_ASSET_RE, '/assets/$1/$2.webp');
        } else if (item.type === 'asset' && typeof item.source === 'string' && item.source.includes('/assets/')) {
          item.source = item.source.replace(WEBP_ASSET_RE, '/assets/$1/$2.webp');
        }
      }
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        // Recover automatically when cached HTML references a superseded hashed entry chunk after a deploy.
        const watchdog = `<script>(function(){var done=false;function freshUrl(){var u=new URL(location.href);u.searchParams.set('_r',String(Date.now()));return u.toString();}window.__prtsReloadFresh=function(){location.replace(freshUrl());};function showFallback(){if(window.__PRTS_PLAZA_ENTRY_OK__)return;var el=document.getElementById('root');if(!el){document.addEventListener('DOMContentLoaded',showFallback,{once:true});return;}var root=document.documentElement;root.classList.remove('prts-booting');delete root.dataset.bootMode;el.innerHTML='<div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;background:var(--wp-boot-bg,#06081a);color:var(--wp-boot-fg,#eef3ff);font-family:MiSans VF,MiSans,Segoe UI,PingFang SC,system-ui,sans-serif"><strong style="font-size:16px">页面资源已更新或加载超时</strong><p style="margin:0;font-size:13px;opacity:.76;max-width:360px">当前标签页缓存的旧脚本已失效，点击下方按钮立即刷新获取最新版本。</p><button type="button" onclick="window.__prtsReloadFresh&&window.__prtsReloadFresh()" style="padding:8px 18px;border:1px solid var(--wp-boot-accent,#1cf2ff);background:transparent;color:var(--wp-boot-accent,#1cf2ff);border-radius:2px;font-weight:700;cursor:pointer">刷新加载最新版</button></div>';}window.__prtsEntryFail=function(){if(done||window.__PRTS_PLAZA_ENTRY_OK__)return;done=true;try{var k='prts-plaza-entry-r';var last=Number(sessionStorage.getItem(k)||'0');var now=Date.now();if(!last||now-last>15000){sessionStorage.setItem(k,String(now));location.replace(freshUrl());return;}}catch(e){}showFallback();};window.setTimeout(function(){if(!window.__PRTS_PLAZA_ENTRY_OK__)window.__prtsEntryFail();},6500);})();</script>`;
        return html.replace(
          /<script\s+type="module"([^>]*?\ssrc="\/assets\/[^"]+?\.js"[^>]*)><\/script>/i,
          `${watchdog}\n    <script type="module"$1 onerror="window.__prtsEntryFail&&window.__prtsEntryFail()"></script>`,
        );
      },
    },
    writeBundle() {
      // Promote plaza.html -> index.html for Cloudflare Workers Static Assets root serving
      const plazaHtml = path.join(outDir, 'plaza.html');
      const indexHtml = path.join(outDir, 'index.html');
      if (fs.existsSync(plazaHtml)) {
        fs.renameSync(plazaHtml, indexHtml);
      }
      if (fs.existsSync(iconSource)) {
        fs.copyFileSync(iconSource, path.join(outDir, STRONGHOLD_MANIFEST.faviconFile));
      }
      const htmlCacheControl = 'Cache-Control: public, max-age=0, s-maxage=300, stale-while-revalidate=600';
      const htmlRoutes = ['/', '/index.html', '/plaza', '/meta', '/workshop', '/wiki', '/board', '/companion', '/comp/*', '/docs.html', '/docs', '/docs/*'];
      fs.writeFileSync(
        path.join(outDir, '_headers'),
        `${htmlRoutes.map(route => `${route}\n  ${htmlCacheControl}`).join('\n')}\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n`,
        'utf8',
      );

      // Strip desktop-only heavy audio/BGM while keeping lazy-loaded MiSans unicode-range slices
      const allowedPublicDirs = new Set(['avatars', 'bonds', 'strategies', 'battlefields', 'aistudio', 'fonts', 'docs']);
      const assetsDir = path.join(outDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        const docsDir = path.join(assetsDir, 'docs');
        if (fs.existsSync(docsDir)) {
          for (const file of fs.readdirSync(docsDir, { recursive: true, withFileTypes: true })) {
            if (file.isFile() && !file.name.endsWith('.webp')) {
              throw new Error(`手册只允许 WebP 截图，视频请使用 B 站链接：${file.name}`);
            }
          }
        }
        for (const entry of fs.readdirSync(assetsDir, { withFileTypes: true })) {
          if (entry.isDirectory() && !allowedPublicDirs.has(entry.name)) {
            fs.rmSync(path.join(assetsDir, entry.name), { recursive: true, force: true });
          }
        }
      }

      // Batch-convert static PNG images in dist-plaza/assets to WebP (~80-90% size reduction)
      if (fs.existsSync(convertScript) && fs.existsSync(assetsDir)) {
        let res = spawnSync('python', [convertScript, assetsDir], { stdio: 'inherit' });
        if (res.error || res.status === 9009) {
          res = spawnSync('py', [convertScript, assetsDir], { stdio: 'inherit' });
        }
        if (res.status !== 0) {
          throw new Error(`convert-plaza-webp.py failed with exit code ${res.status}`);
        }
      }
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss(), plazaPagesPlugin()],
  define: {
    __PLAZA_WEBP__: JSON.stringify(true),
    __PRODUCT_MODE__: JSON.stringify('full'),
    __PRODUCT_BRAND__: JSON.stringify({
      id: STRONGHOLD_MANIFEST.id,
      mode: STRONGHOLD_MANIFEST.mode,
      name: STRONGHOLD_MANIFEST.name,
      shortName: STRONGHOLD_MANIFEST.shortName,
      codename: STRONGHOLD_MANIFEST.codename,
      windowTitle: 'PRTS Stronghold · 卫戍协议阵容广场',
      faviconFile: STRONGHOLD_MANIFEST.faviconFile,
      defaultAlwaysOnTop: false,
      reportBrand: STRONGHOLD_MANIFEST.reportBrand,
      mirrorchyanPlaza: mirrorChyanPlazaBrand(),
    }),
  },
  resolve: {
    alias: {
      '@': path.resolve(ROOT_DIR, '.'),
    },
  },
  build: {
    outDir: 'dist-plaza',
    emptyOutDir: true,
    modulePreload: {
      resolveDependencies: (_file, deps) =>
        deps.filter(dep => !dep.includes('data-opref-') && !dep.includes('data-encyclopedia-')),
    },
    rollupOptions: {
      input: {
        plaza: path.resolve(ROOT_DIR, 'plaza.html'),
        docs: path.resolve(ROOT_DIR, 'docs.html'),
      },
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/node_modules/react/') || norm.includes('/node_modules/react-dom/')) {
            return 'vendor-react';
          }
          if (norm.includes('/node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          if (norm.includes('/src/data/operatorReference.json')) {
            return 'data-opref';
          }
          if (norm.includes('/src/data/pactEncyclopediaData.json') || norm.includes('/src/data/officialBattlefields.json')) {
            return 'data-encyclopedia';
          }
          if (norm.includes('/src/data/strongholdData.ts')) {
            return 'data-comps';
          }
          return undefined;
        },
      },
    },
  },
});
