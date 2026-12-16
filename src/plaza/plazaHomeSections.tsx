// 青逝痕 Tenkinoko 制作
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Ban,
  Check,
  CloudDownload,
  Heart,
  Layers,
  MapPin,
  Minus,
  Monitor,
  Pause,
  Play,
  Radio,
  ShieldCheck,
  Skull,
  Smartphone,
  Sparkles,
  Swords,
  Upload,
  Users,
  Wrench,
} from 'lucide-react';
import { hypergeometricAtLeastOne, repeatedRollProb } from '../desktop/deckPoolMath';
import type { SeasonCatalog } from '../data/seasonCatalog';
import { HOME_CATALOG_SUMMARY, PACT_BOSS_COUNT } from '../data/seasonMeta';
import { TRANSFER_ITEM_RECIPES } from '../data/strongholdData';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { EquipIcon } from '../desktop/EquipIcon';
import { DownloadChannelGrid } from './ClientDownloadDialog';

export interface DeckLabInput {
  poolTotal: number;
  targetRemaining: number;
  shopSlots: number;
  exactTierTotal: number;
}

export interface DeckLabOutput {
  perRollProb: number;
  fiveRollProb: number;
  tripleDiscoverProb: number;
  expectedRolls: number | null;
}

export function computeDeckLabOdds(input: DeckLabInput): DeckLabOutput {
  const perRollProb = hypergeometricAtLeastOne(input.poolTotal, input.targetRemaining, input.shopSlots);
  const fiveRollProb = repeatedRollProb(perRollProb, 5);
  const tripleDiscoverProb = hypergeometricAtLeastOne(input.exactTierTotal, input.targetRemaining, 3);
  const expectedRolls = perRollProb > 0 ? 1 / perRollProb : null;
  return { perRollProb, fiveRollProb, tripleDiscoverProb, expectedRolls };
}

/* ==================== 1. SESSION BOOT OVERLAY (RE-EXPORT) ==================== */
export { PlazaBootOverlay } from './PlazaBootOverlay';

/* ==================== 2. PERSISTENT VISUAL WORLD BACKDROP ==================== */
export const PlazaVisualWorld = memo(function PlazaVisualWorld({ isHome, motionEnabled }: { isHome: boolean; motionEnabled: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof window === 'undefined') return;

    if (!isHome) {
      el.style.setProperty('--wp-vw-opacity', '0.14');
      return;
    }

    let rafId: number | null = null;
    const syncOpacity = () => {
      rafId = null;
      const denom = Math.max(1, 0.9 * window.innerHeight);
      const f = Math.max(0.08, 1 - window.scrollY / denom);
      const smooth = f * f * (3 - 2 * f);
      el.style.setProperty('--wp-vw-opacity', smooth.toFixed(4));
    };

    syncOpacity();

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(syncOpacity);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [isHome]);

  return (
    <div
      ref={rootRef}
      className={`wp-visual-world${motionEnabled ? '' : ' is-static'}`}
      aria-hidden="true"
    >
      <div className="wp-vw-grid" />
      <div className="wp-vw-orbit is-1" />
      <div className="wp-vw-orbit is-2" />
      <div className="wp-vw-orbit is-3" />
    </div>
  );
});

/* ==================== 3. LIVE TELEMETRY & HYPERGEOMETRIC LAB ==================== */
interface DemoSeatRow {
  seat: number;
  tag: string;
  tier: number;
  hp: number;
  assists: number;
  leaks: number;
  bossPct: number;
  bonds: { name: string; label: string; tone: 'gold' | 'cyan' | 'stack' }[];
}

const DEMO_SEATS: readonly DemoSeatRow[] = [
  {
    seat: 1,
    tag: '我方',
    tier: 5,
    hp: 28,
    assists: 12,
    leaks: 0,
    bossPct: 34,
    bonds: [
      { name: '乌萨斯', label: '6乌萨斯', tone: 'gold' },
      { name: '卡西米尔', label: '4卡西米尔', tone: 'cyan' },
      { name: '不屈', label: '165不屈', tone: 'stack' },
    ],
  },
  {
    seat: 2,
    tag: '队友',
    tier: 5,
    hp: 24,
    assists: 8,
    leaks: 1,
    bossPct: 26,
    bonds: [
      { name: '莱塔尼亚', label: '6莱塔尼亚', tone: 'gold' },
      { name: '精准', label: '4精准', tone: 'cyan' },
    ],
  },
  {
    seat: 3,
    tag: '队友',
    tier: 4,
    hp: 19,
    assists: 5,
    leaks: 2,
    bossPct: 16,
    bonds: [{ name: '维多利亚', label: '6维多利亚', tone: 'gold' }],
  },
  {
    seat: 4,
    tag: '队友',
    tier: 6,
    hp: 31,
    assists: 14,
    leaks: 0,
    bossPct: 24,
    bonds: [
      { name: '谢拉格', label: '6谢拉格', tone: 'gold' },
      { name: '灵巧', label: '520灵巧', tone: 'stack' },
    ],
  },
];

const SHOP_TIER_PRESETS: readonly {
  id: string;
  label: string;
  poolTotal: number;
  shopSlots: number;
  exactTierTotal: number;
}[] = [
  { id: 't3', label: '3本 · 4槽 (池120 / 同阶90)', poolTotal: 120, shopSlots: 4, exactTierTotal: 90 },
  { id: 't4', label: '4本 · 5槽 (池155 / 同阶75)', poolTotal: 155, shopSlots: 5, exactTierTotal: 75 },
  { id: 't5', label: '5本 · 5槽 (池185 / 同阶54)', poolTotal: 185, shopSlots: 5, exactTierTotal: 54 },
  { id: 't6', label: '6本 · 6槽 (池210 / 同阶36)', poolTotal: 210, shopSlots: 6, exactTierTotal: 36 },
];

const REMAINING_OPTIONS = [1, 2, 3, 5, 9, 0] as const;

export const LiveTelemetryHudPreview = memo(function LiveTelemetryHudPreview({ catalog: _catalog }: { catalog?: SeasonCatalog | null }) {
  const [presetId, setPresetId] = useState<string>('t3');
  const [targetRemaining, setTargetRemaining] = useState<number>(9);

  const preset = SHOP_TIER_PRESETS.find(p => p.id === presetId) ?? SHOP_TIER_PRESETS[0];
  const odds = useMemo(
    () => computeDeckLabOdds({
      poolTotal: preset.poolTotal,
      targetRemaining,
      shopSlots: preset.shopSlots,
      exactTierTotal: preset.exactTierTotal,
    }),
    [preset, targetRemaining],
  );

  const maxMetric = 14;

  return (
    <div className="wp-telem-root">
      <div className="wp-telem-banner">
        <span>实局态势与牌库概率</span>
        <small>序列 I</small>
      </div>

      {/* Upper: 4-seat dual-track simulation strip */}
      <div className="wp-telem-seats" aria-label="四席双轨实时态势拟真演示">
        {DEMO_SEATS.map(row => (
          <div key={row.seat} className={`wp-telem-seat${row.seat === 1 ? ' is-self' : ''}`}>
            <div className="wp-telem-seat-head">
              <span className="wp-telem-seat-id">
                <em>#{row.seat}</em>
                <strong>{row.tag}</strong>
              </span>
              <span className="wp-telem-seat-stats">
                <span className="wp-telem-tier">{row.tier}本</span>
                <span className="wp-telem-hp"><Heart size={10} />{row.hp}</span>
              </span>
            </div>

            <div className="wp-telem-bonds">
              {row.bonds.map(b => (
                <span key={b.label} className={`wp-telem-bond is-${b.tone}`}>
                  <CovenantEmblemSvg name={b.name} size={11} />
                  <span>{b.label}</span>
                </span>
              ))}
            </div>

            <div className="wp-telem-bars">
              <div className="wp-telem-bar-row">
                <span>兜</span>
                <div className="wp-telem-track">
                  <i className="is-assist" style={{ width: `${(row.assists / maxMetric) * 100}%` }} />
                </div>
                <b>{row.assists}</b>
              </div>
              <div className="wp-telem-bar-row">
                <span>漏</span>
                <div className="wp-telem-track">
                  {row.leaks > 0 && (
                    <i className="is-leak" style={{ width: `${(row.leaks / maxMetric) * 100}%` }} />
                  )}
                </div>
                <b>{row.leaks}</b>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* R15 Boss Damage Contribution Mini Bar */}
      <div className="wp-telem-boss-bar" aria-label="R15 首领团队削血贡献">
        <div className="wp-telem-boss-head">
          <span>R15 首领团队削血贡献</span>
          <small>四席实时汇总</small>
        </div>
        <div className="wp-telem-boss-track">
          {DEMO_SEATS.map(s => (
            <span
              key={s.seat}
              className={`wp-telem-boss-seg is-s${s.seat}`}
              style={{ width: `${s.bossPct}%` }}
              title={`#${s.seat} ${s.tag} · ${s.bossPct}%`}
            >
              #{s.seat} {s.bossPct}%
            </span>
          ))}
        </div>
      </div>

      {/* Lower: Interactive Hypergeometric Deck Pool Calculator */}
      <div className="wp-decklab">
        <div className="wp-decklab-head">
          <strong>超几何牌库抽卡概率试算</strong>
          <span>无放回精准计算</span>
        </div>

        <div className="wp-decklab-controls">
          <div className="wp-decklab-group" role="group" aria-label="商店档位预设">
            {SHOP_TIER_PRESETS.map(p => (
              <button
                key={p.id}
                type="button"
                aria-pressed={presetId === p.id}
                onClick={() => setPresetId(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="wp-decklab-counts" role="group" aria-label="目标干员剩余张数">
            <span className="wp-decklab-label">目标干员池内剩余：</span>
            {REMAINING_OPTIONS.map(cnt => (
              <button
                key={cnt}
                type="button"
                aria-pressed={targetRemaining === cnt}
                onClick={() => setTargetRemaining(cnt)}
              >
                {cnt} 张
              </button>
            ))}
          </div>
        </div>

        <div className="wp-decklab-metrics">
          <div className="wp-decklab-metric is-accent">
            <small>单刷命中率</small>
            <strong>{(odds.perRollProb * 100).toFixed(1)}%</strong>
          </div>
          <div className="wp-decklab-metric">
            <small>5连刷出率</small>
            <strong>{(odds.fiveRollProb * 100).toFixed(1)}%</strong>
          </div>
          <div className="wp-decklab-metric">
            <small>三连升阶三选一</small>
            <strong>{(odds.tripleDiscoverProb * 100).toFixed(1)}%</strong>
          </div>
          <div className="wp-decklab-metric">
            <small>期望刷新次数</small>
            <strong>{odds.expectedRolls === null ? '—' : `${odds.expectedRolls.toFixed(1)} 次`}</strong>
          </div>
        </div>
      </div>
    </div>
  );
});

/* ==================== 4. FIVE-COLUMN TELEMETRY STATS RIBBON ==================== */
export const PlazaStatsRibbon = memo(function PlazaStatsRibbon({
  catalog,
  totalCompsCount,
}: {
  catalog: SeasonCatalog | null;
  totalCompsCount: number;
}) {
  const {
    activeOpsCount,
    regularCount,
    assistCount,
    coreCovCount,
    subCovCount,
    equipsCount,
    strategistsCount,
    mapsCount,
  } = useMemo(() => {
    if (!catalog) {
      return {
        activeOpsCount: HOME_CATALOG_SUMMARY.activeOperatorsCount,
        regularCount: HOME_CATALOG_SUMMARY.regularOperatorsCount,
        assistCount: HOME_CATALOG_SUMMARY.assistOperatorsCount,
        coreCovCount: HOME_CATALOG_SUMMARY.coreCovenantsCount,
        subCovCount: HOME_CATALOG_SUMMARY.subCovenantsCount,
        equipsCount: HOME_CATALOG_SUMMARY.equipsCount,
        strategistsCount: HOME_CATALOG_SUMMARY.strategistsCount,
        mapsCount: HOME_CATALOG_SUMMARY.mapsCount,
      };
    }
    const activeOps = catalog.operators.filter(o => !o.retired);
    const regular = activeOps.filter(o => !o.isAssist).length;
    return {
      activeOpsCount: activeOps.length,
      regularCount: regular,
      assistCount: activeOps.length - regular,
      coreCovCount: catalog.coreCovenants.length,
      subCovCount: catalog.subCovenants.length,
      equipsCount: catalog.equips.length,
      strategistsCount: catalog.strategists.length,
      mapsCount: catalog.maps.length,
    };
  }, [catalog]);
  const covenantTotal = coreCovCount + subCovCount;
  const recipeCount = TRANSFER_ITEM_RECIPES.length;
  const bossCount = PACT_BOSS_COUNT;

  const stats = [
    {
      icon: <Users size={15} />,
      kicker: '干员',
      value: activeOpsCount,
      unit: '干员',
      sub: `${regularCount} 常规 + ${assistCount} 外援`,
      primary: true,
    },
    {
      icon: <ShieldCheck size={15} />,
      kicker: '盟约',
      value: covenantTotal,
      unit: '盟约',
      sub: `${coreCovCount} 核心 + ${subCovCount} 附加`,
      primary: false,
    },
    {
      icon: <Swords size={15} />,
      kicker: '装备与策略',
      value: equipsCount,
      unit: '装备',
      sub: `${recipeCount} 转职 · ${strategistsCount} 策略`,
      primary: false,
    },
    {
      icon: <Skull size={15} />,
      kicker: '首领与敌情',
      value: bossCount,
      unit: '首领',
      sub: '常规 + 隐秘敌情档案',
      primary: false,
    },
    {
      icon: <Layers size={15} />,
      kicker: '阵容与战场',
      value: totalCompsCount,
      unit: '阵容',
      sub: `${mapsCount} 张官方战场`,
      primary: false,
    },
  ];

  return (
    <section className="wp-stats-ribbon wp-reveal" aria-label="核心战术数据库规模">
      {stats.map((st, idx) => (
        <article
          key={st.kicker}
          className={`wp-stat-col${st.primary ? ' is-primary' : ''}`}
          style={{ ['--reveal-delay' as string]: `${idx * 70}ms` }}
        >
          <div className="wp-stat-head">
            <span className="wp-stat-icon" aria-hidden="true">{st.icon}</span>
            <span className="wp-stat-kicker">{st.kicker}</span>
          </div>
          <div className="wp-stat-val-row">
            <strong>{st.value}</strong>
            <span>{st.unit}</span>
          </div>
          <small className="wp-stat-sub">{st.sub}</small>
        </article>
      ))}
    </section>
  );
});

/* ==================== 5. 5-CHANNEL TACTICAL FEATURES SHOWCASE ==================== */
const CHANNELS = [
  {
    code: '01',
    title: '开局禁选排阵',
    brief: '选定禁选，即时排序',
  },
  {
    code: '02',
    title: '2.5D 官方战场',
    brief: '10 张实景棋盘与跟打',
  },
  {
    code: '03',
    title: '实局态势与概率',
    brief: '四席战报与牌库试算',
  },
  {
    code: '04',
    title: '浮窗 · 模拟器 · 副屏',
    brief: '单屏穿透与手机联动',
  },
  {
    code: '05',
    title: '13字短码与配阵',
    brief: '超短分享与双栏拼阵',
  },
] as const;

export const PlazaFeaturesShowcase = memo(function PlazaFeaturesShowcase({
  catalog,
  motionEnabled,
  compsCount,
  onNavigate,
  onOpenImport,
  onOpenDownload,
  onOpenSampleComp,
}: {
  catalog: SeasonCatalog | null;
  motionEnabled: boolean;
  compsCount: number;
  onNavigate(path: string): void;
  onOpenImport(): void;
  onOpenDownload(): void;
  onOpenSampleComp(): void;
}) {
  const previewMaps = catalog?.maps.slice(0, 4) ?? HOME_CATALOG_SUMMARY.previewMaps;
  const previewEquips = catalog?.equips.slice(0, 2) ?? HOME_CATALOG_SUMMARY.previewEquips.slice(0, 2);
  const sectionRef = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [autoMode, setAutoMode] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          setInView(entry.isIntersecting);
        }
      },
      { threshold: 0.35 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || !motionEnabled || !autoMode) return;
    const timer = window.setInterval(() => {
      setTick(prev => {
        if (prev + 1 >= 80) {
          setActiveIdx(i => (i + 1) % CHANNELS.length);
          return 0;
        }
        return prev + 1;
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [autoMode, inView, motionEnabled]);

  const handleSelectChannel = useCallback((idx: number) => {
    setActiveIdx(idx);
    setAutoMode(false);
    setTick(0);
  }, []);

  const currentCh = CHANNELS[activeIdx];

  return (
    <section
      id="features"
      ref={sectionRef}
      className="wp-features-sec wp-reveal"
      aria-label="PRTS Stronghold 五大核心战术终端特性"
    >
      <div className="wp-section-head">
        <div>
          <h2 className="wp-plate-heading">核心战术终端能力</h2>
        </div>
        <span className="wp-section-meta">共 {compsCount} 套方案</span>
      </div>

      <div className="wp-showcase-grid">
        <div className="wp-ch-list" role="tablist" aria-label="功能频道列表">
          {CHANNELS.map((ch, idx) => {
            const active = idx === activeIdx;
            return (
              <button
                key={ch.code}
                type="button"
                role="tab"
                aria-selected={active}
                className={`wp-ch-btn${active ? ' is-active' : ''}`}
                onClick={() => handleSelectChannel(idx)}
              >
                <div className="wp-ch-btn-top">
                  <span className="wp-ch-code">{ch.code}</span>
                  <strong>{ch.title}</strong>
                </div>
                <small>{ch.brief}</small>
                <span className="wp-ch-progress-track" aria-hidden="true">
                  <i
                    className="wp-ch-progress-fill"
                    style={{
                      transform: `scaleX(${active ? (autoMode && motionEnabled ? tick / 80 : 1) : 0})`,
                    }}
                  />
                </span>
              </button>
            );
          })}
        </div>

        <div className="wp-ch-inspector" role="tabpanel" aria-label={currentCh.title}>
          <header className="wp-ch-insp-bar">
            <span className="wp-ch-insp-title">
              <b>{currentCh.code} / 05</b>
              <span>{currentCh.title}</span>
            </span>
            <button
              type="button"
              className="wp-ch-mode-btn"
              onClick={() => {
                setAutoMode(v => !v);
                setTick(0);
              }}
            >
              {autoMode && motionEnabled ? <Pause size={11} /> : <Play size={11} />}
              <span>{autoMode ? '自动轮播' : '手动锁定'}</span>
            </button>
          </header>

          <div className="wp-ch-insp-body">
            {activeIdx === 0 && (
              <div className="wp-ch-panel">
                <div className="wp-ch1-tiers">
                  <div className="wp-ch1-card is-optimal">
                    <div className="wp-ch1-badge"><Check size={13} /> 100 分 · 最优可玩</div>
                    <strong>核心干员与刚需 0 冲突</strong>
                    <div className="wp-ch1-ops">
                      <OperatorAvatar name="砾" size="sm" showName={false} showTier={false} />
                      <OperatorAvatar name="暴躁铁皮" size="sm" showName={false} showTier={false} />
                    </div>
                    <div className="wp-ch1-covs">
                      <span><CovenantEmblemSvg name="乌萨斯" size={12} />乌萨斯</span>
                      <span><CovenantEmblemSvg name="不屈" size={12} />不屈</span>
                    </div>
                  </div>
                  <div className="wp-ch1-card is-degraded">
                    <div className="wp-ch1-badge"><Sparkles size={13} /> 72 分 · 可行变阵</div>
                    <strong>可选挂件受限，自动提示替代</strong>
                    <div className="wp-ch1-ops">
                      <OperatorAvatar name="逻各斯" size="sm" showName={false} showTier={false} />
                      <OperatorAvatar name="塞雷娅" size="sm" showName={false} showTier={false} />
                    </div>
                    <div className="wp-ch1-covs">
                      <span><CovenantEmblemSvg name="精准" size={12} />精准</span>
                      <span><CovenantEmblemSvg name="奥术" size={12} />奥术</span>
                    </div>
                  </div>
                  <div className="wp-ch1-card is-blocked">
                    <div className="wp-ch1-badge"><Ban size={13} /> 45 分 · 核心受限</div>
                    <strong>关键核心或盟约被禁</strong>
                    <div className="wp-ch1-ops">
                      <OperatorAvatar name="玛恩纳" size="sm" showName={false} showTier={false} />
                      <OperatorAvatar name="维什戴尔" size="sm" showName={false} showTier={false} />
                    </div>
                    <div className="wp-ch1-covs">
                      <span><CovenantEmblemSvg name="卡西米尔" size={12} />卡西米尔 (已禁)</span>
                    </div>
                  </div>
                </div>
                <div className="wp-ch-actions">
                  <button type="button" className="wp-endfield-btn" onClick={() => onNavigate('/plaza')}>
                    <span>一键进入广场筛选</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              </div>
            )}

            {activeIdx === 1 && (
              <div className="wp-ch-panel">
                <div className="wp-ch2-grid">
                  {previewMaps.map(m => (
                    <div key={m.id} className="wp-ch2-map-card">
                      <img
                        src={m.imageUrl}
                        alt={m.shortName || m.name}
                        loading="lazy"
                        decoding="async"
                      />
                      <div className="wp-ch2-overlay">
                        <span className="wp-ch2-code"><MapPin size={11} />{m.code || m.id}</span>
                        <strong>{m.shortName || m.name}</strong>
                        <small>{m.region}</small>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="wp-ch-actions">
                  <button type="button" className="wp-endfield-btn" onClick={onOpenSampleComp}>
                    <span>打开示例攻略</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              </div>
            )}

            {activeIdx === 2 && <LiveTelemetryHudPreview catalog={catalog} />}

            {activeIdx === 3 && (
              <div className="wp-ch-panel">
                <div className="wp-ch4-grid">
                  <article className="wp-ch4-card">
                    <div className="wp-device-mockup is-hud" aria-hidden="true">
                      <div className="wp-mock-screen">
                        <div className="wp-mock-float">
                          <i />
                          <span />
                        </div>
                        <div className="wp-mock-rulers">
                          <code>500</code>
                          <code>580</code>
                          <code>660</code>
                        </div>
                      </div>
                    </div>
                    <span className="wp-ch4-tag"><Monitor size={13} /> 置顶穿透浮窗</span>
                    <small>智能镂空自动穿透，三档缩放不遮挡</small>
                  </article>
                  <article className="wp-ch4-card">
                    <div className="wp-device-mockup is-mumu" aria-hidden="true">
                      <div className="wp-mock-game">MuMu</div>
                      <div className="wp-mock-drawer">
                        <span>抽屉</span>
                        <i />
                      </div>
                      <div className="wp-mock-strip" />
                    </div>
                    <span className="wp-ch4-tag"><Radio size={13} /> MuMu 右侧贴边</span>
                    <small>右侧战术抽屉与极简窄条双形态</small>
                  </article>
                  <article className="wp-ch4-card">
                    <div className="wp-device-mockup is-phone" aria-hidden="true">
                      <div className="wp-mock-phone-pane is-left"><i /><i /></div>
                      <div className="wp-mock-phone-pane is-right"><b /><b /><b /></div>
                    </div>
                    <span className="wp-ch4-tag"><Smartphone size={13} /> Android 无线网页副屏</span>
                    <small>局域网扫码配对，同步四席与跟打</small>
                  </article>
                </div>
                <div className="wp-ch-actions">
                  <button type="button" className="wp-cyan-btn" onClick={onOpenDownload}>
                    <CloudDownload size={14} />
                    <span>获取桌面 / 安卓客户端</span>
                  </button>
                </div>
              </div>
            )}

            {activeIdx === 4 && (
              <div className="wp-ch-panel">
                <div className="wp-ch5-compare">
                  <div className="wp-ch5-box is-short">
                    <small>13 字云端短码</small>
                    <strong>PRTS#ABCD2345</strong>
                    <span>群聊一秒复制导入</span>
                  </div>
                  <div className="wp-ch5-arrow" aria-hidden="true">⇄</div>
                  <div className="wp-ch5-box is-long">
                    <small>完整方案数据</small>
                    <strong>~5,850 字长码</strong>
                    <span>保留 R1–R15 与 2.5D 站位</span>
                  </div>
                </div>
                <div className="wp-ch5-combo">
                  <div className="wp-ch5-combo-items">
                    <OperatorAvatar name="砾" size="sm" showName={false} showTier={false} />
                    <OperatorAvatar name="暴躁铁皮" size="sm" showName={false} showTier={false} />
                    <OperatorAvatar name="玛恩纳" size="sm" showName={false} showTier={false} />
                    <span className="wp-ch5-plus" aria-hidden="true">+</span>
                    {previewEquips.map(eq => (
                      <EquipIcon key={eq.id} trapId={eq.trapId} name={eq.name} size={28} />
                    ))}
                  </div>
                  <small>双栏点选干员与装备，同步阶段站位与 13 字短码分享</small>
                </div>
                <div className="wp-ch-actions">
                  <button type="button" className="wp-endfield-btn" onClick={onOpenImport}>
                    <Upload size={14} />
                    <span>一键粘贴分享码</span>
                  </button>
                  <button
                    type="button"
                    className="wp-cyan-btn wp-cta-desktop-only"
                    title="在线配阵工坊仅支持桌面端浏览器"
                    onClick={() => onNavigate('/workshop')}
                  >
                    <Wrench size={14} />
                    <span>进入在线配阵</span>
                    <em className="wp-cta-pc-tag" aria-hidden="true">PC</em>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
});

/* ==================== 6. FOUR-TERMINAL PRODUCT MATRIX ==================== */
const MATRIX_COLUMNS = [
  {
    id: 'full',
    title: 'Windows 完整版',
    subtitle: 'PRTS Stronghold',
    tone: 'gold',
    items: [
      { label: '开局读 Ban', val: '自动识图读 Ban', ok: true },
      { label: '战报与牌库', val: '实时监听与算率', ok: true },
      { label: '浮窗与贴边', val: '穿透 HUD 与抽屉', ok: true },
      { label: '攻略与配阵', val: '全功能跟打配阵', ok: true },
      { label: '分享码', val: 'PRTS# 短码互通', ok: true },
    ],
  },
  {
    id: 'lite',
    title: 'Windows 纯净版',
    subtitle: 'Stronghold Lite',
    tone: 'cyan',
    items: [
      { label: '开局读 Ban', val: '不支持', ok: false },
      { label: '战报与牌库', val: '纯战报与牌库算率', ok: true },
      { label: '浮窗与贴边', val: '穿透 HUD 与窄条', ok: true },
      { label: '攻略与配阵', val: '仅战报监测', ok: false },
      { label: '分享码', val: '独立隔离运行', ok: true },
    ],
  },
  {
    id: 'android',
    title: 'Android 随行端',
    subtitle: '无线网页副屏',
    tone: 'emerald',
    items: [
      { label: '开局读 Ban', val: '同步电脑识图', ok: true },
      { label: '战报与牌库', val: '四席战报与相册', ok: true },
      { label: '浮窗与贴边', val: '横屏无线网页副屏', ok: true },
      { label: '攻略与配阵', val: '回合跟打与出装', ok: true },
      { label: '分享码', val: 'PRTS# 短码互通', ok: true },
    ],
  },
  {
    id: 'web',
    title: 'Web 网页端',
    subtitle: '免安装即开即用',
    tone: 'slate',
    items: [
      { label: '开局读 Ban', val: '手动点选重排', ok: true },
      { label: '战报与牌库', val: '在线牌库试算', ok: true },
      { label: '浮窗与贴边', val: '网页多端查阵', ok: false },
      { label: '攻略与配阵', val: '广场、工坊与图鉴', ok: true },
      { label: '分享码', val: 'PRTS# 短码互通', ok: true },
    ],
  },
] as const;

export const PlazaProductMatrix = memo(function PlazaProductMatrix() {
  return (
    <section className="wp-matrix-sec wp-reveal" aria-label="四端产品矩阵对比">
      <div className="wp-section-head">
        <div>
          <h2 className="wp-plate-heading">四端产品能力矩阵</h2>
        </div>
        <span className="wp-section-meta">全端共享数据规范 · 按各自定位严守边界</span>
      </div>

      <div className="wp-matrix-grid">
        {MATRIX_COLUMNS.map(col => (
          <article key={col.id} className={`wp-matrix-col is-${col.tone}`}>
            <header className="wp-matrix-head">
              <strong>{col.title}</strong>
              <small>{col.subtitle}</small>
            </header>
            <ul>
              {col.items.map(row => (
                <li key={row.label} className={row.ok ? 'is-yes' : 'is-no'}>
                  <span className="wp-matrix-icon" aria-hidden="true">
                    {row.ok ? <Check size={13} /> : <Minus size={13} />}
                  </span>
                  <div className="wp-matrix-text">
                    <span>{row.label}</span>
                    <strong>{row.val}</strong>
                  </div>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
});

/* ==================== 7. DOWNLOAD & QQ GROUP SECTION ==================== */
export const PlazaDownloadSection = memo(function PlazaDownloadSection({ onCopied }: { onCopied?(msg: string): void }) {
  return (
    <section id="download" className="wp-download-sec wp-reveal" aria-label="客户端与群文件下载">
      <div className="wp-dl-baseline">
        <span className="wp-dl-baseline-dot" aria-hidden="true" />
        <strong>客户端 v3.2.5 正式版 · 应用内自动热更新 · 当前数据：序列 I</strong>
      </div>

      <DownloadChannelGrid variant="home" onCopied={onCopied} />
    </section>
  );
});
