// 青逝痕 Tenkinoko 制作
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Disc3,
  Download,
  HardDrive,
  Music2,
  Play,
  Plus,
  Power,
  Radio,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  PACT_ALL_OPERATORS,
  ROMAN_TIER,
  filterPactOperators,
  type PactOperator,
} from '../data/pactEncyclopedia';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { normalizeOperatorName } from './covenantBonds';
import { DesktopDialog } from './DesktopDialog';
import { StorageManagerPanel } from './StorageManagerPanel';
import { TacticalEventSfxPanel } from './TacticalEventSfxPanel';
import { exportRadioBundle, importRadioBundle, type RadioBundle } from './tacticalRadioBundle';
import {
  BOSS_TOP1_HOLD_OPTIONS,
  OPERATOR_SLOT_METAS,
  RADIO_EVENT_SLOTS,
  RADIO_PRESETS,
  RADIO_SLOTS,
  getEventSlotMeta,
  getOperatorSlotMeta,
  getPresetMeta,
  getSlotMeta,
  isOptionalSlotCustomized,
  isOptionalSlotValid,
  isRadioConfigCustomized,
  isSlotCustomized,
  operatorEntryKey,
  phaseDisplayLabel,
  readRadioAudio,
  type OperatorRadioSlotKind,
  type RadioEventSlotId,
  type RadioOptionalSlotConfig,
  type RadioPresetId,
  type RadioSlotId,
  type TacticalRadioController,
} from './tacticalRadio';

type FunToolTab = 'radio' | 'storage';
type RadioSubTab = 'phase' | 'sfx' | 'operator';

type TrackPickerTarget =
  | { kind: 'slot'; slotId: RadioSlotId }
  | { kind: 'event'; eventSlotId: RadioEventSlotId }
  | { kind: 'operator'; charId: string; operatorName: string; slotKind: OperatorRadioSlotKind };

const TIER_FILTER_OPTIONS: ReadonlyArray<{ value: number | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 6, label: 'VI' },
  { value: 5, label: 'V' },
  { value: 4, label: 'IV' },
  { value: 3, label: 'III' },
  { value: 2, label: 'II' },
  { value: 1, label: 'I' },
];

const UNIQUE_PACT_OPERATORS: readonly PactOperator[] = (() => {
  const seen = new Set<string>();
  const out: PactOperator[] = [];
  for (const op of PACT_ALL_OPERATORS) {
    const key = op.charId || normalizeOperatorName(op.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(op);
  }
  return out;
})();

const PACT_OPERATOR_BY_CHAR_ID = new Map<string, PactOperator>(
  UNIQUE_PACT_OPERATORS.map(op => [op.charId, op]),
);
const PACT_OPERATOR_BY_NAME = new Map<string, PactOperator>(
  UNIQUE_PACT_OPERATORS.map(op => [normalizeOperatorName(op.name), op]),
);

function findOperatorMeta(charId: string, name: string): PactOperator | undefined {
  return (charId ? PACT_OPERATOR_BY_CHAR_ID.get(charId) : undefined)
    ?? PACT_OPERATOR_BY_NAME.get(normalizeOperatorName(name));
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function fmtBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function RadioTransfer({ radio }: { radio: TacticalRadioController }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<RadioBundle | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : '电台配置读写失败');
    } finally {
      setBusy(false);
    }
  };
  const download = () => run(async () => {
    const bundle = await exportRadioBundle(radio.config, radio.eventSfx.config, await readRadioAudio());
    const link = document.createElement('a');
    link.href = URL.createObjectURL(bundle.zip);
    link.download = `罗德岛电台-${new Date().toISOString().slice(0, 10)}.zip`;
    try {
      link.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    }
    const missing = bundle.missing.length ? `。已跳过缺失或损坏的音频：${bundle.missing.join('、')}` : '';
    setNotice(`已触发导出下载（含 ${bundle.audio.size} 首音频 / ${(bundle.bytes / 1048576).toFixed(2)} MB），请在下载目录查看${missing}`);
  });
  const confirm = () => run(async () => {
    if (!pending) return;
    try {
      await radio.importBundle(pending);
      setNotice(`已导入电台配置和 ${pending.audio.size} 首音频`);
    } finally {
      setPending(null);
    }
  });
  return (
    <div className="d-radio-transfer">
      <div className="d-radio-hold-seg" role="group" aria-label="阶段底曲播放模式">
        {(['loop', 'once'] as const).map(mode => (
          <button key={mode} type="button" aria-pressed={radio.config.playbackMode === mode}
            onClick={() => radio.setPlaybackMode(mode)}>
            {mode === 'loop' ? '循环播放' : '播完即停'}
          </button>
        ))}
      </div>
      <div className="d-radio-transfer-actions">
        <input ref={fileInput} type="file" hidden accept=".zip,application/zip" onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void run(async () => setPending(await importRadioBundle(file)));
        }} />
        <button type="button" className="d-button d-small" disabled={busy} onClick={() => fileInput.current?.click()}>
          <Upload size={14} />导入 ZIP
        </button>
        <button type="button" className="d-button d-small" disabled={busy} onClick={download}>
          <Download size={14} />导出 ZIP
        </button>
      </div>
      {(busy || error || notice) && <p role={error ? 'alert' : 'status'}>{busy ? '正在处理电台配置…' : error || notice}</p>}
      {pending && (
        <DesktopDialog title="覆盖本地电台配置和音频？" dialogClassName="d-radio-transfer-dialog"
          onClose={() => { if (!busy) setPending(null); }}>
          <p>阶段底曲 · {pending.radio.enabled ? '开启' : '关闭'} · {pending.radio.playbackMode === 'loop' ? '循环播放' : '播完即停'}</p>
          {RADIO_SLOTS.map(({ id, title }) => {
            const slot = pending.radio.slots[id];
            return <div key={id}>{title}：{slot.enabled ? '' : '已关闭 · '}{slot.source === 'custom' ? slot.customName : getPresetMeta(slot.presetId).title}</div>;
          })}
          <p>事件曲 {Object.values(pending.radio.eventSlots).filter(isOptionalSlotValid).length} 首 · 干员专属曲 {pending.radio.operatorEntries.length} 人</p>
          <p>{pending.eventSfx
            ? `关键事件提示音 · ${pending.eventSfx.enabled ? '开启' : '关闭'} · 已选 ${Object.values(pending.eventSfx.rules).filter(r => r.enabled).length} 项`
            : '旧包不含关键事件提示音，将保留现有提示音配置与音频。'}</p>
          <p>本地音频 {pending.audio.size} 首 / {fmtBytes(pending.bytes) || '0 MB'}</p>
          {pending.missing.length > 0 && <p>已清理缺失或损坏的音频引用：{pending.missing.join('、')}</p>}
          <div className="d-radio-transfer-actions">
            <button type="button" className="d-button" disabled={busy} onClick={() => setPending(null)}>取消</button>
            <button type="button" className="d-button d-primary" disabled={busy} onClick={confirm}>{busy ? '导入中…' : '确认覆盖'}</button>
          </div>
        </DesktopDialog>
      )}
    </div>
  );
}

function formatOptionalSlotDisplay(
  slot: RadioOptionalSlotConfig,
  emptyTitle: string,
  emptySub: string,
): { title: string; sub: string; hasTrack: boolean } {
  if (!isOptionalSlotValid(slot)) {
    return { title: emptyTitle, sub: emptySub, hasTrack: false };
  }
  if (slot.source === 'custom' && slot.customName) {
    return {
      title: slot.customName,
      sub: `本地上传${slot.customSize ? ` · ${fmtBytes(slot.customSize)}` : ''}`,
      hasTrack: true,
    };
  }
  if (slot.source === 'preset' && slot.presetId) {
    const presetMeta = getPresetMeta(slot.presetId);
    return {
      title: `${presetMeta.shortLabel} · ${presetMeta.title}`,
      sub: presetMeta.tag,
      hasTrack: true,
    };
  }
  return { title: emptyTitle, sub: emptySub, hasTrack: false };
}

function OperatorSquareAvatar({
  name,
  size,
  className,
  eager = false,
}: {
  name: string;
  size: number;
  className: string;
  eager?: boolean;
}) {
  const resolved = resolveOperatorAvatars(name)[0];
  const candidates = [resolved?.avatarUrl, resolved?.remoteAvatarUrl].filter(
    (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
  );
  const key = `${name}|${candidates.join('|')}`;
  const [fallbackState, setFallbackState] = useState<{ key: string; idx: number }>({ key, idx: 0 });
  const activeIdx = fallbackState.key === key ? fallbackState.idx : 0;
  const activeSrc = candidates[activeIdx] ?? null;
  const clean = resolved?.cleanName || normalizeOperatorName(name) || name;

  return (
    <span className={className} style={{ width: size, height: size }} title={clean}>
      {activeSrc ? (
        <img
          src={activeSrc}
          alt={clean}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFallbackState({ key, idx: activeIdx + 1 })}
        />
      ) : (
        <b>{clean.slice(0, 2)}</b>
      )}
    </span>
  );
}

function RadioNowPlaying({
  visible,
  isPlaying,
  enabled,
  activeTrackLabel,
  getPlaybackClock,
}: {
  visible: boolean;
  isPlaying: boolean;
  enabled: boolean;
  activeTrackLabel: string;
  getPlaybackClock: () => { currentTime: number; duration: number };
}) {
  const [clock, setClock] = useState({ currentTime: 0, duration: 0 });

  useEffect(() => {
    if (!visible || !isPlaying) {
      setClock({ currentTime: 0, duration: 0 });
      return;
    }
    const sync = () => setClock(getPlaybackClock());
    sync();
    const id = window.setInterval(sync, 1000);
    return () => window.clearInterval(id);
  }, [getPlaybackClock, isPlaying, visible]);

  const pct = isPlaying && clock.duration > 0
    ? Math.min(100, Math.round((clock.currentTime / clock.duration) * 100))
    : 0;

  return (
    <>
      <div className="d-radio-now">
        <Disc3 size={13} className={isPlaying && visible ? 'd-radio-spin' : ''} />
        <span className="d-radio-now-title">
          {isPlaying && activeTrackLabel
            ? activeTrackLabel
            : enabled
              ? '监听中 · 进入对应阶段自动切歌'
              : '电台待机 · 开启后自动按对局阶段切歌'}
        </span>
        {isPlaying && (
          <span className="d-radio-time">
            {fmtTime(clock.currentTime)} / {fmtTime(clock.duration)}
          </span>
        )}
      </div>

      {isPlaying && (
        <div className="d-radio-bar" aria-hidden="true">
          <i style={{ width: `${pct}%` }} />
        </div>
      )}
    </>
  );
}

interface Props {
  visible: boolean;
  radio: TacticalRadioController;
}

function shallowPropsEqual<T extends object>(prev: T, next: T): boolean {
  const prevKeys = Object.keys(prev) as Array<keyof T>;
  const nextKeys = Object.keys(next) as Array<keyof T>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
}

export const FunToolsView = React.memo(function FunToolsView({ visible, radio }: Props) {
  const [hasOpened, setHasOpened] = useState(visible);
  useEffect(() => {
    if (visible && !hasOpened) setHasOpened(true);
  }, [hasOpened, visible]);

  const [activeTab, setActiveTab] = useState<FunToolTab>('radio');
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<FunToolTab>>(() => new Set<FunToolTab>(['radio']));
  const [radioSubTab, setRadioSubTab] = useState<RadioSubTab>('phase');
  const [pickerTarget, setPickerTarget] = useState<TrackPickerTarget | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [busyUpload, setBusyUpload] = useState(false);
  const [confirmRestoreAll, setConfirmRestoreAll] = useState(false);
  const [showAddOpModal, setShowAddOpModal] = useState(false);
  const [opSearch, setOpSearch] = useState('');
  const [opTierFilter, setOpTierFilter] = useState<number | 'all'>('all');
  const pickerUploadInputRef = useRef<HTMLInputElement | null>(null);

  const { config } = radio;
  const anyCustomized = isRadioConfigCustomized(config);

  const addedOperatorKeySet = useMemo(
    () => new Set(config.operatorEntries.map(e => operatorEntryKey(e))),
    [config.operatorEntries],
  );

  const filteredOperators = useMemo(() => {
    if (!showAddOpModal) return [];
    const list = filterPactOperators(UNIQUE_PACT_OPERATORS, {
      selectedBonds: [],
      matchMode: 'or',
      query: opSearch,
      triggerKind: '全部',
      tier: opTierFilter,
      excludeBanned: false,
      bannedCovenants: [],
      sortBy: 'tier',
    });
    return [...list].sort((a, b) => (b.tier - a.tier) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }, [opSearch, opTierFilter, showAddOpModal]);

  useEffect(() => {
    if (!confirmRestoreAll) return;
    const timer = window.setTimeout(() => setConfirmRestoreAll(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmRestoreAll]);

  useEffect(() => {
    if (!anyCustomized || !visible || activeTab !== 'radio') {
      setConfirmRestoreAll(false);
    }
  }, [activeTab, anyCustomized, visible]);

  const switchTab = (next: FunToolTab) => {
    setVisitedTabs(prev => (prev.has(next) ? prev : new Set([...prev, next])));
    setActiveTab(next);
  };

  if (!hasOpened && !visible) return null;

  const stopLibraryPreview = () => {
    if (radio.previewTarget && (radio.previewTarget.kind === 'preset' || radio.previewTarget.kind === 'custom')) {
      radio.stopPreview();
    }
  };

  const handlePhaseFilePick = async (slotId: RadioSlotId, file: File | undefined | null) => {
    if (!file) return;
    setBusyUpload(true);
    try {
      await radio.uploadCustomTrack(slotId, file);
    } finally {
      setBusyUpload(false);
    }
  };

  const handleEventFilePick = async (eventSlotId: RadioEventSlotId, file: File | undefined | null) => {
    if (!file) return;
    setBusyUpload(true);
    try {
      await radio.uploadEventCustomTrack(eventSlotId, file);
    } finally {
      setBusyUpload(false);
    }
  };

  const handleOperatorFilePick = async (
    charId: string,
    slotKind: OperatorRadioSlotKind,
    file: File | undefined | null,
  ) => {
    if (!file) return;
    setBusyUpload(true);
    try {
      await radio.uploadOperatorCustomTrack(charId, slotKind, file);
    } finally {
      setBusyUpload(false);
    }
  };

  const handlePickerUpload = async (file: File | undefined | null) => {
    if (!file || !pickerTarget) return;
    setBusyUpload(true);
    try {
      let ok = false;
      if (pickerTarget.kind === 'slot') {
        ok = await radio.uploadCustomTrack(pickerTarget.slotId, file);
      } else if (pickerTarget.kind === 'event') {
        ok = await radio.uploadEventCustomTrack(pickerTarget.eventSlotId, file);
      } else {
        ok = await radio.uploadOperatorCustomTrack(pickerTarget.charId, pickerTarget.slotKind, file);
      }
      if (ok) {
        stopLibraryPreview();
        setPickerTarget(null);
      }
    } finally {
      setBusyUpload(false);
    }
  };

  const handlePickerSelectPreset = (presetId: RadioPresetId) => {
    if (!pickerTarget) return;
    if (pickerTarget.kind === 'slot') {
      radio.selectPreset(pickerTarget.slotId, presetId);
    } else if (pickerTarget.kind === 'event') {
      radio.selectEventPreset(pickerTarget.eventSlotId, presetId);
    } else {
      radio.selectOperatorPreset(pickerTarget.charId, pickerTarget.slotKind, presetId);
    }
    stopLibraryPreview();
    setPickerTarget(null);
  };

  const handlePickerSelectCustom = (trackId: string) => {
    if (!pickerTarget) return;
    if (pickerTarget.kind === 'slot') {
      radio.selectCustomTrack(pickerTarget.slotId, trackId);
    } else if (pickerTarget.kind === 'event') {
      radio.selectEventCustomTrack(pickerTarget.eventSlotId, trackId);
    } else {
      radio.selectOperatorCustomTrack(pickerTarget.charId, pickerTarget.slotKind, trackId);
    }
    stopLibraryPreview();
    setPickerTarget(null);
  };

  // Resolve active picker dialog metadata & selected state
  const pickerView = (() => {
    if (!pickerTarget) return null;
    if (pickerTarget.kind === 'slot') {
      const meta = getSlotMeta(pickerTarget.slotId);
      const cfg = config.slots[pickerTarget.slotId];
      return {
        title: `选择 BGM · ${meta.code} ${meta.title}`,
        defaultPreset: meta.defaultPreset as RadioPresetId | null,
        selectedSource: cfg.source as 'none' | 'preset' | 'custom',
        selectedPresetId: cfg.presetId as RadioPresetId | undefined,
        selectedCustomTrackId: cfg.customTrackId,
        canRestorePhaseDefault: isSlotCustomized(pickerTarget.slotId, cfg),
        canClearOptional: false,
      };
    }
    if (pickerTarget.kind === 'event') {
      const meta = getEventSlotMeta(pickerTarget.eventSlotId);
      const cfg = config.eventSlots[pickerTarget.eventSlotId];
      return {
        title: `选择音频 · ${meta.code} ${meta.title}`,
        defaultPreset: null,
        selectedSource: cfg.source,
        selectedPresetId: cfg.presetId,
        selectedCustomTrackId: cfg.customTrackId,
        canRestorePhaseDefault: false,
        canClearOptional: isOptionalSlotCustomized(cfg),
      };
    }
    const entry = config.operatorEntries.find(e => e.charId === pickerTarget.charId);
    if (!entry) return null;
    const sMeta = getOperatorSlotMeta(pickerTarget.slotKind);
    const cfg = entry.slots[pickerTarget.slotKind];
    return {
      title: `选择专属曲 · ${entry.name} · ${sMeta.code} ${sMeta.title}`,
      defaultPreset: null,
      selectedSource: cfg.source,
      selectedPresetId: cfg.presetId,
      selectedCustomTrackId: cfg.customTrackId,
      canRestorePhaseDefault: false,
      canClearOptional: isOptionalSlotCustomized(cfg),
    };
  })();

  return (
    <div className="d-ref-shell d-fun-shell" hidden={!visible}>
      <div className="d-ref-subnav">
        <div className="d-fun-tabs" role="tablist" aria-label="趣味工具列表">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'radio'}
            onClick={() => switchTab('radio')}
          >
            <Radio size={14} />
            <span>战术电台 · 动态 BGM</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'storage'}
            onClick={() => switchTab('storage')}
          >
            <HardDrive size={14} />
            <span>存储迁移 · C 盘清理</span>
          </button>
        </div>
      </div>

      {visitedTabs.has('radio') && (
        <div className="d-ref-body d-fun-scroll" hidden={activeTab !== 'radio'}>
          <p className="d-radio-tip" role="note">
            <VolumeX size={14} className="d-radio-tip-ico" aria-hidden="true" />
            <span>
              <strong>提示：</strong>使用前请先在明日方舟设置中将游戏内置 BGM 音量调至 0%，避免双音轨叠音。
            </span>
          </p>

          {/* Compact Master Bar */}
          <section className={`d-panel d-radio-console${config.enabled ? ' is-armed' : ''}`} aria-label="战术电台总控">
            <div className="d-radio-console-left">
              <button
                type="button"
                className={`d-radio-power${config.enabled ? ' is-on' : ''}`}
                aria-pressed={config.enabled}
                onClick={() => radio.setEnabled(!config.enabled)}
              >
                <Power size={15} />
                <span>{config.enabled ? '电台已开启' : '开启战术电台'}</span>
              </button>

              <div className="d-radio-status">
                <div className="d-radio-status-row">
                  <span className="d-radio-phase-chip" data-phase={radio.livePhase}>
                    <span className="d-dot" aria-hidden="true" />
                    {phaseDisplayLabel(radio.livePhase)}
                  </span>
                  {radio.activeSourceBadge && !radio.previewTarget && (
                    <span
                      className="d-radio-source-chip"
                      data-source={radio.activeEventSlot ? 'event' : 'operator'}
                    >
                      <Sparkles size={11} aria-hidden="true" />
                      {radio.activeSourceBadge}
                    </span>
                  )}
                  {radio.isAllyKoDucking && (
                    <span className="d-radio-duck-chip">
                      闪避压音 25%
                    </span>
                  )}
                  {!radio.isAllyKoDucking && radio.isSfxDucking && (
                    <span className="d-radio-duck-chip">
                      提示压音 50%
                    </span>
                  )}
                  {radio.previewTarget && (
                    <button
                      type="button"
                      className="d-radio-preview-tag"
                      onClick={radio.stopPreview}
                      title="点击停止试听，交回自动阶段监听"
                    >
                      <Square size={10} />
                      停止试听
                    </button>
                  )}
                </div>

                <RadioNowPlaying
                  visible={visible && activeTab === 'radio'}
                  isPlaying={radio.isPlaying}
                  enabled={config.enabled}
                  activeTrackLabel={radio.activeTrackLabel}
                  getPlaybackClock={radio.getPlaybackClock}
                />
              </div>
            </div>

            <div className="d-radio-console-right">
              <label className="d-radio-vol" aria-label="电台总音量">
                <button
                  type="button"
                  className="d-icon"
                  title={config.volume > 0 ? '静音' : '恢复音量'}
                  onClick={() => radio.setVolume(config.volume > 0 ? 0 : 0.65)}
                >
                  {config.volume > 0 ? <Volume2 size={14} /> : <VolumeX size={14} />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(config.volume * 100)}
                  onChange={e => radio.setVolume(Number(e.target.value) / 100)}
                />
                <span>{Math.round(config.volume * 100)}%</span>
              </label>

              <button
                type="button"
                className="d-button d-small"
                onClick={() => radio.setCrossfadeMs(config.crossfadeMs > 0 ? 0 : 800)}
                title="切歌时平滑淡入淡出过渡"
              >
                {config.crossfadeMs > 0 ? `淡入 ${(config.crossfadeMs / 1000).toFixed(1)}s` : '直切'}
              </button>

              {anyCustomized && (
                confirmRestoreAll ? (
                  <span className="d-radio-confirm-group" role="group" aria-label="确认全部还原">
                    <button
                      type="button"
                      className="d-button d-small d-radio-confirm-danger"
                      onClick={() => {
                        setConfirmRestoreAll(false);
                        void radio.restoreAllDefaults();
                      }}
                      title="再次点击将清空全部本地曲库、事件槽位与干员专属配置并还原默认"
                    >
                      <RotateCcw size={12} />
                      <span>确认清空全部？</span>
                    </button>
                    <button
                      type="button"
                      className="d-button d-small"
                      onClick={() => setConfirmRestoreAll(false)}
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="d-button d-small"
                    onClick={() => setConfirmRestoreAll(true)}
                    title="清空全部本地曲库、事件槽位及干员专属曲并还原默认配置"
                  >
                    <RotateCcw size={12} />
                    <span>全部还原</span>
                  </button>
                )
              )}
            </div>
            <RadioTransfer radio={radio} />
          </section>

          {radio.error && (
            <p className="d-radio-error" role="alert">
              {radio.error}
            </p>
          )}

          {/* 3-Tab Radio Configuration (Default: 01 阶段底曲 | 02 关键事件提示音 | 03 干员专属处决曲) */}
          <div className="d-radio-subtabs" role="tablist" aria-label="战术电台配置页签">
            <button
              type="button"
              role="tab"
              aria-selected={radioSubTab === 'phase'}
              onClick={() => setRadioSubTab('phase')}
            >
              <span className="d-radio-subtab-title">01 阶段底曲</span>
              <span className="d-radio-subtab-pill">01~04 + 事件音</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={radioSubTab === 'sfx'}
              onClick={() => setRadioSubTab('sfx')}
            >
              <span className="d-radio-subtab-title">02 关键事件提示音</span>
              <span className={`d-radio-subtab-pill${radio.eventSfx.config.enabled ? ' is-on' : ''}`}>
                {radio.eventSfx.config.enabled
                  ? `已开启 · ${Object.values(radio.eventSfx.config.rules).filter(r => r.enabled).length}/6`
                  : '默认关闭'}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={radioSubTab === 'operator'}
              onClick={() => setRadioSubTab('operator')}
            >
              <span className="d-radio-subtab-title">03 干员专属处决曲</span>
              <span className={`d-radio-subtab-pill${config.operatorBgmEnabled ? ' is-on' : ''}`}>
                {config.operatorBgmEnabled ? `已开启 · ${config.operatorEntries.length} 人` : '默认关闭'}
              </span>
            </button>
          </div>

          {/* Sub-Tab 1: Phase Slots (01~04) + Event Slots (E1/E2) */}
          {radioSubTab === 'phase' && (
            <>
              <section className="d-radio-grid" aria-label="阶段 BGM 与事件槽位配置">
                {RADIO_SLOTS.map(meta => {
                  const slot = config.slots[meta.id];
                  const customized = isSlotCustomized(meta.id, slot);
                  const isPreviewing = radio.previewSlot === meta.id;
                  const isLiveActive = radio.activeSlot === meta.id && radio.isPlaying;
                  const dragKey = `slot:${meta.id}`;
                  const isDrag = dragOverKey === dragKey;
                  const presetMeta = getPresetMeta(slot.presetId);
                  const trackTitle = slot.source === 'custom' && slot.customName
                    ? slot.customName
                    : `${presetMeta.shortLabel} · ${presetMeta.title}`;
                  const trackSub = slot.source === 'custom'
                    ? `本地上传${slot.customSize ? ` · ${fmtBytes(slot.customSize)}` : ''}`
                    : presetMeta.tag;

                  return (
                    <article
                      key={meta.id}
                      className={`d-panel d-radio-card is-accent-${meta.accent}${slot.enabled ? '' : ' is-off'}${isLiveActive ? ' is-playing' : ''}${isDrag ? ' is-dragover' : ''}`}
                      onDragOver={e => {
                        e.preventDefault();
                        if (dragOverKey !== dragKey) setDragOverKey(dragKey);
                      }}
                      onDragLeave={() => {
                        if (dragOverKey === dragKey) setDragOverKey(null);
                      }}
                      onDrop={e => {
                        e.preventDefault();
                        setDragOverKey(null);
                        const file = e.dataTransfer.files?.[0];
                        void handlePhaseFilePick(meta.id, file);
                      }}
                    >
                      <header className="d-radio-card-head">
                        <div className="d-radio-card-title">
                          <span className="d-radio-slot-code">{meta.code}</span>
                          <h3>{meta.title}</h3>
                          {isLiveActive && <span className="d-radio-live-badge">{isPreviewing ? '试听中' : '播放中'}</span>}
                        </div>
                        <label className="d-radio-switch">
                          <input
                            type="checkbox"
                            checked={slot.enabled}
                            onChange={e => radio.setSlotEnabled(meta.id, e.target.checked)}
                          />
                          <span>{slot.enabled ? '启用' : '关闭'}</span>
                        </label>
                      </header>

                      <p className="d-radio-card-desc">{meta.triggerDesc}</p>

                      <div className="d-radio-picker-row">
                        <button
                          type="button"
                          className={`d-radio-track-btn${slot.source === 'custom' ? ' is-custom' : ''}`}
                          onClick={() => setPickerTarget({ kind: 'slot', slotId: meta.id })}
                          title="点击展开 BGM 列表选择内置曲目或上传本地歌曲（也支持直接拖入音频文件）"
                        >
                          <Music2 size={15} className="d-radio-track-ico" />
                          <span className="d-radio-track-meta">
                            <strong>{trackTitle}</strong>
                            <small>{trackSub}</small>
                          </span>
                          <span className="d-radio-track-choose">
                            选择 BGM
                            <ChevronDown size={13} />
                          </span>
                        </button>

                        <button
                          type="button"
                          className={`d-button d-radio-play-btn${isPreviewing ? ' d-primary' : ''}`}
                          onClick={() => radio.togglePreview(meta.id)}
                          title={isPreviewing ? '停止试听' : '试听当前槽位 BGM'}
                          aria-label={isPreviewing ? `停止试听 ${meta.title}` : `试听 ${meta.title}`}
                        >
                          {isPreviewing ? <Square size={13} /> : <Play size={13} />}
                        </button>

                        {customized && (
                          <button
                            type="button"
                            className="d-button d-radio-play-btn"
                            onClick={() => void radio.restoreSlotDefault(meta.id)}
                            title={`还原默认（${getPresetMeta(meta.defaultPreset).title}）`}
                            aria-label={`还原 ${meta.title} 默认配置`}
                          >
                            <RotateCcw size={13} />
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}

                {RADIO_EVENT_SLOTS.map(meta => {
                  const slot = config.eventSlots[meta.id];
                  const { title: trackTitle, sub: trackSub, hasTrack } = formatOptionalSlotDisplay(
                    slot,
                    '未配置音频（默认置空）',
                    '点击选择或直接拖入本地音频',
                  );
                  const isPreviewing = radio.previewTarget?.kind === 'event' && radio.previewTarget.id === meta.id;
                  const isLiveActive = (meta.id === 'selfKo' && radio.activeEventSlot === 'selfKo' && radio.isPlaying)
                    || (meta.id === 'allyKo' && radio.isAllyKoDucking)
                    || (isPreviewing && radio.isPlaying);
                  const liveBadgeText = isPreviewing
                    ? '试听中'
                    : meta.id === 'allyKo' && radio.isAllyKoDucking
                      ? '闪避提示'
                      : '播放中';
                  const dragKey = `event:${meta.id}`;
                  const isDrag = dragOverKey === dragKey;
                  const isOn = slot.enabled && hasTrack;

                  return (
                    <article
                      key={meta.id}
                      className={`d-panel d-radio-card is-accent-${meta.accent}${isOn ? '' : ' is-off'}${isLiveActive ? ' is-playing' : ''}${isDrag ? ' is-dragover' : ''}`}
                      onDragOver={e => {
                        e.preventDefault();
                        if (dragOverKey !== dragKey) setDragOverKey(dragKey);
                      }}
                      onDragLeave={() => {
                        if (dragOverKey === dragKey) setDragOverKey(null);
                      }}
                      onDrop={e => {
                        e.preventDefault();
                        setDragOverKey(null);
                        const file = e.dataTransfer.files?.[0];
                        void handleEventFilePick(meta.id, file);
                      }}
                    >
                      <header className="d-radio-card-head">
                        <div className="d-radio-card-title">
                          <span className="d-radio-slot-code">{meta.code}</span>
                          <h3>{meta.title}</h3>
                          {isLiveActive && <span className="d-radio-live-badge">{liveBadgeText}</span>}
                        </div>
                        <label className="d-radio-switch">
                          <input
                            type="checkbox"
                            checked={isOn}
                            onChange={e => {
                              if (e.target.checked && !hasTrack) {
                                setPickerTarget({ kind: 'event', eventSlotId: meta.id });
                                return;
                              }
                              radio.setEventSlotEnabled(meta.id, e.target.checked);
                            }}
                          />
                          <span>{isOn ? '启用' : '关闭'}</span>
                        </label>
                      </header>

                      <p className="d-radio-card-desc">{meta.triggerDesc}</p>

                      <div className="d-radio-picker-row">
                        <button
                          type="button"
                          className={`d-radio-track-btn${hasTrack ? (slot.source === 'custom' ? ' is-custom' : '') : ' is-empty'}`}
                          onClick={() => setPickerTarget({ kind: 'event', eventSlotId: meta.id })}
                          title="点击选择曲目或上传本地音频（支持直接拖入 MP3 / WAV / OGG / FLAC）"
                        >
                          <Music2 size={15} className="d-radio-track-ico" />
                          <span className="d-radio-track-meta">
                            <strong>{trackTitle}</strong>
                            <small>{trackSub}</small>
                          </span>
                          <span className="d-radio-track-choose">
                            {hasTrack ? '更换音频' : '选择音频'}
                            <ChevronDown size={13} />
                          </span>
                        </button>

                        {hasTrack && (
                          <button
                            type="button"
                            className={`d-button d-radio-play-btn${isPreviewing ? ' d-primary' : ''}`}
                            onClick={() => radio.togglePreviewEvent(meta.id)}
                            title={isPreviewing ? '停止试听' : `试听 ${meta.title}`}
                            aria-label={isPreviewing ? `停止试听 ${meta.title}` : `试听 ${meta.title}`}
                          >
                            {isPreviewing ? <Square size={13} /> : <Play size={13} />}
                          </button>
                        )}

                        {hasTrack && (
                          <button
                            type="button"
                            className="d-button d-radio-play-btn"
                            onClick={() => radio.clearEventSlot(meta.id)}
                            title="置空并关闭此槽位"
                            aria-label={`置空 ${meta.title}`}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </section>

              <p className="d-radio-foot-note">
                外置对局阶段联动播放器，不修改任何游戏文件 · 支持直接将 MP3 / WAV / OGG / FLAC 拖入任意槽位
              </p>
            </>
          )}

          {/* Sub-Tab 2: Key Match Event SFX Triggers (Default OFF) */}
          {radioSubTab === 'sfx' && (
            <TacticalEventSfxPanel controller={radio.eventSfx} hasBgm />
          )}

          {/* Sub-Tab 3: Operator Exclusive Execution Tracks */}
          {radioSubTab === 'operator' && (
            <>
              <section className="d-panel d-radio-op-bar" aria-label="干员专属处决曲宏观控制">
                <button
                  type="button"
                  className={`d-radio-op-master${config.operatorBgmEnabled ? ' is-on' : ''}`}
                  aria-pressed={config.operatorBgmEnabled}
                  onClick={() => radio.setOperatorBgmEnabled(!config.operatorBgmEnabled)}
                >
                  <Power size={14} />
                  <span>
                    {config.operatorBgmEnabled
                      ? '干员专属处决曲：已开启'
                      : '干员专属处决曲：已关闭（点击一键启动）'}
                  </span>
                </button>

                <div className="d-radio-hold-group" role="group" aria-label="Boss 榜一稳居时长设置">
                  <span className="d-radio-hold-label">Boss 榜一稳居时长：</span>
                  <div className="d-radio-hold-seg">
                    {BOSS_TOP1_HOLD_OPTIONS.map(sec => (
                      <button
                        key={sec}
                        type="button"
                        aria-pressed={config.bossTop1HoldSec === sec}
                        onClick={() => radio.setBossTop1HoldSec(sec)}
                      >
                        {sec === 10 ? '10s (默认)' : `${sec}s`}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  className="d-button d-primary d-radio-op-add-btn"
                  onClick={() => {
                    setOpSearch('');
                    setOpTierFilter('all');
                    setShowAddOpModal(true);
                  }}
                >
                  <Plus size={14} />
                  <span>添加配置干员</span>
                </button>
              </section>

              {config.operatorEntries.length === 0 ? (
                <section className="d-panel d-radio-op-empty" aria-label="干员专属曲空列表提示">
                  <div className="d-radio-op-empty-body">
                    <Sparkles size={18} className="d-radio-op-empty-ico" aria-hidden="true" />
                    <div className="d-radio-op-empty-text">
                      <strong>尚未配置干员专属处决曲（默认关闭且列表为空）</strong>
                      <p>
                        点击上方「+ 添加配置干员」即可为干员独立绑定「① Boss 榜一 / ② 升精锐 / ③ 上阵」三档专属音频（新添干员三槽位默认置空不启用，不干扰常规底曲）。其中「Boss 榜一稳居时长」指首领战本方该干员总输出稳居全场第 1 达设定秒数时切入处决曲，并自动驻留至少 20 秒防止伤害交替频繁切歌。
                      </p>
                    </div>
                  </div>
                </section>
              ) : (
                <section className="d-radio-op-list" aria-label="已配置干员专属曲列表">
                  {config.operatorEntries.map((entry, idx) => {
                    const opMeta = findOperatorMeta(entry.charId, entry.name);
                    const tierText = opMeta ? `${ROMAN_TIER[opMeta.tier] ?? opMeta.tier} 阶` : '';
                    const bondText = opMeta
                      ? (opMeta.isAssist ? `自选外援 · ${opMeta.bonds.join(' / ')}` : opMeta.bonds.join(' / '))
                      : '实时抓包匹配';
                    const metaSummary = [tierText, bondText].filter(Boolean).join(' · ');
                    const isOpLive = radio.activeOperatorPlayback?.charId === entry.charId && radio.isPlaying;
                    const isOpPreview = radio.previewTarget?.kind === 'operator'
                      && radio.previewTarget.charId === entry.charId;

                    return (
                      <article
                        key={entry.charId || entry.name}
                        className={`d-panel d-radio-op-card${isOpLive ? ' is-playing' : ''}${config.operatorBgmEnabled ? '' : ' is-macro-off'}`}
                      >
                        <header className="d-radio-op-head">
                          <div className="d-radio-op-ident">
                            <OperatorSquareAvatar
                              name={entry.name}
                              size={38}
                              className="d-radio-op-avatar"
                              eager
                            />
                            <div className="d-radio-op-ident-text">
                              <div className="d-radio-op-name-row">
                                <h3>{entry.name}</h3>
                                {isOpLive && (
                                  <span className="d-radio-live-badge">
                                    {isOpPreview ? '试听中' : '播放中'}
                                  </span>
                                )}
                              </div>
                              <small className="d-radio-op-meta">{metaSummary}</small>
                            </div>
                          </div>

                          <div className="d-radio-op-actions">
                            {config.operatorEntries.length > 1 && (
                              <span className="d-radio-op-order-group" role="group" aria-label={`调整 ${entry.name} 优先级顺序`}>
                                <button
                                  type="button"
                                  className="d-button d-small d-radio-op-order-btn"
                                  disabled={idx === 0}
                                  onClick={() => radio.moveOperatorEntry(entry.charId, 'up')}
                                  title="上移优先级（同帧触发时靠前者优先）"
                                  aria-label={`上移 ${entry.name}`}
                                >
                                  <ArrowUp size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="d-button d-small d-radio-op-order-btn"
                                  disabled={idx === config.operatorEntries.length - 1}
                                  onClick={() => radio.moveOperatorEntry(entry.charId, 'down')}
                                  title="下移优先级（同帧触发时靠前者优先）"
                                  aria-label={`下移 ${entry.name}`}
                                >
                                  <ArrowDown size={12} />
                                </button>
                              </span>
                            )}
                            <button
                              type="button"
                              className="d-button d-small d-radio-op-remove-btn"
                              onClick={() => radio.removeOperatorEntry(entry.charId)}
                              title={`移除 ${entry.name} 的专属曲配置`}
                            >
                              <Trash2 size={12} />
                              <span>移除</span>
                            </button>
                          </div>
                        </header>

                        <div className="d-radio-op-slots">
                          {OPERATOR_SLOT_METAS.map(sMeta => {
                            const sub = entry.slots[sMeta.id];
                            const { title: trackTitle, sub: trackSub, hasTrack } = formatOptionalSlotDisplay(
                              sub,
                              '未配置（默认置空）',
                              '点击选歌或拖入音频',
                            );
                            const isSubOn = sub.enabled && hasTrack;
                            const isSubPreview = radio.previewTarget?.kind === 'operator'
                              && radio.previewTarget.charId === entry.charId
                              && radio.previewTarget.slotKind === sMeta.id;
                            const isSubLive = (
                              radio.activeOperatorPlayback?.charId === entry.charId
                              && radio.activeOperatorPlayback.slotKind === sMeta.id
                              && radio.isPlaying
                            ) || (isSubPreview && radio.isPlaying);
                            const dragKey = `op:${entry.charId}:${sMeta.id}`;
                            const isDrag = dragOverKey === dragKey;

                            return (
                              <div
                                key={sMeta.id}
                                className={`d-radio-op-slot${isSubOn ? '' : ' is-off'}${isSubLive ? ' is-playing' : ''}${isDrag ? ' is-dragover' : ''}`}
                                onDragOver={e => {
                                  e.preventDefault();
                                  if (dragOverKey !== dragKey) setDragOverKey(dragKey);
                                }}
                                onDragLeave={() => {
                                  if (dragOverKey === dragKey) setDragOverKey(null);
                                }}
                                onDrop={e => {
                                  e.preventDefault();
                                  setDragOverKey(null);
                                  const file = e.dataTransfer.files?.[0];
                                  void handleOperatorFilePick(entry.charId, sMeta.id, file);
                                }}
                              >
                                <div className="d-radio-op-slot-head">
                                  <span className="d-radio-op-slot-title">
                                    <b>{sMeta.code}</b>
                                    <span>{sMeta.title}</span>
                                    {isSubLive && (
                                      <span className="d-radio-live-badge">
                                        {isSubPreview ? '试听' : '播'}
                                      </span>
                                    )}
                                  </span>
                                  <label className="d-radio-switch is-compact">
                                    <input
                                      type="checkbox"
                                      checked={isSubOn}
                                      onChange={e => {
                                        if (e.target.checked && !hasTrack) {
                                          setPickerTarget({
                                            kind: 'operator',
                                            charId: entry.charId,
                                            operatorName: entry.name,
                                            slotKind: sMeta.id,
                                          });
                                          return;
                                        }
                                        radio.setOperatorSlotEnabled(entry.charId, sMeta.id, e.target.checked);
                                      }}
                                    />
                                    <span>{isSubOn ? '启用' : '未启用'}</span>
                                  </label>
                                </div>

                                <p className="d-radio-op-slot-hint">{sMeta.hint}</p>

                                <div className="d-radio-op-slot-row">
                                  <button
                                    type="button"
                                    className={`d-radio-op-track-btn${hasTrack ? (sub.source === 'custom' ? ' is-custom' : '') : ' is-empty'}`}
                                    onClick={() => setPickerTarget({
                                      kind: 'operator',
                                      charId: entry.charId,
                                      operatorName: entry.name,
                                      slotKind: sMeta.id,
                                    })}
                                    title="点击选择曲目或上传本地音频（支持直接拖入）"
                                  >
                                    <Music2 size={13} className="d-radio-track-ico" />
                                    <span className="d-radio-op-track-text">
                                      <strong>{trackTitle}</strong>
                                      <small>{trackSub}</small>
                                    </span>
                                  </button>

                                  {hasTrack && (
                                    <button
                                      type="button"
                                      className={`d-button d-small d-radio-op-icon-btn${isSubPreview ? ' d-primary' : ''}`}
                                      onClick={() => radio.togglePreviewOperator(entry.charId, sMeta.id)}
                                      title={isSubPreview ? '停止试听' : `试听 ${entry.name} ${sMeta.title}`}
                                      aria-label={isSubPreview ? `停止试听 ${entry.name} ${sMeta.title}` : `试听 ${entry.name} ${sMeta.title}`}
                                    >
                                      {isSubPreview ? <Square size={11} /> : <Play size={11} />}
                                    </button>
                                  )}

                                  {hasTrack && (
                                    <button
                                      type="button"
                                      className="d-button d-small d-radio-op-icon-btn"
                                      onClick={() => radio.clearOperatorSlot(entry.charId, sMeta.id)}
                                      title="置空并关闭此槽位"
                                      aria-label={`置空 ${entry.name} ${sMeta.title}`}
                                    >
                                      <X size={11} />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </article>
                    );
                  })}
                </section>
              )}

              <p className="d-radio-foot-note">
                触发优先级：E1 本方退场（单次）&gt; ① Boss 榜一（满阈值 + 20s 驻留锁）&gt; Boss 底曲 &gt; ② 升精锐（15s 锁）&gt; ③ 上阵（15s 锁）&gt; 常规阶段底曲 · 任意子槽位均支持直接拖入音频文件
              </p>
            </>
          )}

          {/* Unified Track Picker Modal (Phase Slots 01~04, Event Slots E1/E2, Operator Slots ①②③) */}
          {pickerTarget && pickerView && (
            <DesktopDialog
              title={pickerView.title}
              dialogClassName="d-bgm-picker-dialog"
              onClose={() => {
                stopLibraryPreview();
                setPickerTarget(null);
              }}
            >
              <div className="d-bgm-picker">
                <div className="d-bgm-picker-bar">
                  <input
                    ref={pickerUploadInputRef}
                    type="file"
                    accept="audio/*,.mp3,.wav,.ogg,.flac,.m4a"
                    hidden
                    onChange={e => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      void handlePickerUpload(file);
                    }}
                  />
                  <button
                    type="button"
                    className="d-button d-primary d-small"
                    disabled={busyUpload}
                    onClick={() => pickerUploadInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    <span>{busyUpload ? '正在保存…' : '上传本地歌曲（MP3 / WAV / OGG / FLAC）'}</span>
                  </button>

                  {pickerTarget.kind === 'slot' && pickerView.canRestorePhaseDefault && (
                    <button
                      type="button"
                      className="d-button d-small"
                      onClick={() => {
                        void radio.restoreSlotDefault(pickerTarget.slotId);
                        stopLibraryPreview();
                        setPickerTarget(null);
                      }}
                    >
                      <RotateCcw size={12} />
                      <span>还原该槽位默认</span>
                    </button>
                  )}

                  {pickerTarget.kind !== 'slot' && pickerView.canClearOptional && (
                    <button
                      type="button"
                      className="d-button d-small"
                      onClick={() => {
                        if (pickerTarget.kind === 'event') {
                          radio.clearEventSlot(pickerTarget.eventSlotId);
                        } else {
                          radio.clearOperatorSlot(pickerTarget.charId, pickerTarget.slotKind);
                        }
                        stopLibraryPreview();
                        setPickerTarget(null);
                      }}
                    >
                      <X size={12} />
                      <span>置空并关闭此槽位</span>
                    </button>
                  )}
                </div>

                <div className="d-bgm-picker-group">
                  <div className="d-bgm-picker-label">
                    本地上传曲库（{config.customTracks.length} 首 · 全槽位共用）
                  </div>
                  {config.customTracks.length === 0 ? (
                    <div className="d-bgm-empty">
                      暂无上传歌曲，点击上方「上传本地歌曲」添加后可分配给任意阶段、事件或干员槽位，自动本机保存。
                    </div>
                  ) : (
                    <div className="d-bgm-picker-list">
                      {config.customTracks.map(track => {
                        const selected = pickerView.selectedSource === 'custom'
                          && pickerView.selectedCustomTrackId === track.id;
                        const previewing = radio.previewTarget?.kind === 'custom'
                          && radio.previewTarget.id === track.id;
                        return (
                          <div key={track.id} className={`d-bgm-item${selected ? ' is-selected' : ''}`}>
                            <button
                              type="button"
                              className="d-bgm-item-main"
                              onClick={() => handlePickerSelectCustom(track.id)}
                            >
                              <span className="d-bgm-check" aria-hidden="true" />
                              <span className="d-bgm-item-text">
                                <strong title={track.name}>{track.name}</strong>
                                <small>本地曲库 · {fmtBytes(track.size)}</small>
                              </span>
                              {selected && <span className="d-bgm-sel-tag">已选用</span>}
                            </button>
                            <button
                              type="button"
                              className={`d-button d-small d-bgm-audition${previewing ? ' d-primary' : ''}`}
                              onClick={() => radio.togglePreviewTrack('custom', track.id)}
                              title={previewing ? '停止试听' : '试听此曲'}
                            >
                              {previewing ? <Square size={11} /> : <Play size={11} />}
                              <span>{previewing ? '停止' : '试听'}</span>
                            </button>
                            <button
                              type="button"
                              className="d-button d-small d-bgm-del"
                              onClick={() => void radio.deleteCustomTrack(track.id)}
                              title="从本地曲库删除此歌曲（同步清空所有引用槽位）"
                              aria-label={`删除 ${track.name}`}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="d-bgm-picker-group">
                  <div className="d-bgm-picker-label">内置默认曲目（{RADIO_PRESETS.length} 首）</div>
                  <div className="d-bgm-picker-list">
                    {RADIO_PRESETS.map(preset => {
                      const selected = pickerView.selectedSource === 'preset'
                        && pickerView.selectedPresetId === preset.id;
                      const previewing = radio.previewTarget?.kind === 'preset'
                        && radio.previewTarget.id === preset.id;
                      return (
                        <div key={preset.id} className={`d-bgm-item${selected ? ' is-selected' : ''}`}>
                          <button
                            type="button"
                            className="d-bgm-item-main"
                            onClick={() => handlePickerSelectPreset(preset.id)}
                          >
                            <span className="d-bgm-check" aria-hidden="true" />
                            <span className="d-bgm-item-text">
                              <strong>{preset.shortLabel} · {preset.title}</strong>
                              <small>{preset.tag}</small>
                            </span>
                            {selected && <span className="d-bgm-sel-tag">已选用</span>}
                            {pickerView.defaultPreset === preset.id && (
                              <span className="d-bgm-def-tag">推荐默认</span>
                            )}
                          </button>
                          <button
                            type="button"
                            className={`d-button d-small d-bgm-audition${previewing ? ' d-primary' : ''}`}
                            onClick={() => radio.togglePreviewTrack('preset', preset.id)}
                            title={previewing ? '停止试听' : '试听此曲'}
                          >
                            {previewing ? <Square size={11} /> : <Play size={11} />}
                            <span>{previewing ? '停止' : '试听'}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </DesktopDialog>
          )}

          {/* Add Operator Modal */}
          {showAddOpModal && (
            <DesktopDialog
              title="添加干员专属处决曲"
              dialogClassName="d-radio-op-dialog"
              onClose={() => setShowAddOpModal(false)}
            >
              <div className="d-radio-op-modal">
                <div className="d-radio-op-modal-tools">
                  <div className="d-radio-op-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="text"
                      value={opSearch}
                      onChange={e => setOpSearch(e.target.value)}
                      placeholder="搜索干员中文名、拼音、首字母或黑话（如 维什戴尔 / wsd / 暴躁铁皮）"
                      autoFocus
                    />
                    {opSearch && (
                      <button
                        type="button"
                        className="d-radio-op-search-clear"
                        onClick={() => setOpSearch('')}
                        aria-label="清空搜索"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  <div className="d-radio-op-tiers" role="group" aria-label="按等阶筛选干员">
                    {TIER_FILTER_OPTIONS.map(opt => (
                      <button
                        key={String(opt.value)}
                        type="button"
                        aria-pressed={opTierFilter === opt.value}
                        onClick={() => setOpTierFilter(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="d-radio-op-pick-grid" role="list" aria-label="可选干员列表">
                  {filteredOperators.length === 0 ? (
                    <p className="d-radio-op-pick-empty">未找到匹配干员，请尝试其他名称或等阶筛选。</p>
                  ) : (
                    filteredOperators.map((op, opIdx) => {
                      const key = op.charId || normalizeOperatorName(op.name);
                      const isAdded = addedOperatorKeySet.has(key);
                      const tierLabel = `${ROMAN_TIER[op.tier] ?? op.tier} 阶`;
                      const subLabel = op.isAssist
                        ? `${tierLabel} · 外援`
                        : `${tierLabel} · ${op.bonds.slice(0, 2).join('/')}`;

                      return (
                        <button
                          key={op.id}
                          type="button"
                          role="listitem"
                          className={`d-radio-op-pick-card${isAdded ? ' is-added' : ''}`}
                          aria-pressed={isAdded}
                          onClick={() => {
                            if (!isAdded) {
                              radio.addOperatorEntry(op.charId, op.name);
                            }
                            setShowAddOpModal(false);
                          }}
                          title={isAdded ? `${op.name} 已在配置列表中` : `添加 ${op.name} 并进入配置`}
                        >
                          <OperatorSquareAvatar
                            name={op.name}
                            size={36}
                            className="d-radio-op-pick-avatar"
                            eager={opIdx < 24}
                          />
                          <span className="d-radio-op-pick-meta">
                            <strong>{op.name}</strong>
                            <small>{subLabel}</small>
                          </span>
                          <span className="d-radio-op-pick-badge">
                            {isAdded ? (
                              <>
                                <Check size={11} />
                                已添加
                              </>
                            ) : (
                              '添加'
                            )}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </DesktopDialog>
          )}
        </div>
      )}

      {visitedTabs.has('storage') && (
        <div className="d-ref-body d-fun-scroll" hidden={activeTab !== 'storage'}>
          <StorageManagerPanel active={visible && activeTab === 'storage'} />
        </div>
      )}
    </div>
  );
}, (prev, next) => {
  if (!prev.visible && !next.visible) return true;
  if (prev.visible !== next.visible) return false;
  return shallowPropsEqual(prev, next);
});
