// 青逝痕 Tenkinoko 制作
import type { CovenantOcrState } from './battleReports';
import type { BanPickState } from '../utils/tacticalLogic';
import { normalizeOperatorName } from './covenantBonds';

/** 缺字段代表尚未收到。空数组代表该类已收到且没有禁选。 */
export interface PacketBanFields {
  covenants?: string[];
  operators?: string[];
  confirmed?: boolean;
}

export function sameCovenantSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every(name => right.has(name));
}

export function sameOperatorSet(a: readonly string[], b: readonly string[]): boolean {
  return sameCovenantSet(a.map(normalizeOperatorName), b.map(normalizeOperatorName));
}

/** 手工改动、补扫或副屏合并后，确认位只对原来那份名单有效。 */
export function matchesConfirmedBans(bans: BanPickState, fields: PacketBanFields): boolean {
  return fields.confirmed === true && Array.isArray(fields.covenants) && Array.isArray(fields.operators)
    && sameCovenantSet(bans.bannedCovenants, fields.covenants)
    && sameOperatorSet(bans.bannedOperators, fields.operators);
}

export function reportBanFields(raw: unknown, report: BanPickState | null): PacketBanFields {
  const config = (raw as { battle_config?: Record<string, unknown> } | null)?.battle_config;
  return report ? packetBanFields(config ?? null, report.bannedCovenants, report.bannedOperators) : {};
}

export function packetBanFields(
  config: Record<string, unknown> | null,
  covenants: string[],
  operators: string[],
): PacketBanFields {
  const confirmed = config?.bans_confirmed === true
    && Array.isArray(config.banned_bonds) && Array.isArray(config.banned_operators)
    && (!config.banned_bonds.length || covenants.length > 0)
    && (!config.banned_operators.length || operators.length > 0);
  const legacy = config?.bans_confirmed === undefined;
  const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
  const hasBonds = covenants.length > 0 || (legacy && empty(config?.banned_bonds));
  const hasOperators = operators.length > 0 || (legacy
    && (empty(config?.banned_operators) || empty(config?.banned_char_ids))
    && [config?.banned_operators, config?.banned_char_ids, config?.raw_banned_units]
      .every(value => value == null || empty(value)));
  return {
    ...(confirmed || hasBonds ? { covenants } : {}),
    ...(confirmed || hasOperators ? { operators } : {}),
    ...((confirmed || (!legacy && (hasBonds || hasOperators))) ? { confirmed } : {}),
  };
}

export function mergePacketBanFields(previous: PacketBanFields, current: PacketBanFields): PacketBanFields {
  if (current.confirmed) return current;
  if (previous.confirmed) return previous;
  // 旧壳的队伍快照可能只包含部分禁选，不用缺失或暂时的空值覆盖已收到的同局结果。
  const merged = (prev?: string[], next?: string[]) =>
    !prev ? next : !next?.length ? prev : [...new Set([...prev, ...next])];
  return {
    covenants: merged(previous.covenants, current.covenants),
    operators: merged(previous.operators, current.operators),
    ...(previous.confirmed === false || current.confirmed === false ? { confirmed: false } : {}),
  };
}

export function samePacketSession(prev: string, next: string): boolean {
  if (!prev || !next) return false;
  if (prev === next) return true;
  const [prevRun, prevId] = prev.split(':');
  const [nextRun, nextId] = next.split(':');
  return prevRun === nextRun && (prevId === 'live' || prevId === '0' || nextId === 'live' || nextId === '0');
}

/** 旧壳手扫由同一 id 的 scanning 开始。新壳另外提供跨 IPC 通道单调递增的序号。 */
export class OcrReceiptGuard {
  private readonly retired = new Set<string>();
  private active = '';
  private lastSeq = -1;
  private fenced = false;
  private terminal = false;
  private autoScanning = false;
  private revision = 0;

  get version() { return this.revision; }

  private retire(id: string) {
    if (!id) return;
    this.retired.add(id);
    if (this.retired.size > 64) this.retired.delete(this.retired.values().next().value!);
  }

  invalidate() {
    this.retire(this.active);
    this.active = '';
    this.fenced = true;
    this.autoScanning = false;
    this.terminal = true;
    this.revision++;
  }

  beginManual() {
    this.retire(this.active);
    this.active = '';
    this.terminal = false;
    this.autoScanning = false;
    return ++this.revision;
  }

  finishAutoProbe(ocr: CovenantOcrState): boolean {
    if (!this.autoScanning || this.terminal || ocr.status === 'scanning') return false;
    if (ocr.requestSeq !== undefined && ocr.requestSeq !== this.lastSeq) return false;
    this.autoScanning = false;
    this.terminal = true;
    this.retire(this.active);
    this.active = '';
    return true;
  }

  accept(ocr: CovenantOcrState, origin: 'event' | 'reply' | 'hydrate'): boolean {
    const { id, requestSeq: seq, status, source } = ocr;
    const manual = source === 'manual' || source === 'clipboard';
    const numbered = typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0;
    if (numbered && (seq < this.lastSeq || (seq === this.lastSeq && this.terminal))) return false;
    if (id && this.retired.has(id)) return false;
    if (status === 'idle') {
      if (numbered) this.lastSeq = seq;
      this.invalidate();
      return true;
    }
    if (manual && origin === 'event' && status !== 'scanning' && id !== this.active
        && (this.active || this.fenced)) return false;
    if (manual && origin === 'reply' && this.active && this.active !== id) return false;
    if (!manual && this.active && !this.autoScanning) return false;
    if (status === 'scanning' && this.active !== id) {
      this.retire(this.active);
      this.active = id;
    }
    if (numbered) this.lastSeq = seq;
    this.terminal = status !== 'scanning';
    this.autoScanning = !this.terminal && source === 'auto';
    if (this.terminal) {
      this.retire(id);
      this.retire(this.active);
      this.active = '';
    }
    return true;
  }
}
