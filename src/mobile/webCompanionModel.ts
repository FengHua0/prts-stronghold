// 青逝痕 Tenkinoko 制作
import type { DesktopThemeId } from '../desktop/desktopTheme';
import type { MetaCompGuide } from '../data/strongholdData';
import { isTerminalThemeId } from '../shared/terminalThemes';
import type { MobileLanBridgeState } from './MobileLanPanel';

export const DEFAULT_COMPANION_PORT = 39527;
export const WEB_COMPANION_ORIENT_KEY = 'prts-web-companion-orient-v1';

export function cloudPollDelayMs(hidden: boolean, failures: number, lastPollAt: number, now: number): number {
  const interval = Math.min(60_000, (hidden ? 9000 : 3000) * 2 ** Math.min(failures, 5));
  return Math.max(0, lastPollAt + interval - now);
}

const MAX_EXTRA_SAFE_BYTES = 14 * 1024;
const CLOUD_ROOM_ID_RE = /^[0-9a-f]{32}$/;
const CLOUD_KEY_B64U_RE = /^[A-Za-z0-9_-]{43}$/;

export function isSecondScreenActive(lan: MobileLanBridgeState | null): boolean {
  return Boolean(lan?.active && (lan.status === 'connected' || (lan.status === 'reconnecting' && lan.payload)));
}

export interface CloudCompanionCredentials {
  roomId: string;
  keyBase64Url: string;
}

export function isValidCloudRoomId(raw: unknown): raw is string {
  return typeof raw === 'string' && CLOUD_ROOM_ID_RE.test(raw);
}

export function isValidCloudKeyBase64Url(raw: unknown): raw is string {
  return typeof raw === 'string' && CLOUD_KEY_B64U_RE.test(raw);
}

export function buildCloudCompanionUrl(
  plazaOrigin: string,
  roomId: string,
  keyBase64Url: string,
): string {
  const cleanOrigin = String(plazaOrigin || '').trim().replace(/\/+$/, '');
  if (!cleanOrigin || !isValidCloudRoomId(roomId) || !isValidCloudKeyBase64Url(keyBase64Url)) {
    return '';
  }
  return `${cleanOrigin}/companion#room=${roomId}&k=${keyBase64Url}`;
}

export function extractCloudCompanionCredentials(
  hash: string,
  sessionJsonFallback?: string,
): CloudCompanionCredentials | null {
  const raw = typeof hash === 'string' ? hash.trim() : '';
  if (raw) {
    const hashIdx = raw.indexOf('#');
    // Key `k` is strictly forbidden in ?query — only parse from #fragment or bare fragment params
    const canParse = hashIdx >= 0 || (!/^https?:\/\//i.test(raw) && !raw.startsWith('?'));
    if (canParse) {
      const frag = (hashIdx >= 0 ? raw.slice(hashIdx + 1) : raw)
        .split(/[\s。，、；！）\]】"'<>]/)[0]
        .trim();
      if (frag) {
        const params = new URLSearchParams(frag);
        const roomId = params.get('room') || '';
        const keyBase64Url = params.get('k') || '';
        if (isValidCloudRoomId(roomId) && isValidCloudKeyBase64Url(keyBase64Url)) {
          return { roomId, keyBase64Url };
        }
      }
    }
  }

  const fallback = typeof sessionJsonFallback === 'string' ? sessionJsonFallback.trim() : '';
  if (fallback) {
    try {
      const parsed = JSON.parse(fallback) as { roomId?: unknown; keyBase64Url?: unknown } | null;
      if (parsed && isValidCloudRoomId(parsed.roomId) && isValidCloudKeyBase64Url(parsed.keyBase64Url)) {
        return {
          roomId: parsed.roomId,
          keyBase64Url: parsed.keyBase64Url,
        };
      }
    } catch {
      // ignore malformed sessionStorage fallback
    }
  }

  return null;
}

export type WebCompanionOrientationMode = 'landscape' | 'landscape-ccw' | 'portrait';
export type WebCompanionStageRotation = 'none' | 'cw' | 'ccw';

export function normalizeCompanionOrientation(raw: unknown): WebCompanionOrientationMode {
  if (raw === 'landscape' || raw === 'landscape-ccw' || raw === 'portrait') {
    return raw;
  }
  return 'landscape';
}

export function toggleCompanionOrientation(current: WebCompanionOrientationMode): WebCompanionOrientationMode {
  return current === 'portrait' ? 'landscape' : 'portrait';
}

export function resolveCompanionStageLayout(
  mode: WebCompanionOrientationMode,
  viewportWidth: number,
  viewportHeight: number,
): {
  rotation: WebCompanionStageRotation;
  stageWidth: number;
  stageHeight: number;
  isLandscapeStage: boolean;
} {
  const safeW = typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) ? viewportWidth : 1;
  const safeH = typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) ? viewportHeight : 1;
  const vw = Math.max(1, Math.round(safeW || 1));
  const vh = Math.max(1, Math.round(safeH || 1));

  if (mode === 'portrait') {
    return {
      rotation: 'none',
      stageWidth: vw,
      stageHeight: vh,
      isLandscapeStage: vw >= vh,
    };
  }

  if (vw >= vh) {
    return {
      rotation: 'none',
      stageWidth: vw,
      stageHeight: vh,
      isLandscapeStage: true,
    };
  }

  return {
    rotation: mode === 'landscape-ccw' ? 'ccw' : 'cw',
    stageWidth: vh,
    stageHeight: vw,
    isLandscapeStage: true,
  };
}

export function normalizePinDigits(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  return digits.length === 4 ? digits : '';
}

export function buildLanCompanionUrl(host: string, port = DEFAULT_COMPANION_PORT, pin = ''): string {
  const cleanHost = String(host || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
  const safeHost = cleanHost || '127.0.0.1';
  const safePort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_COMPANION_PORT;
  const cleanPin = normalizePinDigits(pin);
  return cleanPin
    ? `http://${safeHost}:${safePort}/?pin=${cleanPin}`
    : `http://${safeHost}:${safePort}/`;
}

export function parseLanCompanionInput(raw: string): { hostPort: string; pin: string } | null {
  let trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  const embeddedUrl = trimmed.match(/https?:\/\/[^\s\u3000"'<>]+/i);
  if (embeddedUrl) {
    trimmed = embeddedUrl[0];
  }
  trimmed = trimmed.replace(/[。，、；！）\]】]+$/g, '').trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('/') || trimmed.includes('?')) {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    try {
      const parsed = new URL(withScheme);
      const hostname = parsed.hostname.trim();
      if (!hostname) return null;
      const port = parsed.port ? Number(parsed.port) : DEFAULT_COMPANION_PORT;
      if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      const pin = normalizePinDigits(
        parsed.searchParams.get('pin')
        || parsed.searchParams.get('p')
        || hashParams.get('pin')
        || '',
      );
      return {
        hostPort: `${hostname}:${port}`,
        pin,
      };
    } catch {
      return null;
    }
  }

  const colon = trimmed.lastIndexOf(':');
  const hostPart = colon > 0 ? trimmed.slice(0, colon).trim() : trimmed;
  const portPart = colon > 0 ? Number(trimmed.slice(colon + 1).trim()) : DEFAULT_COMPANION_PORT;
  if (!hostPart || !Number.isInteger(portPart) || portPart < 1 || portPart > 65535) return null;
  return {
    hostPort: `${hostPart}:${portPart}`,
    pin: '',
  };
}

export function extractInitialWebPin(
  search: string,
  hash = '',
  storedPin?: string | null,
): string {
  const sp = new URLSearchParams(search || '');
  const fromQuery = normalizePinDigits(sp.get('pin') || sp.get('p') || '');
  if (fromQuery) return fromQuery;

  const cleanHash = String(hash || '').replace(/^#/, '').trim();
  if (cleanHash) {
    const directHashPin = normalizePinDigits(cleanHash);
    if (directHashPin && /^\d{4}$/.test(cleanHash)) return directHashPin;
    const hp = new URLSearchParams(cleanHash);
    const fromHash = normalizePinDigits(hp.get('pin') || hp.get('p') || '');
    if (fromHash) return fromHash;
  }

  return normalizePinDigits(storedPin || '');
}

export function pickSelectedLanIp(addresses: readonly string[], preferredIp: string): string {
  if (!addresses.length) return '';
  if (preferredIp && addresses.includes(preferredIp)) return preferredIp;
  return addresses[0];
}

export function buildSlimCompSnapshot(comp: MetaCompGuide): MetaCompGuide {
  const build = (tier: 'normal' | 'compact' | 'ultra'): MetaCompGuide => {
    const compact = tier !== 'normal';
    const ultra = tier === 'ultra';
    return {
      id: String(comp.id || '').slice(0, 80),
      title: String(comp.title || '').slice(0, 80),
      subtitle: String(comp.subtitle || '').slice(0, ultra ? 24 : compact ? 40 : 80),
      difficulty: comp.difficulty === '新手轮椅' || comp.difficulty === '高难上限' ? comp.difficulty : '进阶公式',
      strategist: String(comp.strategist || '').slice(0, 40),
      strategistTip: String(comp.strategistTip || '').slice(0, ultra ? 80 : compact ? 160 : 320),
      covenants: (comp.covenants ?? []).slice(0, 8).map(c => String(c).slice(0, 24)),
      imageUrl: '',
      ...(comp.seasonId ? { seasonId: String(comp.seasonId).slice(0, 24) } : {}),
      ...(comp.banPolicy
        ? {
            banPolicy: {
              ...(comp.banPolicy.strictCoreOnly !== undefined ? { strictCoreOnly: Boolean(comp.banPolicy.strictCoreOnly) } : {}),
              ...(comp.banPolicy.criticalOperators ? { criticalOperators: comp.banPolicy.criticalOperators.slice(0, 16).map(x => String(x).slice(0, 24)) } : {}),
              ...(comp.banPolicy.coreCovenants ? { coreCovenants: comp.banPolicy.coreCovenants.slice(0, 8).map(x => String(x).slice(0, 24)) } : {}),
            },
          }
        : {}),
      coreHighlight: String(comp.coreHighlight || '').slice(0, ultra ? 60 : compact ? 140 : 260),
      equipmentTips: (comp.equipmentTips ?? []).slice(0, ultra ? 3 : compact ? 4 : 6).map(t => String(t).slice(0, ultra ? 40 : compact ? 80 : 140)),
      phases: (comp.phases ?? []).slice(0, 6).map(p => ({
        phaseName: String(p.phaseName || '').slice(0, ultra ? 20 : 40),
        rounds: String(p.rounds || '').slice(0, 20),
        shopTier: String(p.shopTier || '').slice(0, 12),
        covenantTarget: String(p.covenantTarget || '').slice(0, ultra ? 28 : 60),
        fieldOperators: (p.fieldOperators ?? []).slice(0, ultra ? 9 : 12).map(op => ({
          name: String(op.name || '').slice(0, ultra ? 12 : 24),
          tier: String(op.tier || 'I').slice(0, 6),
          role: String(op.role || '').slice(0, ultra ? 8 : compact ? 16 : 36),
          ...(op.note && !compact ? { note: String(op.note).slice(0, 48) } : {}),
        })),
        benchOperators: (p.benchOperators ?? []).slice(0, ultra ? 4 : 10).map(op => ({
          name: String(op.name || '').slice(0, ultra ? 12 : 24),
          tier: String(op.tier || 'I').slice(0, 6),
          note: compact ? '' : String(op.note || '').slice(0, 36),
        })),
        keyActions: compact ? [] : (p.keyActions ?? []).slice(0, 4).map(a => String(a).slice(0, 80)),
      })),
      roundPace: (comp.roundPace ?? []).slice(0, 15).map(rp => ({
        round: Math.max(1, Math.min(15, Math.trunc(Number(rp.round) || 1))),
        tier: Math.max(1, Math.min(6, Math.trunc(Number(rp.tier) || 1))),
        action: String(rp.action || '').slice(0, ultra ? 36 : compact ? 90 : 180),
      })),
    };
  };

  const enc = new TextEncoder();
  const normal = build('normal');
  if (enc.encode(JSON.stringify(normal)).byteLength <= MAX_EXTRA_SAFE_BYTES) return normal;
  const compact = build('compact');
  if (enc.encode(JSON.stringify(compact)).byteLength <= MAX_EXTRA_SAFE_BYTES) return compact;
  return build('ultra');
}

export function readGuideExtraTheme(guide: unknown): DesktopThemeId | null {
  const extra = (guide as { extra?: { theme?: unknown } } | undefined)?.extra;
  const raw = extra?.theme;
  return isTerminalThemeId(raw) ? raw : null;
}

export function readGuideExtraComp(guide: unknown): MetaCompGuide | null {
  const raw = (guide as { extra?: { activeComp?: unknown } } | undefined)?.extra?.activeComp;
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id || typeof obj.title !== 'string' || !obj.title) {
    return null;
  }
  if (!Array.isArray(obj.phases) || obj.phases.length === 0 || !Array.isArray(obj.roundPace)) {
    return null;
  }
  return buildSlimCompSnapshot(obj as unknown as MetaCompGuide);
}
