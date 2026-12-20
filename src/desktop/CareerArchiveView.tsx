// 青逝痕 Tenkinoko 制作
import { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  ExternalLink,
  ImageDown,
  Layers,
  ShieldCheck,
  Swords,
  Users,
} from 'lucide-react';
import {
  queryCareerArchive,
  listAvailableDifficulties,
  type CareerFilter,
  type CareerLedgerEntry,
  type CareerPlayType,
  type CareerSequence,
} from './careerLedger';
import { CareerBondPicker, CareerMatchHistory } from './CareerMatchHistory';
import { exportCareerCardPng, resolveCareerRecordBackdrop } from './careerCardExport';
import { readDesktopTheme } from './desktopTheme';

export interface CareerArchiveViewProps {
  entries: CareerLedgerEntry[];
  loading?: boolean;
  backfillCount?: number;
  availableReportIds?: ReadonlySet<string>;
  onJumpToReport?: (sourceReportId: string) => void;
  compact?: boolean;
  initialSequence?: CareerSequence;
}

const dateShortFmt = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatPct(n: number): string {
  if (!Number.isFinite(n)) return '0%';
  return `${Number(n.toFixed(1))}%`;
}

function formatEndedAt(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  try {
    return dateShortFmt.format(new Date(ms));
  } catch {
    return '';
  }
}

export function CareerArchiveView({
  entries,
  loading = false,
  backfillCount = 0,
  availableReportIds,
  onJumpToReport,
  compact = false,
  initialSequence = 'seq1',
}: CareerArchiveViewProps) {
  const [sequence, setSequence] = useState<CareerSequence>(initialSequence);
  const [playType, setPlayType] = useState<'all' | CareerPlayType>('all');
  const [difficulty, setDifficulty] = useState<string>('all');
  const [coreBonds, setCoreBonds] = useState<readonly string[]>([]);
  const [bondMatch, setBondMatch] = useState<'any' | 'all'>('any');
  const [result, setResult] = useState<CareerFilter['result']>('all');
  const [bottomTab, setBottomTab] = useState<'squad' | 'archetype'>('squad');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportNotice, setExportNotice] = useState('');
  const [exportError, setExportError] = useState('');

  const availableDifficulties = useMemo(
    () => listAvailableDifficulties(entries, sequence, playType),
    [entries, sequence, playType],
  );

  const effectiveDifficulty = difficulty === 'all' || availableDifficulties.includes(difficulty)
    ? difficulty
    : 'all';

  const filter: CareerFilter = useMemo(
    () => ({
      sequence,
      playType,
      difficulty: effectiveDifficulty,
      coreBonds,
      bondMatch,
      result,
    }),
    [effectiveDifficulty, playType, sequence, coreBonds, bondMatch, result],
  );

  const { stats, matches, counts } = useMemo(
    () => queryCareerArchive(entries, filter),
    [entries, filter],
  );

  const clearFilters = () => {
    setPlayType('all');
    setDifficulty('all');
    setCoreBonds([]);
    setBondMatch('any');
    setResult('all');
  };
  const handleSequenceChange = (nextSeq: CareerSequence) => {
    if (sequence === nextSeq) return;
    setSequence(nextSeq);
    clearFilters();
  };

  const handlePlayTypeChange = (nextType: 'all' | CareerPlayType) => {
    setPlayType(nextType);
    setDifficulty('all');
  };

  const handleExportCard = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    setExportError('');
    setExportNotice('');
    try {
      const res = await exportCareerCardPng({
        stats,
        filter,
        themeId: readDesktopTheme(),
      });
      setExportNotice(res.savedMessage || `已导出 ${res.filename}`);
    } catch {
      setExportError('生涯名片导出失败，请稍后重试。');
    } finally {
      setExportBusy(false);
    }
  };

  const seqBadgeText = sequence === 'seq0' ? '序列 0 · 历史归档' : '序列 I · 当前活跃';

  const clearKpi = stats.isQuickOnly
    ? {
        label: '极速通关率',
        value: formatPct(stats.finalClearRate),
        sub: `9 轮完赛 ${stats.clearedCount}/${stats.matchCount} 局`,
      }
    : !stats.showR15
      ? {
          label: 'R14 通关率',
          value: formatPct(stats.r14Rate),
          sub: `${stats.r14ClearCount}/${stats.r14EligibleCount} 局`,
        }
      : {
          label: 'R14 / R15 通关率',
          value: `${formatPct(stats.r14Rate)} / ${formatPct(stats.r15Rate)}`,
          sub: `R14 ${stats.r14ClearCount}/${stats.r14EligibleCount} · R15 ${stats.r15ClearCount}/${stats.r15EligibleCount}`,
        };

  const kpi3 = playType === 'solo'
    ? {
        label: '单人通关均轮',
        value: stats.avgClearRound > 0 ? `${stats.avgClearRound.toFixed(1)} 轮` : '—',
        sub: stats.matchCount > 0 ? `均推进 ${stats.avgReachedRound.toFixed(1)} 轮` : '暂无单人记录',
      }
    : {
        label: '场均首领削血',
        value: formatPct(stats.avgBossShare),
        sub: '首领阶段平均削血占比',
      };

  const kpi4 = playType === 'solo'
    ? {
        label: '零漏完美局数',
        value: `${stats.zeroLeakCount}`,
        sub: `全程零漏占比 ${formatPct(stats.zeroLeakRate)}`,
      }
    : {
        label: '累计联防救场',
        value: `${stats.totalAssistKills}`,
        sub: `含高危精英 ${stats.totalAssistEliteKills} 只`,
      };

  const recordIcon = (id: string) => {
    if (id === 'maxSingleDamage') return <Swords size={14} aria-hidden="true" />;
    if (id === 'peakStats') return <Activity size={14} aria-hidden="true" />;
    if (id === 'maxBondStacks') return <Layers size={14} aria-hidden="true" />;
    return <ShieldCheck size={14} aria-hidden="true" />;
  };

  return (
    <section
      className={`d-career-root${compact ? ' is-compact' : ''}`}
      data-compact={compact ? 'true' : undefined}
      aria-label="个人卫戍生涯档案"
    >
      {/* 1. 顶部工具与筛选栏（序列物理隔离 + 游戏方式 + 官方难度 + 导出生涯名片） */}
      <header className="d-career-toolbar">
        <div className="d-career-filter-rows">
          <div className="d-career-filter-group">
            <div className="d-career-seg" role="group" aria-label="赛季序列切换">
              <button
                type="button"
                aria-pressed={sequence === 'seq1'}
                onClick={() => handleSequenceChange('seq1')}
              >
                序列 I（当前）
              </button>
              <button
                type="button"
                aria-pressed={sequence === 'seq0'}
                onClick={() => handleSequenceChange('seq0')}
              >
                序列 0（历史）
              </button>
            </div>

            <div className="d-career-seg" role="group" aria-label="游戏方式筛选">
              <button
                type="button"
                aria-pressed={playType === 'all'}
                onClick={() => handlePlayTypeChange('all')}
              >
                全部方式
              </button>
              <button
                type="button"
                aria-pressed={playType === 'ally'}
                onClick={() => handlePlayTypeChange('ally')}
              >
                同盟模拟
              </button>
              <button
                type="button"
                aria-pressed={playType === 'solo'}
                onClick={() => handlePlayTypeChange('solo')}
              >
                独立模拟
              </button>
            </div>
            <div className="d-career-seg" role="group" aria-label="通关结果筛选">
              {([['all', '全部结果'], ['cleared', '已通关'], ['uncleared', '未通关']] as const).map(([key, label]) => (
                <button type="button" key={key} aria-pressed={result === key} onClick={() => setResult(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="d-career-diff-chips" role="group" aria-label="官方难度筛选">
            <button
              type="button"
              className={`d-career-chip${effectiveDifficulty === 'all' ? ' is-active' : ''}`}
              aria-pressed={effectiveDifficulty === 'all'}
              onClick={() => setDifficulty('all')}
            >
              全部难度
            </button>
            {availableDifficulties.map(diff => (
              <button
                key={diff}
                type="button"
                className={`d-career-chip${effectiveDifficulty === diff ? ' is-active' : ''}`}
                aria-pressed={effectiveDifficulty === diff}
                onClick={() => setDifficulty(diff)}
              >
                {diff}
              </button>
            ))}
          </div>
        </div>

        <div className="d-career-toolbar-actions">
          <button type="button" className="d-career-guide-btn" onClick={clearFilters}>清空筛选</button>
          <button
            type="button"
            className="d-career-export-btn"
            disabled={exportBusy || loading}
            aria-busy={exportBusy}
            onClick={() => void handleExportCard()}
          >
            <ImageDown size={14} aria-hidden="true" />
            <span>{exportBusy ? '正在生成…' : '导出生涯名片'}</span>
          </button>
        </div>
        <CareerBondPicker
          selected={coreBonds}
          onSelect={setCoreBonds}
          match={bondMatch}
          onMatch={setBondMatch}
          counts={counts}
        />
      </header>

      {(result === 'uncleared' || backfillCount > 0 || exportNotice || exportError) && (
        <div className="d-career-notices" role="status">
          {result === 'uncleared' && <span>未通关包含提前停止记录、没有通关凭据的对局。</span>}
          {backfillCount > 0 && (
            <span className="d-career-notice-tag">
              已自动同步 {backfillCount} 局历史战报入档
            </span>
          )}
          {exportNotice && <span className="d-career-notice-ok">{exportNotice}</span>}
          {exportError && <span className="d-career-notice-err" role="alert">{exportError}</span>}
        </div>
      )}

      {/* 2. 四枚核心 KPI 指标块 */}
      <dl className="d-career-kpis" aria-label="生涯核心指标">
        <div className="d-career-kpi is-primary">
          <dt>有效统计局数</dt>
          <dd>{stats.matchCount}</dd>
          <small>{seqBadgeText} · {stats.clearedCount} 局通关</small>
        </div>
        <div className="d-career-kpi">
          <dt>{clearKpi.label}</dt>
          <dd>{clearKpi.value}</dd>
          <small>{clearKpi.sub}</small>
        </div>
        <div className="d-career-kpi">
          <dt>{kpi3.label}</dt>
          <dd>{kpi3.value}</dd>
          <small>{kpi3.sub}</small>
        </div>
        <div className="d-career-kpi">
          <dt>{kpi4.label}</dt>
          <dd>{kpi4.value}</dd>
          <small>{kpi4.sub}</small>
        </div>
      </dl>

      <CareerMatchHistory
        key={JSON.stringify(filter)}
        matches={matches}
        selected={coreBonds}
        clearRate={formatPct(stats.finalClearRate)}
        loading={loading}
        formatDate={formatEndedAt}
        availableReportIds={availableReportIds}
        onJumpToReport={onJumpToReport}
      />

      {/* 3. 个人纪录墙（双列工业卡片） */}
      <section className="d-career-section" aria-label="个人纪录墙">
        <header className="d-career-section-head">
          <h2>
            <span className="d-career-slash" aria-hidden="true">//</span>
            <Award size={14} aria-hidden="true" />
            <span>个人纪录墙</span>
          </h2>
          <small>保留本地原战报的对局可查看详情</small>
        </header>
        <div className="d-career-records-grid">
          {stats.recordsWall.map(item => {
            const canJump = Boolean(
              item.hasData
              && item.sourceReportId
              && availableReportIds?.has(item.sourceReportId)
              && onJumpToReport,
            );
            const dateLabel = formatEndedAt(item.endedAt);
            const backdrop = resolveCareerRecordBackdrop(item);
            return (
              <article
                key={item.id}
                className={`d-career-record-card${item.hasData ? '' : ' is-empty'}${backdrop ? ` has-backdrop is-backdrop-${backdrop.kind}` : ''}`}
                data-record-id={item.id}
                data-backdrop-kind={backdrop?.kind}
              >
                {backdrop?.kind === 'operator' && (
                  <div className="d-career-record-backdrop is-operator" aria-hidden="true">
                    <img src={backdrop.url} alt="" loading="lazy" decoding="async" />
                  </div>
                )}
                {backdrop?.kind === 'bond' && (
                  <div
                    className="d-career-record-backdrop is-bond"
                    aria-hidden="true"
                    style={{
                      WebkitMaskImage: `url("${backdrop.url}")`,
                      maskImage: `url("${backdrop.url}")`,
                    }}
                  />
                )}
                <div className="d-career-record-top">
                  <span className="d-career-record-title">
                    {recordIcon(item.id)}
                    <span>{item.title}</span>
                  </span>
                  {(item.difficulty || dateLabel) && (
                    <span className="d-career-record-meta">
                      {[item.difficulty, dateLabel].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </div>

                <div className="d-career-record-val">{item.valueText}</div>
                <div className="d-career-record-subj">{item.subjectText}</div>

                <div className="d-career-record-foot">
                  <span className="d-career-record-sub">{item.subText}</span>
                  {item.hasData && (
                    canJump ? (
                      <button
                        type="button"
                        className="d-career-jump-btn"
                        onClick={() => onJumpToReport?.(item.sourceReportId!)}
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        <span>查看原战报</span>
                      </button>
                    ) : item.sourceReportId ? (
                      <button
                        type="button"
                        className="d-career-jump-btn is-archived"
                        disabled
                        title="原完整战报已超出本地保留局数并完成轮转清理"
                      >
                        <span>原战报已归档轮转</span>
                      </button>
                    ) : (
                      <span className="d-career-record-sub">仅存摘要</span>
                    )
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* 4. 底部双子视图切换：开黑车队默契榜（同车 >= 3 局）｜ 个人体系胜率榜 */}
      <section className="d-career-section" aria-label="车队默契与体系统计">
        <div className="d-career-subtabs" role="tablist" aria-label="生涯榜单切换">
          <button
            type="button"
            role="tab"
            aria-selected={bottomTab === 'squad'}
            className={bottomTab === 'squad' ? 'is-active' : undefined}
            onClick={() => setBottomTab('squad')}
          >
            <Users size={14} aria-hidden="true" />
            <span>开黑车队默契榜</span>
            <em className="d-career-tab-badge">同车 ≥ 3 局</em>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={bottomTab === 'archetype'}
            className={bottomTab === 'archetype' ? 'is-active' : undefined}
            onClick={() => setBottomTab('archetype')}
          >
            <Layers size={14} aria-hidden="true" />
            <span>个人体系胜率榜</span>
            {stats.archetypes.length > 0 && (
              <em className="d-career-tab-count">{stats.archetypes.length}</em>
            )}
          </button>
        </div>

        {bottomTab === 'squad' ? (
          stats.squad.isSoloEmptyGuide ? (
            <div className="d-career-empty-guide" role="status">
              <p>当前处于「独立模拟」筛选范围，开黑车队默契榜仅统计同盟联机对局。</p>
              <div className="d-career-empty-actions">
                <button
                  type="button"
                  className="d-career-guide-btn is-primary"
                  onClick={() => handlePlayTypeChange('ally')}
                >
                  切回同盟模拟
                </button>
                <button
                  type="button"
                  className="d-career-guide-btn"
                  onClick={() => setBottomTab('archetype')}
                >
                  查看个人体系胜率榜
                </button>
              </div>
            </div>
          ) : stats.squad.rows.length === 0 ? (
            <div className="d-career-empty-guide" role="status">
              <p>
                {stats.squad.candidateCount > 0
                  ? `已有 ${stats.squad.candidateCount} 位同车队友累计 1–2 局，同车满 3 局后自动上榜。`
                  : '暂无达到 3 局同车的开黑队友记录，完成更多同盟模拟对局后将自动累计展示。'}
              </p>
              <div className="d-career-empty-actions">
                <button
                  type="button"
                  className="d-career-guide-btn"
                  onClick={() => setBottomTab('archetype')}
                >
                  查看个人体系胜率榜
                </button>
              </div>
            </div>
          ) : (
            <div className="d-career-table-wrap">
              <table className="d-career-table" aria-label="开黑车队默契榜">
                <thead>
                  <tr>
                    <th scope="col">队友</th>
                    <th scope="col">同车场次</th>
                    <th scope="col">同车胜率</th>
                    <th scope="col">帮你兜底</th>
                    <th scope="col">场均削血</th>
                    <th scope="col">3等1独等</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.squad.rows.map(row => (
                    <tr key={row.name}>
                      <td data-label="队友">
                        <strong className="d-career-peer-name">{row.name}</strong>
                      </td>
                      <td data-label="同车场次">{row.matches} 局</td>
                      <td data-label="同车胜率" className="is-win">{formatPct(row.winRate)}</td>
                      <td data-label="帮你兜底" className="is-assist">
                        {row.helpedMeKills} 只
                        {row.iHelpedKills > 0 && (
                          <small className="d-career-td-sub">我帮 {row.iHelpedKills}</small>
                        )}
                      </td>
                      <td data-label="场均削血">{formatPct(row.avgBossDamageShare)}</td>
                      <td data-label="3等1独等">{row.totalSoloWaitSec.toFixed(1)}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : stats.archetypes.length === 0 ? (
          <div className="d-career-empty-guide" role="status">
            <p>
              {loading
                ? '正在整理本机生涯对局记录…'
                : '当前筛选条件下暂无符合条件的卫戍协议对局，打完一局后将自动归档。'}
            </p>
          </div>
        ) : (
          <div className="d-career-table-wrap">
            <table className="d-career-table" aria-label="个人体系胜率榜">
              <thead>
                <tr>
                  <th scope="col">主激活体系</th>
                  <th scope="col">场次</th>
                  <th scope="col">通关率</th>
                  <th scope="col">{playType === 'solo' ? '均推进 / 最高叠层' : '场均削血 / 最高叠层'}</th>
                  <th scope="col">场均漏怪</th>
                </tr>
              </thead>
              <tbody>
                {stats.archetypes.map(row => (
                  <tr key={row.archetype}>
                    <td data-label="主激活体系">
                      <strong className="d-career-arch-name">{row.archetype}</strong>
                    </td>
                    <td data-label="场次">{row.matches} 局</td>
                    <td data-label="通关率" className="is-win">{formatPct(row.winRate)}</td>
                    <td data-label={playType === 'solo' ? '均推进 / 叠层' : '削血 / 叠层'}>
                      {playType === 'solo' ? `R${row.avgRound.toFixed(1)}` : formatPct(row.avgBossShare)}
                      {' · '}
                      {row.maxStacks > 0 ? `${row.maxStacks} 层` : '—'}
                    </td>
                    <td data-label="场均漏怪" className={row.avgLeaks === 0 ? 'is-clean' : undefined}>
                      {row.avgLeaks.toFixed(1)} 只
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
