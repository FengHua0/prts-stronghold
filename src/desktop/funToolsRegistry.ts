// 青逝痕 Tenkinoko 制作
import { createElement, lazy, type ComponentType } from 'react';
import { Calculator, HardDrive, Radio } from 'lucide-react';
import type { TacticalRadioController } from './tacticalRadio';

export type FunToolPlatform = 'desktop' | 'mobile' | 'web';
export type FunToolCapability = 'electron-storage' | 'web-audio' | 'indexeddb' | 'canvas';

export interface FunToolProps {
  active: boolean;
  radio: TacticalRadioController;
  reportError: (error: unknown) => void;
}

export interface FunToolDefinition {
  id: string;
  name: string;
  icon: ComponentType<{ size?: number; className?: string }>;
  order: number;
  description: string;
  enabled: boolean;
  platforms: readonly FunToolPlatform[];
  requiredCapabilities?: readonly FunToolCapability[];
  minShellVersion?: string;
  keepAliveInBackground?: boolean;
  entry: ComponentType<FunToolProps> & { retryLoad?: () => void };
}

export interface FunToolEnvironment {
  platform: FunToolPlatform;
  nativeVersion?: string | null;
  capabilities: readonly FunToolCapability[];
}

// React.lazy 缓存失败的 Promise，重试时只重建当前工具的入口。
export function lazyFunTool(load: () => Promise<{ default: ComponentType<FunToolProps> }>) {
  let Entry = lazy(load);
  return Object.assign(
    function LazyFunTool(props: FunToolProps) { return createElement(Entry, props); },
    { retryLoad: () => { Entry = lazy(load); } },
  );
}

export const FUN_TOOLS: readonly FunToolDefinition[] = [
  {
    id: 'radio', name: '战术电台 · 动态 BGM', icon: Radio, order: 10,
    description: '按对局阶段切换背景音乐，配置关键事件提示音与干员专属曲。',
    enabled: true, platforms: ['desktop', 'web'], keepAliveInBackground: true,
    entry: lazyFunTool(() => import('./TacticalRadioPanel')),
  },
  {
    id: 'storage', name: '存储迁移 · C 盘清理', icon: HardDrive, order: 20,
    description: '查看数据目录，迁移本地数据或清理缓存。',
    enabled: true, platforms: ['desktop', 'web'], requiredCapabilities: ['electron-storage'],
    entry: lazyFunTool(() => import('./StorageManagerPanel').then(m => ({ default: m.StorageManagerPanel }))),
  },
  {
    id: 'calculators', name: '叠层 · 阿戈尔计算器', icon: Calculator, order: 30,
    description: '编排站位与转职装备，推演盟约叠层和阿戈尔吞噬链。',
    enabled: true, platforms: ['desktop'], keepAliveInBackground: false,
    entry: lazyFunTool(() => import('./funCalc/FunCalculatorsPanel')),
  },
];

const capabilityNames: Record<FunToolCapability, string> = {
  'electron-storage': '存储迁移与 C 盘清理接口',
  'web-audio': 'Web Audio',
  indexeddb: 'IndexedDB',
  canvas: 'Canvas 2D',
};

export function detectFunToolEnvironment(): FunToolEnvironment {
  const capabilities: FunToolCapability[] = [];
  if (typeof window === 'undefined') return { platform: 'web', capabilities };
  const storage = window.electronAPI?.storage;
  if (storage && [storage.getOverview, storage.chooseRoot, storage.migrateRoot, storage.openDir,
    storage.clearCache, storage.cleanCDriveResidues].every(method => typeof method === 'function')) {
    capabilities.push('electron-storage');
  }
  if (typeof window.AudioContext === 'function') capabilities.push('web-audio');
  try {
    if (typeof window.indexedDB?.open === 'function') capabilities.push('indexeddb');
  } catch { /* 隐私模式下读取属性本身就可能被拒绝。 */ }
  if (typeof window.CanvasRenderingContext2D === 'function') capabilities.push('canvas');
  const platform = window.electronAPI || window.location.protocol === 'prts:' ? 'desktop'
    : window.PRTSUpdate ? 'mobile' : 'web';
  return { platform, capabilities };
}

// nativeVersion 只接受原生三段数字，不能拿 UI 补丁号 -pN 代替底壳版本。
function meetsShellVersion(current: string | null | undefined, minimum: string) {
  const pattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (typeof current !== 'string' || !pattern.test(current) || !pattern.test(minimum)) return false;
  const left = current.split('.');
  const right = minimum.split('.');
  for (let i = 0; i < 3; i++) {
    if (left[i].length !== right[i].length) return left[i].length > right[i].length;
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return true;
}

export function resolveFunTools(registry: readonly FunToolDefinition[], env: FunToolEnvironment) {
  const seen = new Set<string>();
  return registry.filter(tool => {
    if (!tool.enabled || !tool.platforms.includes(env.platform) || !tool.id || seen.has(tool.id)) return false;
    seen.add(tool.id);
    return true;
  }).sort((a, b) => a.order - b.order).map(tool => {
    const missing = tool.requiredCapabilities?.filter(key => !env.capabilities.includes(key)) ?? [];
    let unavailableReason: string | null = null;
    if (tool.minShellVersion !== undefined && !meetsShellVersion(env.nativeVersion, tool.minShellVersion)) {
      unavailableReason = `此工具需要 ${tool.minShellVersion} 或更高版本的客户端，请升级原生安装包。`;
    } else if (missing.length) {
      unavailableReason = `当前环境缺少${missing.map(key => capabilityNames[key]).join('、')}，请使用支持该功能的新版客户端。`;
    }
    return { ...tool, unavailableReason };
  });
}

export function createFunToolStorage(toolId: string) {
  const prefix = `prts:fun-tool:${encodeURIComponent(toolId)}:`;
  return {
    read<T>(key: string, fallback: T): T {
      try {
        const value = window.localStorage.getItem(prefix + key);
        return value === null ? fallback : JSON.parse(value);
      } catch { return fallback; }
    },
    write(key: string, value: unknown): boolean {
      try {
        const json = JSON.stringify(value);
        if (json === undefined) return false;
        window.localStorage.setItem(prefix + key, json);
        return true;
      } catch { return false; }
    },
    remove(key: string): boolean {
      try {
        window.localStorage.removeItem(prefix + key);
        return true;
      } catch { return false; }
    },
    clear(): boolean {
      try {
        const storage = window.localStorage;
        for (let i = storage.length - 1; i >= 0; i--) {
          const key = storage.key(i);
          if (key?.startsWith(prefix)) storage.removeItem(key);
        }
        return true;
      } catch { return false; }
    },
  };
}
