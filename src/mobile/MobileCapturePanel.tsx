// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, ListTree, Radio, ShieldAlert, Square, Swords } from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import type { ReportSeat } from '../desktop/battleReportData';
import type { PrepReadySummary } from '../desktop/hudTelemetryViewModel';
import { isOverlayRuntime } from './RoundSync';
import enemyPortraitsJson from '../desktop/enemyPortraits.json';
import enemyPortraitsUrl from '../desktop/enemyPortraits.webp';

const BOSS_IDS = [
  'enemy_9013_acstmk',
  'enemy_9017_achunt',
  'enemy_9021_acduml',
  'enemy_1521_dslily',
  'enemy_2016_csphtm',
  'enemy_9032_aclionk',
  'enemy_9033_acdeer',
  'enemy_9013_acstmk_2',
  'enemy_9017_achunt_2',
  'enemy_9021_acduml_2',
  'enemy_9029_acfnc',
  'enemy_9035_acspider',
  'enemy_9037_aceel',
  'enemy_9029_acfnc_2',
  'enemy_9035_acspider_2',
  'enemy_9037_aceel_2',
  'enemy_2124_dyjsfg',
] as const;

const portraitSlots = new Map(enemyPortraitsJson.ids.map((id, index) => [id, index]));
const portraitRows = Math.ceil(enemyPortraitsJson.ids.length / enemyPortraitsJson.columns);

export function resolveEnemyPortraitIndex(rawId?: string): number | undefined {
  if (!rawId) return undefined;
  const trimmed = rawId.trim();
  if (!trimmed) return undefined;
  let enemyId = trimmed;
  const bossMatch = /^boss_(\d+)$/.exec(trimmed);
  if (bossMatch) {
    const idx = Number(bossMatch[1]) - 1;
    if (idx >= 0 && idx < BOSS_IDS.length) {
      enemyId = BOSS_IDS[idx];
    }
  }
  const direct = portraitSlots.get(enemyId);
  if (direct !== undefined) return direct;
  if (enemyId.endsWith('_2') || enemyId.endsWith('_3')) {
    return portraitSlots.get(enemyId.slice(0, -2));
  }
  return undefined;
}

export function MobileEnemyIcon({
  id,
  size = 16,
  className = 'm-enemy-icon',
}: {
  id?: string;
  size?: number;
  className?: string;
}) {
  const index = resolveEnemyPortraitIndex(id);
  if (index === undefined) return null;
  const col = index % enemyPortraitsJson.columns;
  const row = Math.floor(index / enemyPortraitsJson.columns);
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        backgroundImage: `url(${enemyPortraitsUrl})`,
        backgroundSize: `${enemyPortraitsJson.columns * 100}% ${portraitRows * 100}%`,
        backgroundPosition: `${(col * 100) / (enemyPortraitsJson.columns - 1)}% ${(row * 100) / (portraitRows - 1)}%`,
      }}
    />
  );
}

export interface MobileCaptureEnemy {
  id?: string;
  name: string;
  count: number;
}

export interface MobileCaptureLeak {
  round: number;
  selfLeaks?: number;
  totalLeaks: number;
  assistKills: number;
  uncoveredLeaks: number;
  cumLeaks?: number;
  cumEnemies?: MobileCaptureEnemy[];
  cumAssisted?: number;
  cumEscaped?: number;
  summary: string;
  enemies: MobileCaptureEnemy[];
}

export interface MobileCaptureBond {
  bond_id?: string;
  name: string;
  count: number;
  opCount?: number;
  op_count?: number;
  stacks?: number;
  baseStacks?: number;
  tempStacks?: number;
  base_stacks?: number;
  temp_stacks?: number;
  threshold: number;
  active: boolean;
}

export interface MobileCaptureSeat {
  seat: number;
  name: string;
  isSelf: boolean;
  hp: number;
  shopLevel: number;
  leaked: number;
  assisted: number;
  covered: number;
  escaped: number;
  gameState?: number;
  connState?: number;
  eliminated?: boolean;
  leakKnown?: boolean;
  assistKnown?: boolean;
  elimRound?: number;
  bonds?: MobileCaptureBond[];
}

export interface MobileCaptureRoundSummary {
  round: number;
  totalLeaks: number;
  totalAssisted: number;
  totalEscaped: number;
  seats: Array<{
    seat: number;
    leaked: number;
    assisted: number;
    covered: number;
    escaped: number;
    // 原生逐项结算标记：false 表示缺数据，旧版桥不提供。
    leakKnown?: boolean;
    assistKnown?: boolean;
    escapeKnown?: boolean;
    elimRound?: number;
  }>;
  enemies: MobileCaptureEnemy[];
}

export interface MobileCaptureBoss {
  enemyId: string;
  name: string;
  hp: number;
  maxHp: number;
  hpPct: number;
  teamDamage: number;
  teamDps: number;
  elapsedSec: number;
  players: Array<{
    rank: number;
    seat: number;
    name: string;
    isSelf: boolean;
    damage: number;
    dps: number;
    sharePct: number;
    bossHpPct?: number;
  }>;
}

export interface MobileCaptureLogEntry {
  seq: number;
  ts: number;
  round: number;
  kind: 'match' | 'assist' | 'escape' | 'leak' | 'tier' | 'boss' | string;
  actorSeat: number;
  actorName: string;
  targetSeat: number;
  targetName: string;
  enemyId: string;
  enemyName: string;
  count: number;
  detail: string;
}

export interface MobileCaptureWave {
  round: number;
  enemies: MobileCaptureEnemy[];
}

export interface MobileCaptureState {
  running: boolean;
  status: 'idle' | 'permission' | 'running' | 'error';
  message: string;
  packets: number;
  messages: number;
  matchSerial: number;
  round: number;
  phase: string;
  selfSeat: number;
  selfHp: number;
  bossHp: number;
  bossTotalDamage: number;
  bansConfirmed: boolean;
  banned_bonds?: string[];
  bannedCovenants: string[];
  bannedOperators?: string[];
  mode_id?: string;
  stage_id?: string;
  boss_id?: string;
  hidden_boss_id?: string;
  defeatedBossRounds?: number[];
  bossRounds?: number[];
  lineups?: Record<string, unknown>;
  round_lineups?: Record<string, unknown>;
  player_game_states?: Record<string, number>;
  player_conn_states?: Record<string, number>;
  prep_force_end_ts?: number | null;
  prep_pace?: Record<string, unknown> | null;
  prep_reminders?: Record<string, unknown> | null;
  prep_trace?: unknown[];
  prep_trace_count?: number;
  prep_trace_truncated?: boolean;
  autopilot?: boolean;
  bond_stack_curves?: unknown[];
  forecastRound: number;
  forecastEnemies: MobileCaptureEnemy[];
  forecastText: string;
  nextTwoWaves?: MobileCaptureWave[];
  allWaves?: MobileCaptureWave[];
  shopLevels?: Record<string, number>;
  seats?: MobileCaptureSeat[];
  rounds?: MobileCaptureRoundSummary[];
  boss?: MobileCaptureBoss;
  logSeq?: number;
  logs?: MobileCaptureLogEntry[];
  leak: MobileCaptureLeak;
  updatedAt: number;
}

declare global {
  interface Window {
    PRTSCapture?: {
      getState(): string;
      getPrepTrace?(matchSerial: number): string;
      isRunning(): boolean;
      start(): void;
      startForce?(): boolean;
      stop(): void;
      restart?(): void;
      reset(): void;
    };
  }
}

function buildCaptureBusinessSignature(state: MobileCaptureState): string {
  return JSON.stringify({
    ...state,
    packets: 0,
    messages: 0,
    updatedAt: 0,
    prep_trace: undefined,
    prep_trace_count: 0,
    prep_trace_truncated: false,
  });
}

export function buildMobileAutoSyncKey(next: MobileCaptureState): string {
  return `${next.matchSerial}|${next.bansConfirmed ? 1 : 0}|${next.round}|${(next.bannedCovenants || []).join(',')}|${(next.bannedOperators || []).join(',')}`;
}

export function shouldEmitMobileAutoSync(next: MobileCaptureState | null | undefined): boolean {
  if (!next?.running || next.phase === 'end') return false;
  return Boolean(
    next.bansConfirmed
    || (next.bannedCovenants?.length ?? 0) > 0
    || (next.bannedOperators?.length ?? 0) > 0
    || next.round > 0,
  );
}

export function useMobileCaptureSync(
  onAutoSync?: (data: {
    matchSerial: number;
    bansConfirmed: boolean;
    bannedCovenants: string[];
    bannedOperators: string[];
    round: number;
  }) => void,
) {
  const bridge = typeof window !== 'undefined' ? window.PRTSCapture : undefined;
  const initialParsedRef = useRef<{ raw: string; state: MobileCaptureState | null } | null>(null);
  if (initialParsedRef.current === null) {
    if (!bridge) {
      initialParsedRef.current = { raw: '', state: null };
    } else {
      try {
        const raw = bridge.getState() || '';
        initialParsedRef.current = { raw, state: raw ? (JSON.parse(raw) as MobileCaptureState) : null };
      } catch {
        initialParsedRef.current = { raw: '', state: null };
      }
    }
  }
  const initialParsed = initialParsedRef.current;
  const [capture, setCapture] = useState<MobileCaptureState | null>(initialParsed.state);
  const [docHidden, setDocHidden] = useState(() => typeof document !== 'undefined' && Boolean(document.hidden));
  const lastSyncKey = useRef('');
  const lastStateFingerprint = useRef(initialParsed.raw);
  const lastParsedStateRef = useRef<MobileCaptureState | null>(initialParsed.state);
  const lastBusinessSigRef = useRef(initialParsed.state ? buildCaptureBusinessSignature(initialParsed.state) : '');
  const lastCountersRef = useRef({
    packets: initialParsed.state?.packets ?? -1,
    messages: initialParsed.state?.messages ?? -1,
  });
  const lastCounterFlushRef = useRef(initialParsed.state ? Date.now() : 0);
  const overlayRuntime = isOverlayRuntime();
  const isCapturing = Boolean(capture?.running) || capture?.status === 'permission';
  const pollIntervalMs = overlayRuntime && docHidden && !isCapturing ? 1400 : 350;

  const emitAutoSyncIfNeeded = useCallback((next: MobileCaptureState | null) => {
    if (!onAutoSync || !shouldEmitMobileAutoSync(next) || !next) return;
    const key = buildMobileAutoSyncKey(next);
    if (key !== lastSyncKey.current) {
      lastSyncKey.current = key;
      onAutoSync({
        matchSerial: next.matchSerial || 1,
        bansConfirmed: Boolean(next.bansConfirmed),
        bannedCovenants: next.bannedCovenants || [],
        bannedOperators: next.bannedOperators || [],
        round: next.round || 0,
      });
    }
  }, [onAutoSync]);

  const poll = useCallback((force = false) => {
    if (!bridge) return;
    if (!force && !overlayRuntime && typeof document !== 'undefined' && document.hidden) return;
    try {
      const raw = bridge.getState();
      if (!force && raw === lastStateFingerprint.current) {
        emitAutoSyncIfNeeded(lastParsedStateRef.current);
        return;
      }
      lastStateFingerprint.current = raw;
      const next = JSON.parse(raw) as MobileCaptureState;
      lastParsedStateRef.current = next;
      emitAutoSyncIfNeeded(next);
      const businessSig = buildCaptureBusinessSignature(next);
      const businessChanged = businessSig !== lastBusinessSigRef.current;
      const now = Date.now();
      const counterChanged =
        next.packets !== lastCountersRef.current.packets
        || next.messages !== lastCountersRef.current.messages;
      const counterDue = counterChanged && (now - lastCounterFlushRef.current >= 1200);
      if (!force && !businessChanged && !counterDue) return;

      lastBusinessSigRef.current = businessSig;
      lastCountersRef.current = { packets: next.packets, messages: next.messages };
      lastCounterFlushRef.current = now;
      setCapture(next);
    } catch {
      // ignore parse errors
    }
  }, [bridge, emitAutoSyncIfNeeded, overlayRuntime]);

  useEffect(() => {
    if (!bridge) return;
    emitAutoSyncIfNeeded(lastParsedStateRef.current);
    poll(false);
    const timer = window.setInterval(() => poll(false), pollIntervalMs);
    const onVisible = () => {
      const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
      setDocHidden(hidden);
      if (!hidden) poll(true);
    };
    const onExpanded = () => {
      poll(true);
    };
    window.addEventListener('prts-overlay-expanded', onExpanded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('prts-overlay-expanded', onExpanded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [bridge, emitAutoSyncIfNeeded, poll, pollIntervalMs]);

  const start = useCallback(() => {
    if (!bridge) return;
    bridge.start();
    poll(true);
  }, [bridge, poll]);

  const stop = useCallback(() => {
    if (!bridge) return;
    bridge.stop();
    poll(true);
  }, [bridge, poll]);

  const restart = useCallback(() => {
    if (!bridge) return;
    if (bridge.restart) bridge.restart();
    else bridge.start();
    poll(true);
  }, [bridge, poll]);

  return { capture, supported: Boolean(bridge), start, stop, restart, poll };
}

export function MobileCaptureToggle({
  capture,
  supported,
  onStart,
  onStop,
  onRestart,
  variant,
}: {
  capture: MobileCaptureState | null;
  supported: boolean;
  onStart(): void;
  onStop(): void;
  onRestart?(): void;
  variant?: 'full' | 'telemetry';
}) {
  if (!supported) return null;
  const running = Boolean(capture?.running);
  const pending = capture?.status === 'permission';
  const isTelemetry = variant
    ? variant === 'telemetry'
    : (PRODUCT_BRAND.id === 'telemetry' || PRODUCT_BRAND.mode === 'telemetry');
  const [confirmForce, setConfirmForce] = useState(false);
  useEffect(() => {
    if (!confirmForce) return;
    const t = window.setTimeout(() => setConfirmForce(false), 5000);
    return () => window.clearTimeout(t);
  }, [confirmForce]);
  const msgSuffix = typeof capture?.messages === 'number' ? ` · ${capture.messages} 帧` : '';
  const statusSubtitle = running
    ? (isTelemetry
      ? (capture?.bansConfirmed
        ? `✓ 已同步对局 · ${capture.round ? `R${capture.round}` : '待开打'}`
        : capture?.round
          ? `R${capture.round}${msgSuffix}`
          : capture?.messages
            ? `已收 ${capture.messages} 帧 · 等待进局同步 · 进入对局自动采集实时血量、漏怪协防与首领伤害`
            : '等待进局同步 · 进入对局自动采集实时血量、漏怪协防与首领伤害')
      : (capture?.bansConfirmed
        ? `✓ 已自动Ban选(${capture.bannedCovenants?.length ?? 0}) · ${capture.round ? `R${capture.round}` : '待开打'}`
        : capture?.round
          ? `R${capture.round}${msgSuffix}`
          : capture?.messages
            ? `已收 ${capture.messages} 帧 · 等待进局自动同步`
            : '等待进局自动同步（进局自动识别 Ban 选、出怪预告与 4 人态势）'))
    : (isTelemetry
      ? '免Root · 进入对局自动采集实时血量、漏怪协防与首领伤害 · 建议进局前开启（对局中途开启会触发一次游戏短重连）'
      : '免Root · 进局自动同步 Ban 选、回合、4 人漏兜与商店描框 · 建议进局前开启（对局中途开启会触发一次游戏短重连）');
  return (
    <section className={`m-capture-bar${running ? ' is-running' : ''}`}>
      <div className="m-capture-row">
        <span className="m-capture-title">
          <Radio size={13} />
          <strong>{running ? '本机抓包运行中' : '本机实时抓包'}</strong>
          <small>{statusSubtitle}</small>
        </span>
        <button
          type="button"
          className={running ? 'm-secondary' : 'm-capture-start'}
          disabled={pending}
          onClick={running ? onStop : onStart}
        >
          {running ? <><Square size={12} /> 停止</> : <><Activity size={13} /> {pending ? '授权中…' : '开启'}</>}
        </button>
      </div>
      {capture?.status === 'error' && capture.message && (
        <div className="m-capture-err" style={{ justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 5, flex: '1 1 220px', minWidth: 0, lineHeight: 1.4 }}>
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{capture.message}</span>
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {!running && /加速器|其他 VPN|梯子/.test(capture.message) && (
              <button
                type="button"
                className="m-secondary"
                style={{
                  minHeight: 24,
                  padding: '2px 8px',
                  borderRadius: 2,
                  fontSize: 10.5,
                  borderColor: confirmForce ? '#f43f5e' : 'rgba(255, 230, 0, 0.72)',
                  background: confirmForce ? 'rgba(225, 29, 72, 0.28)' : 'rgba(255, 230, 0, 0.14)',
                  color: confirmForce ? '#ffe4e6' : '#ffe600',
                  fontWeight: 700,
                }}
                onClick={() => {
                  if (!confirmForce) {
                    setConfirmForce(true);
                    return;
                  }
                  setConfirmForce(false);
                  if (window.PRTSCapture?.startForce) window.PRTSCapture.startForce();
                  else onStart();
                }}
              >
                {confirmForce ? '将断开梯子 · 点此确认' : '强行接管开启'}
              </button>
            )}
            <button
              type="button"
              className="m-capture-start"
              style={{ minHeight: 24, padding: '2px 8px', fontSize: 10.5 }}
              onClick={onRestart || onStart}
            >
              一键重连
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function MobileLiveWaveStrip({
  capture,
  hideNextWave = false,
}: {
  capture?: MobileCaptureState | null;
  hideNextWave?: boolean;
}) {
  const [showAllWaves, setShowAllWaves] = useState(false);
  if (!capture || !capture.running) return null;
  const forecastList = capture.forecastEnemies || [];
  const allWaves = capture.allWaves || [];
  const hasForecast = !hideNextWave && (forecastList.length > 0 || Boolean(capture.forecastText));
  const showWaveSection = !hideNextWave && (hasForecast || allWaves.length > 0);
  const leakEnemies = capture.leak?.enemies || [];
  const hasLeak = Boolean(capture.leak) && (
    (capture.leak.selfLeaks ?? 0) > 0
    || capture.leak.totalLeaks > 0
    || capture.leak.assistKills > 0
    || capture.leak.uncoveredLeaks > 0
  );
  if (!showWaveSection && !hasLeak) return null;

  return (
    <div className="m-live-wave" aria-label="本机实时战报">
      {showWaveSection && (
        <div className="m-live-row is-spawn">
          <span className="m-live-tag">
            {capture.forecastRound > capture.round ? `下波 R${capture.forecastRound}` : `本波 R${capture.forecastRound || capture.round || 1}`}
          </span>
          {forecastList.length > 0 ? (
            <div className="m-live-chips">
              {forecastList.slice(0, 6).map((enemy, idx) => (
                <span className="m-enemy-chip" key={`${enemy.id || enemy.name}-${idx}`}>
                  <MobileEnemyIcon id={enemy.id} size={16} />
                  <span>{enemy.name}</span>
                  <b>×{enemy.count}</b>
                </span>
              ))}
            </div>
          ) : (
            <span className="m-live-val">{capture.forecastText || `已同步 ${allWaves.length} 波`}</span>
          )}
          {allWaves.length > 0 && (
            <button
              type="button"
              className={`m-waves-toggle${showAllWaves ? ' is-open' : ''}`}
              onClick={() => setShowAllWaves(v => !v)}
            >
              {showAllWaves ? '收起' : `完整(${allWaves.length})`}
            </button>
          )}
        </div>
      )}
      {showAllWaves && allWaves.length > 0 && (
        <div className="m-all-waves-list" aria-label="所有波次出怪总览">
          {allWaves.map(w => {
            const isCur = w.round === capture.round;
            const isNext = w.round === capture.forecastRound && w.round > capture.round;
            const isBoss = w.round >= 14;
            const isPast = capture.round > 0 && w.round < capture.round;
            return (
              <div
                key={w.round}
                className={`m-all-wave-item${isCur ? ' is-cur' : isNext ? ' is-next' : isBoss ? ' is-boss' : ''}${isPast ? ' is-past' : ''}`}
              >
                <span className="m-all-wave-r">R{String(w.round).padStart(2, '0')}</span>
                <div className="m-live-chips">
                  {(Array.isArray(w.enemies) ? w.enemies : []).map((enemy, idx) => (
                    <span className={`m-enemy-chip${isBoss ? ' is-leak' : ''}`} key={`${w.round}-${enemy.id || enemy.name}-${idx}`}>
                      <MobileEnemyIcon id={enemy.id} size={14} />
                      <span>{enemy.name}</span>
                      <b>×{enemy.count}</b>
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {hasLeak && (
        <div className="m-live-row is-leak">
          <span className="m-live-tag"><ShieldAlert size={11} /> 漏兜</span>
          <div className="m-live-chips">
            {capture.leak.summary && <span className="m-live-leak-stat">{capture.leak.summary}</span>}
            {leakEnemies.slice(0, 5).map((enemy, idx) => (
              <span className="m-enemy-chip is-leak" key={`${enemy.id || enemy.name}-${idx}`}>
                <MobileEnemyIcon id={enemy.id} size={15} />
                <span>{enemy.name}</span>
                <b>×{enemy.count}</b>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function clampBondCount(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.min(999, Math.max(0, Math.trunc(raw)));
}

export interface VisibleMobileBondsResult {
  shown: MobileCaptureBond[];
  hiddenCount: number;
  all: MobileCaptureBond[];
  title: string;
}

function mobileBondPeople(b: MobileCaptureBond) {
  return clampBondCount(b.opCount ?? b.op_count ?? b.count);
}

export function formatMobileBondLabel(b: MobileCaptureBond): string {
  const stacks = b.stacks !== undefined ? clampBondCount(b.stacks) : 0;
  if (stacks > 0) {
    return `${b.name} ${stacks}层`;
  }
  return `${b.name}${mobileBondPeople(b)}`;
}

export function formatMobileBondTitle(b: MobileCaptureBond): string {
  const stacks = b.stacks !== undefined ? clampBondCount(b.stacks) : 0;
  const opCount = mobileBondPeople(b);
  const rawBase = b.baseStacks ?? b.base_stacks;
  const rawTemp = b.tempStacks ?? b.temp_stacks;
  const baseStacks = rawBase !== undefined ? clampBondCount(rawBase) : 0;
  const tempStacks = rawTemp !== undefined ? clampBondCount(rawTemp) : 0;
  const breakdown = baseStacks > 0 || tempStacks > 0 ? `（永久${baseStacks} + 临时${tempStacks}）` : '';
  const inactiveSuffix = b.active ? '' : b.threshold ? `/${b.threshold}（未激活）` : '（未激活）';
  if (stacks > 0) {
    const opPart = opCount > 0 ? `${opCount}人 · ` : '';
    return `${b.name} ${opPart}共${stacks}层${breakdown}${inactiveSuffix}`;
  }
  return `${b.name} ${opCount}${inactiveSuffix}`;
}

export function visibleMobileBonds(
  bonds: MobileCaptureBond[] | undefined,
  maxShown = 4,
): VisibleMobileBondsResult {
  const latest = new Map((bonds ?? []).map(b => [b.name, b]));
  const all = [...latest.values()]
    .map(b => {
      const rawBase = b.baseStacks ?? b.base_stacks;
      const rawTemp = b.tempStacks ?? b.temp_stacks;
      return {
        ...b,
        count: mobileBondPeople(b),
        opCount: mobileBondPeople(b),
        ...(b.stacks !== undefined ? { stacks: clampBondCount(b.stacks) } : {}),
        ...(rawBase !== undefined ? { baseStacks: clampBondCount(rawBase) } : {}),
        ...(rawTemp !== undefined ? { tempStacks: clampBondCount(rawTemp) } : {}),
      };
    })
    .filter(b => b.active)
    .sort((a, b) => {
      const aVal = (a.stacks ?? 0) > 0 ? a.stacks! : a.count;
      const bVal = (b.stacks ?? 0) > 0 ? b.stacks! : b.count;
      if (bVal !== aVal) return bVal - aVal;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  const limit = Math.max(0, Math.trunc(maxShown));
  const shown = all.slice(0, limit);
  const hiddenCount = Math.max(0, all.length - limit);
  const title = all.map(formatMobileBondTitle).join(' · ');
  return { shown, hiddenCount, all, title };
}

export function resolveMobileLeakEnemies(
  capture: MobileCaptureState | null | undefined,
  cumulative: boolean,
  effectiveRound: number,
  curRound: number,
): MobileCaptureEnemy[] {
  if (cumulative) {
    return capture?.leak?.cumEnemies ?? capture?.leak?.enemies ?? [];
  }
  const roundEnemies = capture?.rounds?.find(r => r.round === effectiveRound)?.enemies;
  if (roundEnemies && roundEnemies.length > 0) {
    return roundEnemies;
  }
  return effectiveRound === curRound ? (capture?.leak?.enemies ?? []) : [];
}

export function resolveMobileNextTwoWaves(
  capture: MobileCaptureState | null | undefined,
  curRound: number,
): MobileCaptureWave[] {
  if (capture?.nextTwoWaves && capture.nextTwoWaves.length > 0) {
    return capture.nextTwoWaves;
  }
  const allWaves = capture?.allWaves ?? [];
  const upcoming = allWaves.filter(w => w.round >= curRound).slice(0, 2);
  return upcoming.length > 0 ? upcoming : allWaves.slice(-2);
}

function fmtTelemetryWan(n: number): string {
  const safe = Number.isFinite(n) ? n : 0;
  if (safe >= 10000) return `${(safe / 10000).toFixed(1)}万`;
  return safe.toLocaleString('zh-CN');
}

export function MobileSeatCards({
  seats,
  maxMetric,
  prepReady,
}: {
  seats: MobileCaptureSeat[];
  maxMetric: number;
  prepReady?: PrepReadySummary | null;
}) {
  return (
    <>
      {prepReady && (
        <div
          className="mlite-prep-summary"
          data-testid="mobile-prep-summary"
          data-solo={prepReady.soloBottleneckSeat !== null ? 'true' : undefined}
        >
          <span>
            准备进度 {prepReady.readyCount}/{prepReady.aliveCount}
            {prepReady.soloBottleneckSeat !== null ? ` · ${prepReady.soloBottleneckSeat}席未准备` : ''}
          </span>
        </div>
      )}
      <section className="mlite-seat-grid" aria-label="4人实时兜漏与盟约态势">
        {seats.map(s => {
          const safeMax = Math.max(1, maxMetric);
          const safeAssisted = Math.max(0, s.assisted || 0);
          const safeLeaked = Math.max(0, s.leaked || 0);
          const clampedEscaped = safeLeaked > 0 ? Math.min(safeLeaked, Math.max(0, s.escaped || 0)) : 0;
          const clampedCovered = safeLeaked > 0
            ? Math.min(Math.max(0, safeLeaked - clampedEscaped), Math.min(safeLeaked, Math.max(0, s.covered || 0)))
            : 0;
          const aPct = Math.min(100, (safeAssisted / safeMax) * 100);
          const cPct = safeLeaked > 0 ? Math.min(100, (clampedCovered / safeMax) * 100) : 0;
          const ePct = safeLeaked > 0 ? Math.min(Math.max(0, 100 - cPct), (clampedEscaped / safeMax) * 100) : 0;
          const bonds = visibleMobileBonds(s.bonds, 4);
          const isElim = s.eliminated === true || s.hp === 0;
          const seatPrep = !isElim ? (prepReady?.bySeat[s.seat as ReportSeat] ?? null) : null;
          return (
            <div
              key={s.seat}
              className={`mlite-seat-card${s.isSelf ? ' is-self' : ''}${isElim ? ' is-elim' : ''}${clampedEscaped > 0 ? ' is-escaped' : ''}${seatPrep?.isSoloBottleneck ? ' is-prep-solo' : ''}`}
              data-prep-solo={seatPrep?.isSoloBottleneck ? 'true' : undefined}
              data-elim={isElim ? 'true' : undefined}
            >
              <div className="mlite-seat-top">
                <span className="mlite-seat-name" title={s.name}>
                  {s.isSelf && <b className="mlite-me-tag">我</b>}
                  <span className="mlite-seat-name-text">{s.name}</span>
                </span>
                <span className="mlite-hp-tier">
                  {isElim && <span className="mlite-elim-badge">已淘汰</span>}
                  {seatPrep && (
                    <span
                      className={`mlite-prep-badge is-${seatPrep.state}`}
                      data-testid={`mobile-prep-badge-${s.seat}`}
                      data-prep-state={seatPrep.state}
                    >
                      {seatPrep.label}
                    </span>
                  )}
                  <b style={{ color: s.hp >= 0 && s.hp <= 5 ? '#ff7875' : '#34d399' }}>
                    ♥{s.hp >= 0 ? s.hp : '—'}
                  </b>
                  {s.shopLevel > 0 && <span className="mlite-tier-badge">{s.shopLevel}本</span>}
                </span>
              </div>

            {bonds.shown.length > 0 && (
              <div className="mlite-bonds-row" aria-label="当前盟约" title={bonds.title}>
                {bonds.shown.map(b => {
                  const stackNum = (b.stacks ?? 0) > 0 ? b.stacks! : b.count;
                  const tierCls = stackNum >= 500 ? ' is-max' : stackNum >= 100 ? ' is-high' : '';
                  const chipTitle = formatMobileBondTitle(b);
                  return (
                    <span
                      key={b.name}
                      className={`mlite-bond-chip${b.active ? ' is-active' : ''}${tierCls}`}
                      title={chipTitle}
                    >
                      {formatMobileBondLabel(b)}
                    </span>
                  );
                })}
                {bonds.hiddenCount > 0 && (
                  <span className="mlite-bond-more" title={bonds.title}>
                    +{bonds.hiddenCount}
                  </span>
                )}
              </div>
            )}

            <div className="mlite-track-row">
              <span style={{ color: s.assisted > 0 ? '#00e5ff' : '#64748b' }}>兜</span>
              <div className="mlite-track">
                {aPct > 0 && <span style={{ width: `${aPct}%`, background: '#00e5ff' }} />}
              </div>
              <span className="mlite-track-num" style={{ color: s.assisted > 0 ? 'var(--accent-prts)' : 'var(--text-secondary)' }}>
                {safeAssisted > 0 ? `+${safeAssisted}` : s.assistKnown === false ? '—' : '0'}
              </span>
            </div>

            <div className="mlite-track-row">
              <span style={{ color: clampedEscaped > 0 ? '#ff6b6b' : safeLeaked > 0 ? '#fbbf24' : '#64748b' }}>漏</span>
              <div className="mlite-track">
                {cPct > 0 && <span style={{ width: `${cPct}%`, background: '#fb923c' }} />}
                {ePct > 0 && <span style={{ width: `${ePct}%`, background: '#ff4d4f' }} />}
              </div>
              <span className="mlite-track-num">
                {safeLeaked === 0 ? (
                  <span style={{ color: 'var(--text-secondary)' }}>{s.leakKnown === false ? '—' : '0'}</span>
                ) : clampedEscaped === 0 ? (
                  <span style={{ color: '#fbbf24' }}>{safeLeaked}</span>
                ) : (
                  <>
                    <span style={{ color: '#fbbf24' }}>{safeLeaked}</span>
                    <span style={{ color: '#ff8080', marginLeft: 2 }}>逃{clampedEscaped}</span>
                  </>
                )}
              </span>
            </div>
          </div>
        );
      })}
      </section>
    </>
  );
}

export function MobileLeakEnemiesPanel({
  enemies,
  cumulative,
  effectiveRound,
  iconClassName = 'mlite-enemy-icon',
}: {
  enemies: MobileCaptureEnemy[];
  cumulative: boolean;
  effectiveRound: number;
  iconClassName?: string;
}) {
  if (enemies.length === 0) return null;
  const total = enemies.reduce((sum, e) => sum + Math.max(0, e.count || 0), 0);
  const title = cumulative
    ? `累计高漏怪种（共 ${total} 只）`
    : `R${String(effectiveRound).padStart(2, '0')} 漏怪怪种（共 ${total} 只）`;

  return (
    <section className="mlite-panel mlite-leak-panel" aria-label={title}>
      <div className="mlite-panel-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <ShieldAlert size={12} />
          {title}
        </span>
      </div>
      <div className="mlite-enemy-chips">
        {enemies.map((e, idx) => (
          <span key={`${e.id || e.name}-${idx}`} className="mlite-enemy-chip is-leak">
            <MobileEnemyIcon id={e.id} size={15} className={iconClassName} />
            <span>{e.name}</span>
            <b>×{e.count}</b>
          </span>
        ))}
      </div>
    </section>
  );
}

export function MobileNextWavesPanel({
  waves,
  totalWavesCount,
  onOpenAllWaves,
  emptyText,
  waveIconSize = 15,
  iconClassName = 'mlite-enemy-icon',
}: {
  waves: MobileCaptureWave[];
  totalWavesCount: number;
  onOpenAllWaves?: () => void;
  emptyText?: string;
  waveIconSize?: number;
  iconClassName?: string;
}) {
  return (
    <section className="mlite-panel" aria-label="未来两波怪潮预计">
      <div className="mlite-panel-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <ListTree size={12} />未来两波怪潮预计
        </span>
        {onOpenAllWaves && totalWavesCount > 0 && (
          <button type="button" className="mlite-link-btn" onClick={onOpenAllWaves}>
            完整({totalWavesCount}) →
          </button>
        )}
      </div>
      {waves.length > 0 ? (
        waves.map((w, idx) => (
          <div
            key={w.round}
            className={`mlite-wave-row${w.round >= 14 ? ' is-boss' : idx === 0 ? ' is-next1' : ' is-next2'}`}
          >
            <span className="mlite-wave-badge">
              {idx === 0 ? `下波 R${String(w.round).padStart(2, '0')}` : `预 R${String(w.round).padStart(2, '0')}`}
            </span>
            <div className="mlite-enemy-chips">
              {(Array.isArray(w.enemies) ? w.enemies : []).map((e, eIdx) => (
                <span key={`${w.round}-${e.id || e.name}-${eIdx}`} className="mlite-enemy-chip">
                  <MobileEnemyIcon id={e.id} size={waveIconSize} className={iconClassName} />
                  <span>{e.name}</span>
                  <b>×{e.count}</b>
                </span>
              ))}
            </div>
          </div>
        ))
      ) : (
        emptyText ? <div className="mlite-empty" style={{ padding: '8px 6px' }}>{emptyText}</div> : null
      )}
    </section>
  );
}

export function MobileBossRankCard({
  boss,
  brand = 'telemetry',
  iconClassName = 'mlite-enemy-icon',
}: {
  boss?: MobileCaptureBoss | null;
  brand?: 'full' | 'telemetry';
  iconClassName?: string;
}) {
  if (!boss || (!Number.isFinite(boss.teamDamage) && !Number.isFinite(boss.hp)) || ((boss.teamDamage ?? 0) <= 0 && (boss.hp ?? -1) < 0)) return null;
  const players = Array.isArray(boss.players) ? boss.players : [];
  return (
    <section className={`mlite-panel mlite-boss-panel${brand === 'full' ? ' is-full-brand' : ''}`} aria-label="首领实时战况">
      <div className="mlite-panel-head">
        <span
          className="mlite-boss-title"
          title={`${boss.name || '首领'} · ${(boss.hpPct ?? -1) >= 0 ? `HP ${boss.hpPct}%` : '首领战'}`}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
        >
          <Swords size={12} />
          <MobileEnemyIcon id={boss.enemyId} size={16} className={iconClassName} />
          <span className="mlite-boss-title-text">{boss.name || '首领'} · {(boss.hpPct ?? -1) >= 0 ? `HP ${boss.hpPct}%` : '首领战'}</span>
        </span>
        <span className="mlite-boss-total">
          全队 {fmtTelemetryWan(boss.teamDamage ?? 0)} ({fmtTelemetryWan(boss.teamDps ?? 0)}/s)
        </span>
      </div>
      <div className="mlite-boss-rows">
        {(() => {
          const maxDmg = Math.max(1, ...players.map(item => item.damage ?? 0));
          return players.map(p => {
            const rawPct = typeof p.bossHpPct === 'number' && Number.isFinite(p.bossHpPct)
              ? p.bossHpPct
              : (Number.isFinite(p.sharePct) ? p.sharePct : 0);
            const pct = Math.max(0, Math.min(100, Math.floor(rawPct)));
            const barWidth = Math.max(4, Math.min(100, Math.round(((p.damage ?? 0) / maxDmg) * 100)));
            return (
              <div key={p.seat} className="mlite-boss-row">
                <b className="mlite-boss-rank" style={{ color: p.rank === 1 ? '#fde047' : '#94a3b8' }}>#{p.rank}</b>
                <span className={`mlite-boss-name${p.isSelf ? ' is-self' : ''}`} title={p.name}>
                  {p.isSelf ? '我·' : ''}{p.name}
                </span>
                <span className="mlite-boss-bar" aria-hidden="true">
                  <i className={p.isSelf ? 'is-self' : p.rank === 1 ? 'is-top' : undefined} style={{ width: `${barWidth}%` }} />
                </span>
                <b className="mlite-boss-dmg">{fmtTelemetryWan(p.damage ?? 0)}</b>
                <span className="mlite-boss-share">{pct}%</span>
              </div>
            );
          });
        })()}
      </div>
    </section>
  );
}
