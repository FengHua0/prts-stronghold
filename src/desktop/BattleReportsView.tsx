// 青逝痕 Tenkinoko 制作
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, BarChart3, Crosshair, FileDown, Layers, ListTree, Radio, RotateCcw, ShieldCheck, Sparkles, Swords, X } from 'lucide-react';
import type { MetaCompGuide } from '../data/strongholdData';
import { defaultBossRound, isHiddenBossRound, readBattleReport, reportLeader, reportProgress, type PreviewRoundFilter } from './battleReportData';
import { BossDamage, DarkSelectMenu, LeaderInlineBar, MidgameGrowthAndAssistPanel } from './BattleReportPanels';
import { RoundMatrix } from './BattleReportRounds';
import { SpawnPreview } from './BattleReportSpawns';
import { BattleReportTelemetry } from './BattleReportTelemetry';
import { BattleReportDeckPool } from './BattleReportDeckPool';
import { BattleReportRoster } from './BattleReportRoster';
import { BattleReportExportDialog } from './BattleReportExportDialog';
import { NpcapSetupBanner } from './NpcapSetupBanner';
import { SeatTelemetryStrip } from './SeatTelemetryStrip';
import { ReportStorageButton } from './ReportStorageDialog';
import { useReportPersistence, type ReportStorageController } from './useReportPersistence';
import { isSoloStageMode } from './combatTelemetry';
import { isCombatRound, summarizeBattleReport, type ReportSummary } from './battleReportExport';
import { computeR1LoadoutMismatches } from './hudTelemetryViewModel';
import type { WorkshopLineup } from './lineupWorkshopModel';
import { hasCloneableSeat, WorkshopCloneFromReportModal } from './WorkshopCloneFromReportModal';
import { recordStorageId, reportWithPlayerNames, setReportPlayerNames, setReportSelfSeat, updateLiveReport, type BattleReportsBridge, type NpcapInstallState, type ReportFeed,
  type ReportRecords, type ReportSeat, type ReportStatus } from './battleReports';
import { CareerArchiveView } from './CareerArchiveView';
import { useCareerLedger } from './useCareerLedger';
import { PRODUCT_BRAND } from '../brand/productBrand';
import './battleReports.css';
import './careerArchive.css';

const STATUS: Record<ReportStatus, string> = {
  starting: '正在启动本地战报…',
  waiting: '等待 Windows 版明日方舟启动',
  connecting: '游戏已启动，等待对局连接',
  listening: '本地采集中',
  permission: `实时采集需要以管理员身份运行 ${PRODUCT_BRAND.shortName}；已有历史战局可在左上角切换查阅或导出。`,
  paused: '实时采集已暂停',
  unavailable: '未能在当前网络上采集。已有历史战局仍可查阅或导出。',
  incompatible: '当前游戏数据未能识别。已有历史战局仍可查阅或导出。',
  failed: `本地战报组件未启动，请重启 ${PRODUCT_BRAND.shortName}。`,
};
const TABS = { rounds: '实时战报', deck: '当局牌库', telemetry: '伤害统计', boss: 'Boss 伤害', preview: '出怪预告' } as const;
const TAB_ICONS = { rounds: Activity, deck: Layers, telemetry: BarChart3, boss: Swords, preview: ListTree };
const shortStatus: Record<ReportStatus, string> = { starting: '启动中', waiting: '等待游戏', connecting: '等待对局',
  listening: '采集中', permission: '需要权限', paused: '已暂停', unavailable: '采集不可用', incompatible: '数据未识别', failed: '启动失败' };
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
export type SharedReportTab = keyof typeof TABS;
type Tab = SharedReportTab;
export interface SharedReportViewState {
  openedKey: string | null;
  setOpenedKey: React.Dispatch<React.SetStateAction<string | null>>;
  tab: SharedReportTab;
  setTab: React.Dispatch<React.SetStateAction<SharedReportTab>>;
  perspective: { key: string; seat: ReportSeat } | null;
  setPerspective: React.Dispatch<React.SetStateAction<{ key: string; seat: ReportSeat } | null>>;
  bossFilter: { key: string; round: number } | null;
  setBossFilter: React.Dispatch<React.SetStateAction<{ key: string; round: number } | null>>;
  previewFilter: { key: string; round: PreviewRoundFilter } | null;
  setPreviewFilter: React.Dispatch<React.SetStateAction<{ key: string; round: PreviewRoundFilter } | null>>;
}

const ReportTabPanel = React.memo(
  function ReportTabPanel({ active, children }: { active: boolean; children: React.ReactNode }) {
    return <div className="d-report-tab-panel" hidden={!active}>{children}</div>;
  },
  (prev, next) => !prev.active && !next.active,
);

function shallowPropsEqual<T extends object>(prev: T, next: T): boolean {
  const prevKeys = Object.keys(prev) as Array<keyof T>;
  const nextKeys = Object.keys(next) as Array<keyof T>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
}

function BattleReportsViewInner({
  api,
  visible,
  sourceLabel,
  suggestedOperatorNames = [],
  suggestedEquipNames = [],
  compTitle = '',
  activeCompId,
  guideLocked = false,
  activeComp,
  activeWorkshopLineup,
  compTargetIds,
  resolvedTargetIds,
  onOpenShopTargets,
  onCloneLineupSaved,
  onCloneLineupEdit,
  shared,
  sharedView,
}: {
  api: BattleReportsBridge;
  visible: boolean;
  sourceLabel?: string;
  suggestedOperatorNames?: string[];
  suggestedEquipNames?: string[];
  compTitle?: string;
  activeCompId?: string;
  guideLocked?: boolean;
  activeComp?: MetaCompGuide;
  activeWorkshopLineup?: WorkshopLineup | null;
  compTargetIds?: readonly string[];
  resolvedTargetIds?: readonly string[];
  onOpenShopTargets?: () => void;
  onCloneLineupSaved?: (lineup: WorkshopLineup) => void;
  onCloneLineupEdit?: (lineup: WorkshopLineup) => void;
  shared?: {
    records: ReportRecords;
    setRecords: React.Dispatch<React.SetStateAction<ReportRecords>>;
    storage?: ReportStorageController;
    status: ReportStatus;
    npcapInstalled?: boolean;
    npcapInstall?: NpcapInstallState;
    failureReason?: string;
    restarting?: boolean;
  };
  sharedView?: SharedReportViewState;
}) {
  const [hasOpened, setHasOpened] = useState(visible);
  useEffect(() => {
    if (visible && !hasOpened) setHasOpened(true);
  }, [hasOpened, visible]);
  const [localRecords, setLocalRecords] = useState<ReportRecords>({ history: [] });
  const localStorageCtrl = useReportPersistence({ records: localRecords, setRecords: setLocalRecords, disabled: Boolean(shared) });
  const storage = shared?.storage ?? localStorageCtrl;
  const [localOpenedKey, setLocalOpenedKey] = useState<string | null>(null);
  const openedKey = sharedView ? sharedView.openedKey : localOpenedKey;
  const setOpenedKey = sharedView ? sharedView.setOpenedKey : setLocalOpenedKey;
  const [domainMode, setDomainMode] = useState<'match' | 'career'>('match');
  const [localTab, setLocalTab] = useState<Tab>('rounds');
  const tab = sharedView ? sharedView.tab : localTab;
  const setTab = sharedView ? sharedView.setTab : setLocalTab;
  const [localPreviewFilter, setLocalPreviewFilter] = useState<{ key: string; round: PreviewRoundFilter } | null>(null);
  const previewFilter = sharedView ? sharedView.previewFilter : localPreviewFilter;
  const setPreviewFilter = sharedView ? sharedView.setPreviewFilter : setLocalPreviewFilter;
  const [localStatus, setLocalStatus] = useState<ReportStatus>('starting');
  const [localFailureReason, setLocalFailureReason] = useState('');
  const [localRestarting, setLocalRestarting] = useState(false);
  const [localNpcapInstalled, setLocalNpcapInstalled] = useState<boolean | undefined>(undefined);
  const [localNpcapInstall, setLocalNpcapInstall] = useState<NpcapInstallState | undefined>(undefined);
  const [localPerspective, setLocalPerspective] = useState<{ key: string; seat: ReportSeat } | null>(null);
  const perspective = sharedView ? sharedView.perspective : localPerspective;
  const setPerspective = sharedView ? sharedView.setPerspective : setLocalPerspective;
  const [localBossFilter, setLocalBossFilter] = useState<{ key: string; round: number } | null>(null);
  const bossFilter = sharedView ? sharedView.bossFilter : localBossFilter;
  const setBossFilter = sharedView ? sharedView.setBossFilter : setLocalBossFilter;
  const [exported, setExported] = useState<ReportSummary | null>(null);
  const [cloneOpen, setCloneOpen] = useState(false);
  useEffect(() => {
    if (!visible) {
      setExported(null);
      setCloneOpen(false);
    }
  }, [visible]);
  const [r1GuardDismissedKey, setR1GuardDismissedKey] = useState<string | null>(null);
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<Tab>>(() => new Set<Tab>([tab]));
  const reportPageRef = useRef<HTMLElement>(null);
  const reportBodyRef = useRef<HTMLDivElement>(null);
  const tabScrollTopRef = useRef<Partial<Record<Tab, { page: number; body: number }>>>({});

  const records = shared ? shared.records : localRecords;
  const setRecords = shared ? shared.setRecords : setLocalRecords;
  const prevLiveKeyRef = useRef<string | undefined>(records.live?.key);
  const careerLedger = useCareerLedger({ records, storageDir: storage.config?.dir });
  const availableReportIds = useMemo(() => {
    const ids = new Set<string>();
    if (records.live) ids.add(recordStorageId(records.live));
    for (const item of records.history) ids.add(recordStorageId(item));
    return ids;
  }, [records.history, records.live]);
  const status = shared ? shared.status : localStatus;
  const failureReason = shared ? (shared.failureReason ?? '') : localFailureReason;
  const restarting = shared ? Boolean(shared.restarting) : localRestarting;
  const npcapInstalled = shared ? shared.npcapInstalled : localNpcapInstalled;
  const npcapInstall = shared ? shared.npcapInstall : localNpcapInstall;

  useEffect(() => {
    if (shared) return;
    let changed = false;
    let mounted = true;
    let latest: unknown;
    let latestRun: number | undefined;
    const accept = (feed: ReportFeed) => {
      setLocalStatus(feed.status);
      setLocalFailureReason(feed.failureReason ?? '');
      setLocalRestarting(Boolean(feed.restarting));
      if (feed.npcapInstalled !== undefined) setLocalNpcapInstalled(feed.npcapInstalled);
      if (feed.npcapInstall !== undefined) setLocalNpcapInstall(feed.npcapInstall);
      if (latest === feed.report && latestRun === feed.reportRun) return;
      latest = feed.report;
      latestRun = feed.reportRun;
      try {
        const report = feed.report === null ? null : readBattleReport(feed.report, { assumeCurrentSeason: true });
        const seenAt = Date.now();
        setLocalRecords(previous => updateLiveReport(previous, report, feed.reportRun, seenAt));
      } catch { setLocalStatus('incompatible'); }
    };
    const remove = api.onState(feed => { changed = true; accept(feed); });
    void api.getState().then(feed => { if (mounted && !changed) accept(feed); }).catch(() => {
      if (mounted && !changed) setLocalStatus('failed');
    });
    return () => { mounted = false; remove(); };
  }, [api, shared]);

  // 当实时对局结束/玩家阵亡断连归档进 history 时，自动停留展示刚结束的对局复盘，绝不瞬间清空白屏；
  // 等新对局开打产生新 live key 时，自动切回新实时局。
  useEffect(() => {
    const prevKey = prevLiveKeyRef.current;
    const nextKey = records.live?.key;
    if (prevKey && !nextKey) {
      setOpenedKey(current => (current === null || current === prevKey ? prevKey : current));
    } else if (!prevKey && nextKey) {
      setOpenedKey(null);
    } else if (prevKey && nextKey && prevKey !== nextKey) {
      setOpenedKey(null);
    }
    prevLiveKeyRef.current = nextKey;
  }, [records.live?.key]);

  const opened = openedKey === records.live?.key ? records.live : records.history.find(entry => entry.key === openedKey);
  const entry = opened ?? records.live ?? records.history[0];
  const report = entry && reportWithPlayerNames(entry);
  const key = entry?.key ?? '';
  const replay = Boolean(entry && entry.key !== records.live?.key);
  const liveView = status === 'listening' && Boolean(records.live && entry?.key === records.live.key);
  const canExport = Boolean(report && (report.rounds.some(isCombatRound) || (report.telemetry?.operators.length ?? 0) > 0));
  const exportReason = '尚无实战回合，不能导出战报文档。';
  const isFullMode = PRODUCT_BRAND.mode === 'full';
  const canClone = isFullMode && hasCloneableSeat(report);
  const cloneReason = '需至少有 1 个席位含 3 名及以上干员后才可复刻。';
  const r1LoadoutMismatches = useMemo(
    () => computeR1LoadoutMismatches({
      report,
      liveView,
      guideLocked: Boolean(guideLocked),
      workshopLineup: activeWorkshopLineup,
      comp: activeComp,
    }),
    [activeComp, activeWorkshopLineup, guideLocked, liveView, report],
  );
  const showR1LoadoutGuard = isFullMode && r1LoadoutMismatches.length > 0 && r1GuardDismissedKey !== key;
  const soloStage = isSoloStageMode(report?.mode);
  const activeTab: Tab = soloStage ? 'telemetry' : tab;
  const visibleTabs = soloStage
    ? (['telemetry'] as Tab[])
    : (Object.keys(TABS) as Tab[]);
  const progressLabel = soloStage
    ? (report?.difficulty || '单人关卡伤害统计')
    : reportProgress(report, liveView).label;
  const seat = perspective?.key === key ? perspective.seat : report?.self ?? null;
  const previewRound = previewFilter?.key === key ? previewFilter.round : replay ? 'all' : 'follow';
  const bossNumber = bossFilter?.key === key ? bossFilter.round : defaultBossRound(report);
  const leader = activeTab === 'boss' && report && reportLeader(report, bossNumber);
  const hiddenLeader = isHiddenBossRound(report, bossNumber);
  const selectBossRound = (round: number) => { if (round >= 1 && round <= 15) setBossFilter({ key, round }); };
  const showPreview = (round: PreviewRoundFilter) => { setPreviewFilter({ key, round }); setTab('preview'); };
  const openTab = (name: Tab) => {
    if (name !== tab && name === 'preview') setPreviewFilter(null);
    setTab(name);
  };
  const openRecord = (recordKey: string | null, nextTab: Tab = 'rounds') => {
    setOpenedKey(recordKey);
    setPerspective(null);
    setBossFilter(null);
    setPreviewFilter(null);
    setTab(nextTab);
  };
  const handleJumpToReport = (sourceReportId: string) => {
    const matched = (records.live && recordStorageId(records.live) === sourceReportId)
      ? records.live
      : records.history.find(item => recordStorageId(item) === sourceReportId);
    if (!matched) return;
    openRecord(matched.key === records.live?.key ? null : matched.key, 'rounds');
    setDomainMode('match');
  };
  useEffect(() => {
    setVisitedTabs(prev => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);
  useEffect(() => {
    tabScrollTopRef.current = {};
    if (reportPageRef.current) reportPageRef.current.scrollTop = 0;
    if (reportBodyRef.current) reportBodyRef.current.scrollTop = 0;
  }, [key]);
  useEffect(() => {
    if (!visible) return;
    const saved = tabScrollTopRef.current[activeTab];
    if (reportPageRef.current) reportPageRef.current.scrollTop = saved?.page ?? 0;
    if (reportBodyRef.current) reportBodyRef.current.scrollTop = saved?.body ?? 0;
  }, [activeTab, visible]);
  if (!hasOpened && !visible) return null;
  const saveCurrentScroll = () => {
    tabScrollTopRef.current[activeTab] = {
      page: reportPageRef.current?.scrollTop ?? 0,
      body: reportBodyRef.current?.scrollTop ?? 0,
    };
  };
  return <main
    ref={reportPageRef}
    className="desktop-page d-report-page"
    hidden={!visible}
    onScroll={saveCurrentScroll}
  >
    <section className="d-report-shell" aria-label="本地战报">
      <div className="d-report-domain-switch" role="tablist" aria-label="战报域视图">
        <div className="d-report-domain-tabs">
          <button
            type="button"
            role="tab"
            aria-selected={domainMode === 'match'}
            className={domainMode === 'match' ? 'is-active' : undefined}
            onClick={() => setDomainMode('match')}
          >
            单局战报
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={domainMode === 'career'}
            className={domainMode === 'career' ? 'is-active' : undefined}
            onClick={() => setDomainMode('career')}
          >
            生涯档案
            {careerLedger.activeCount > 0 && <i>{careerLedger.activeCount}</i>}
          </button>
        </div>
        <span className="d-report-domain-hint">
          {domainMode === 'career' ? '跨局永久生涯归档与车队默契统计' : '实时采集与本地对局复盘'}
        </span>
      </div>
      <div hidden={domainMode !== 'match'}>
      <header className="d-report-context">
        <DarkSelectMenu
          className="d-match-select"
          ariaLabel="选择对局"
          visible={visible}
          value={entry && entry.key !== records.live?.key ? entry.key : ''}
          options={[
            {
              value: '',
              label: `${records.live?.label ?? '实时战报'}（当前）`,
              sublabel: records.live ? (records.live.report.difficulty || '进行中') : shortStatus[status],
            },
            ...records.history.map(item => ({
              value: item.key,
              label: item.label,
              sublabel: [dateTime.format(item.seenAt), item.report.difficulty].filter(Boolean).join(' · '),
            })),
          ]}
          onChange={next => openRecord(next || null, activeTab)}
        />
        <ReportStorageButton storage={storage} history={records.history} onSelect={k => openRecord(k)} />
        <span className="d-export-trigger" title={canExport ? undefined : exportReason} tabIndex={canExport ? undefined : 0}
          aria-label={canExport ? undefined : exportReason}>
          <button type="button" className="d-button d-export-button" aria-label="导出战报文档" data-history={replay} disabled={!canExport}
            title={canExport ? '导出战报文档' : exportReason} onClick={() => {
              if (entry && report && canExport) setExported(summarizeBattleReport(entry, report, liveView, new Date()));
            }}><FileDown size={15} />导出<span className="d-report-wide-label">战报文档</span></button>
        </span>
        {isFullMode && (
          <span className="d-export-trigger" title={canClone ? undefined : cloneReason} tabIndex={canClone ? undefined : 0}
            aria-label={canClone ? undefined : cloneReason}>
            <button
              type="button"
              className="d-button d-clone-workshop-btn"
              aria-label="复刻至阵容工坊"
              disabled={!canClone}
              title={canClone ? '从本局战报一键提取 15 回合带证攻略至阵容工坊' : cloneReason}
              onClick={() => { if (report && canClone) setCloneOpen(true); }}
            >
              <Sparkles size={14} />复刻<span className="d-report-wide-label">至阵容工坊</span>
            </button>
          </span>
        )}
        <span className="d-report-status" role="status" data-live={liveView} title={replay ? entry?.label : sourceLabel ?? STATUS[status]}>
          <Radio size={14} />{replay ? '历史回放' : sourceLabel ?? shortStatus[status]}</span>
        {report && <span className="d-report-progress" title={[report.difficulty, progressLabel].filter(Boolean).join(' · ')}>{progressLabel}</span>}
        {entry && report && <BattleReportRoster key={entry.key} entry={entry} report={report} seat={seat}
          onViewSeat={s => setPerspective({ key, seat: s })}
          onResetPerspective={() => setPerspective(null)}
          onSave={names => setRecords(previous => setReportPlayerNames(previous, entry.key, names))}
          onSetSelfSeat={value => { setRecords(previous => setReportSelfSeat(previous, entry.key, value)); setPerspective(null); }} />}
      </header>
      {showR1LoadoutGuard && (
        <div className="d-r1-loadout-guard" role="alert" data-testid="r1-loadout-guard">
          <AlertTriangle size={14} className="d-r1-loadout-guard-ico" aria-hidden="true" />
          <strong className="d-r1-loadout-guard-tag">R1 开局技能/模组核对</strong>
          <span className="d-r1-loadout-guard-text">
            {r1LoadoutMismatches.map(item => item.reasonText).join(' · ')}
          </span>
          <button
            type="button"
            className="d-r1-loadout-guard-dismiss"
            onClick={() => setR1GuardDismissedKey(key)}
          >
            我知道了 <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}
      {!sourceLabel && (restarting || ['failed', 'permission', 'unavailable', 'incompatible'].includes(status)) && (
        <div className="d-warning d-report-error" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
          <span>{failureReason || STATUS[status]}</span>
          <span style={{ display: 'inline-flex', gap: '6px', flexShrink: 0 }}>
            {!restarting && (
              <button
                type="button"
                className="d-button d-small"
                onClick={() => {
                  if (api.restart) void api.restart();
                  else void api.setEnabled(true);
                }}
              >
                <RotateCcw size={13} />立即重启采集
              </button>
            )}
            <button type="button" className="d-button d-small" onClick={() => void api.showDiagnostics()}>
              查看诊断
            </button>
          </span>
        </div>
      )}
      {!sourceLabel && <NpcapSetupBanner api={api} npcapInstalled={npcapInstalled} installState={npcapInstall} />}
      <nav className="d-report-tabs" aria-label="战报视图">
        {visibleTabs.map(name => { const Icon = TAB_ICONS[name]; return <button key={name} type="button"
          aria-pressed={activeTab === name} onClick={() => openTab(name)}><Icon size={15} />{name === 'rounds' && replay ? '战报回放' : TABS[name]}
          {name === 'telemetry' && (report?.telemetry?.operators.length ?? 0) > 0 && <i className="d-tab-count">{report!.telemetry!.operators.length}</i>}
          {name === 'deck' && report?.deckPool && <i className="d-tab-count">{report.deckPool.operators.length}</i>}
        </button>; })}
        {report?.difficulty && <small>{report.difficulty}</small>}
      </nav>
      <div ref={reportBodyRef} className="d-report-body" onScroll={saveCurrentScroll}>
        {(activeTab === 'rounds' || visitedTabs.has('rounds')) && (
          <ReportTabPanel active={activeTab === 'rounds'}>
            {report ? (
              <>
                {!soloStage && (
                  <SeatTelemetryStrip
                    report={report}
                    focusSeat={seat}
                    live={liveView}
                    onSelectSeat={s => setPerspective({ key, seat: s })}
                    onResetPerspective={() => setPerspective(null)}
                    title="四席实时态势"
                  />
                )}
                {!soloStage && <MidgameGrowthAndAssistPanel report={report} />}
                <RoundMatrix key={key} report={report} seat={seat} live={liveView} onPreview={() => showPreview('all')} />
              </>
            ) : (
              <section className="d-report-standby" aria-label="等待对局信号">
                <header className="d-report-standby-head">
                  <span className="d-report-standby-title">
                    <b className="d-prts-slash">//</b>
                    <Radio size={14} />
                    <span>实时战报已待命 · {shortStatus[status]}</span>
                  </span>
                  <small>{STATUS[status]}</small>
                </header>
                <div className="d-report-standby-grid">
                  <div className="d-report-standby-item" data-state={status === 'permission' || status === 'failed' || status === 'unavailable' ? 'error' : status === 'listening' || status === 'connecting' ? 'ok' : 'pending'}>
                    <Activity size={15} />
                    <div>
                      <strong>1. 进局自动开记</strong>
                      <p>
                        {status === 'connecting' || status === 'listening'
                          ? '已检测到游戏连接，进入卫戍协议对局后自动同步四席漏兜、出怪预告与 Boss 伤害。'
                          : '保持本工具开启并启动电脑版明日方舟（或受支持模拟器），进入卫戍协议即可自动记录，无需手动按键。'}
                      </p>
                    </div>
                  </div>
                  <div className="d-report-standby-item" data-state={npcapInstalled === false ? 'warn' : 'ok'}>
                    <ShieldCheck size={15} />
                    <div>
                      <strong>2. 采集通道状态</strong>
                      <p>
                        {npcapInstalled === false
                          ? '未检测到 Npcap 驱动，建议点击上方引导一键安装以同步完整队友昵称、牌库与 Boss 结算。'
                          : '纯网络抓包零注入安全模式已就绪，自动解析当局共享牌池余量、盟约状态与全队伤害数据。'}
                      </p>
                    </div>
                  </div>
                  <div className="d-report-standby-item" data-state="ok">
                    <Layers size={15} />
                    <div>
                      <strong>3. 赛前准备与复盘</strong>
                      <p>
                        {records.history.length > 0
                          ? `已自动归档 ${records.history.length} 场历史对局，随时可在左上角下拉菜单回看或导出战报长图。`
                          : '打完一局会自动归档至本地历史记录，可在左上角随时切换回放或导出离线战报图。'}
                      </p>
                    </div>
                  </div>
                </div>
                {onOpenShopTargets && (
                  <div className="d-report-standby-actions">
                    <button type="button" className="d-button d-small d-primary" onClick={onOpenShopTargets}>
                      <Crosshair size={13} />提前定好商店抓牌目标
                    </button>
                  </div>
                )}
              </section>
            )}
          </ReportTabPanel>
        )}
        {(activeTab === 'deck' || visitedTabs.has('deck')) && (
          <ReportTabPanel active={activeTab === 'deck'}>
            <BattleReportDeckPool
              key={key}
              report={report}
              suggestedOperatorNames={suggestedOperatorNames}
              suggestedEquipNames={suggestedEquipNames}
              compTitle={compTitle}
              activeCompId={activeCompId}
              compTargetIds={compTargetIds}
              resolvedTargetIds={resolvedTargetIds}
              onOpenShopTargets={onOpenShopTargets}
            />
          </ReportTabPanel>
        )}
        {(activeTab === 'telemetry' || visitedTabs.has('telemetry')) && (
          <ReportTabPanel active={activeTab === 'telemetry'}>
            <BattleReportTelemetry key={key} report={report} />
          </ReportTabPanel>
        )}
        {(activeTab === 'boss' || visitedTabs.has('boss')) && (
          <ReportTabPanel active={activeTab === 'boss'}>
            <BossDamage report={report} seat={seat} number={bossNumber} onRound={selectBossRound} reference={leader &&
              <LeaderInlineBar encounter={leader} round={bossNumber} hidden={hiddenLeader}
                liveHp={report?.rounds.find(r => r.number === bossNumber)?.bossHp} />} onPreview={showPreview} />
          </ReportTabPanel>
        )}
        {(activeTab === 'preview' || visitedTabs.has('preview')) && (
          <ReportTabPanel active={activeTab === 'preview'}>
            <SpawnPreview key={key} report={report} live={liveView} filter={previewRound}
              onSelect={round => setPreviewFilter({ key, round })} />
          </ReportTabPanel>
        )}
      </div>
      </div>
      {domainMode === 'career' && (
        <div className="d-report-body">
          <CareerArchiveView
            entries={careerLedger.entries}
            loading={careerLedger.loading}
            backfillCount={careerLedger.backfillCount}
            availableReportIds={availableReportIds}
            onJumpToReport={handleJumpToReport}
          />
        </div>
      )}
      {exported && <BattleReportExportDialog report={exported} onClose={() => setExported(null)} />}
      {isFullMode && cloneOpen && report && (
        <WorkshopCloneFromReportModal
          report={report}
          onClose={() => setCloneOpen(false)}
          onSaved={onCloneLineupSaved}
          onSaveAndEdit={onCloneLineupEdit}
        />
      )}
    </section>
  </main>;
}

const BattleReportsView = React.memo(
  BattleReportsViewInner,
  (prev, next) => {
    if (!prev.visible && !next.visible) {
      return prev.shared?.records.live?.key === next.shared?.records.live?.key;
    }
    if (prev.visible !== next.visible) return false;
    return shallowPropsEqual(prev, next);
  },
);

export default BattleReportsView;
