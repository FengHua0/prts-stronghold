// 青逝痕 Tenkinoko 制作
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {defineConfig, type Plugin} from 'vite';

interface MirrorChyanPlatform {
  rid: string;
  os: string;
  arch: string;
  channel: string;
  userAgent: string;
  source: string;
}

interface ProductManifest {
  updates?: {
    enabled: boolean;
    reason?: string;
  };
  mirrorchyan?: {
    websiteUrl: string;
    projectUrl: string;
    desktop: MirrorChyanPlatform;
    android: MirrorChyanPlatform;
    plaza: { source: string; url: string };
  };
  id: 'stronghold' | 'telemetry';
  mode: 'full' | 'telemetry';
  name: string;
  shortName: string;
  codename: string;
  windowTitle: string;
  startupHeading: string;
  description: string;
  faviconFile: string;
  reportBrand: {
    name: string;
    title: string;
    footer: string;
    exportPrefix: string;
    mobileAlbum: string;
    mobileHeaderTitle: string;
    diagnosticsTitle: string;
  };
  desktop: {
    appId: string;
    productName: string;
    artifactName: string;
    outputDirTemplate: string;
    useIsolatedUserData: boolean;
    useTray: boolean;
    defaultAlwaysOnTop: boolean;
    width: number;
    height: number;
    minWidth: number;
    minHeight: number;
    workerKind: 'full' | 'report-only';
    workerName: string;
    workerRuntimeDir: string;
    splashTitle: string;
    splashAccent: string;
    builtinMinUiByNative?: Record<string, string>;
  };
  android?: {
    builtinMinUiByNative?: Record<string, string>;
  };
  publicAssetDirs: {
    desktop: string[];
    android: string[];
  };
}

const ROOT_DIR = import.meta.dirname;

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

function loadProduct(rawId: string | undefined): ProductManifest {
  const id = (rawId || 'stronghold').trim();
  if (id !== 'stronghold' && id !== 'telemetry') {
    throw new Error(`Unsupported PRTS_PRODUCT="${id}". Expected "stronghold" or "telemetry".`);
  }
  const file = path.resolve(ROOT_DIR, 'products', id, 'product.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ProductManifest;
}

function productFlavorPlugin(product: ProductManifest, mode: string): Plugin {
  const iconSource = path.resolve(ROOT_DIR, 'products', product.id, 'public', product.faviconFile);
  let outDir = path.resolve(ROOT_DIR, 'dist');

  return {
    name: 'prts-product-flavor',
    enforce: 'pre',
    transform(_code, id) {
      if (id.replace(/\\/g, '/').endsWith('/src/data/operatorReferenceMeta.ts')) {
        return buildSlimOperatorReferenceMetaSource();
      }
    },
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml(html) {
      const isLite = product.mode === 'telemetry';
      return html
        .replaceAll('__PRODUCT_TITLE__', product.windowTitle)
        .replaceAll('__PRODUCT_DESCRIPTION__', product.description)
        .replaceAll('__PRODUCT_STARTUP_HEADING__', product.startupHeading)
        .replaceAll('__PRODUCT_PROTOCOL_LINE__', isLite ? 'STRONGHOLD PROTOCOL // LITE' : 'STRONGHOLD PROTOCOL // TERMINAL')
        .replaceAll('__PRODUCT_FAVICON__', product.faviconFile);
    },
    configureServer(server) {
      const route = `/${product.faviconFile}`;
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (cleanUrl === route && fs.existsSync(iconSource)) {
          res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
          fs.createReadStream(iconSource).pipe(res);
          return;
        }
        next();
      });
    },
    writeBundle() {
      const catalogDir = path.join(outDir, 'catalog');
      fs.mkdirSync(catalogDir, {recursive: true});
      fs.copyFileSync(path.join(ROOT_DIR, 'electron/prts_battle_core/stronghold_catalog.json'),
        path.join(catalogDir, 'stronghold_catalog.json'));
      fs.copyFileSync(path.join(ROOT_DIR, 'electron/prts_battle_core/enemy_power.json'),
        path.join(catalogDir, 'enemy_power.json'));
      fs.copyFileSync(path.join(ROOT_DIR, 'src/shared/flyingEnemies.json'),
        path.join(catalogDir, 'flying_enemies.json'));
      fs.copyFileSync(path.join(ROOT_DIR, 'src/data/operatorReference.json'),
        path.join(catalogDir, 'operator_reference.json'));
      if (fs.existsSync(iconSource)) {
        fs.copyFileSync(iconSource, path.join(outDir, product.faviconFile));
      }
      // Write a slim runtime manifest for packaged Electron main process.
      const builtIndexPath = path.join(outDir, 'index.html');
      const builtinBuildId = fs.existsSync(builtIndexPath)
        ? crypto.createHash('sha256').update(fs.readFileSync(builtIndexPath)).digest('hex').slice(0, 16)
        : undefined;
      fs.writeFileSync(
        path.join(outDir, 'product.json'),
        JSON.stringify(
          {
            id: product.id,
            mode: product.mode,
            name: product.name,
            shortName: product.shortName,
            codename: product.codename,
            windowTitle: product.windowTitle,
            faviconFile: product.faviconFile,
            reportBrand: product.reportBrand,
            desktop: product.desktop,
            ...(product.updates ? { updates: product.updates } : {}),
            ...(product.updates?.enabled !== false && product.mirrorchyan ? { mirrorchyan: product.mirrorchyan } : {}),
            ...(product.android?.builtinMinUiByNative
              ? { android: { builtinMinUiByNative: product.android.builtinMinUiByNative } }
              : {}),
            ...(builtinBuildId ? { builtinBuildId } : {}),
          },
          null,
          2,
        ),
        'utf8',
      );
      // Strip guide assets that are unused in pure telemetry builds.
      const target = mode === 'android' ? 'android' : 'desktop';
      const allowedAssets = new Set(product.publicAssetDirs[target]);
      const assetsDir = path.join(outDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        for (const entry of fs.readdirSync(assetsDir, {withFileTypes: true})) {
          if (entry.isDirectory() && !allowedAssets.has(entry.name)) {
            fs.rmSync(path.join(assetsDir, entry.name), {recursive: true, force: true});
          }
        }
      }
    },
  };
}

export default defineConfig(({mode}) => {
  const product = loadProduct(process.env.PRTS_PRODUCT);
  const brand = {
    id: product.id,
    mode: product.mode,
    name: product.name,
    shortName: product.shortName,
    codename: product.codename,
    windowTitle: product.windowTitle,
    faviconFile: product.faviconFile,
    defaultAlwaysOnTop: product.desktop.defaultAlwaysOnTop,
    reportBrand: product.reportBrand,
  };
  return {
    base: './',
    plugins: [react(), tailwindcss(), productFlavorPlugin(product, mode)],
    define: {
      __PRODUCT_MODE__: JSON.stringify(product.mode),
      __PRODUCT_BRAND__: JSON.stringify(brand),
    },
    resolve: {
      alias: {
        '@': path.resolve(ROOT_DIR, '.'),
      },
    },
    build: {
      ...(mode === 'android' ? { target: 'chrome86' } : {}),
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'data-opref', test: /[\\/]src[\\/]data[\\/]operatorReference\.json$/ },
            ],
          },
        },
      },
      modulePreload: {
        resolveDependencies: (_file, deps) => deps.filter(dep => !dep.includes('data-opref-')),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
