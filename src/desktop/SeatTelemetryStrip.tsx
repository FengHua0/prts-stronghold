// 青逝痕 Tenkinoko 制作
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, Heart, Skull } from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import type { BattleReport } from './battleReportData';
import { seatDisplayText } from './BattleReportPanels';
import { isArchivedBattleReport, type ReportSeat } from './battleReports';
import { metricText } from './battleRoundOutcome';
import { isSoloMode } from './combatTelemetry';
import { formatCovenantChipLabel, formatCovenantChipTitle, formatCovenantsTooltip, visibleSeatCovenants } from './covenantBonds';
import { useDesktopTheme } from './desktopTheme';
import { buildSeatTelemetryMetrics, computePrepReadyState } from './hudTelemetryViewModel';
import { contrastInkForHex, getThemeChartPalette } from './prtsChartKit';

export interface SeatTelemetryStripProps {
  report: BattleReport;
  focusSeat: number | null;
  onSelectSeat?(seat: ReportSeat): void;
  onResetPerspective?(): void;
  layout?: 'auto-4col' | 'grid-2x2';
  compact?: boolean;
  showScopeBar?: boolean;
  title?: string;
  live?: boolean;
}

export function SeatTelemetryStrip({
  report,
  focusSeat,
  onSelectSeat,
  onResetPerspective,
  layout = 'auto-4col',
  compact = false,
  showScopeBar = true,
  title,
  live,
}: SeatTelemetryStripProps) {
  const solo = isSoloMode(report.mode);
  const isLiveReport = live ?? !isArchivedBattleReport(report);
  const prepReady = useMemo(
    () => computePrepReadyState(report, { live: isLiveReport }),
    [isLiveReport, report],
  );
  const maxRound = Math.max(1, Math.min(15, report.current || report.rounds.at(-1)?.number || 1));
  const [cumulative, setCumulative] = useState(true);
  const [selectedRound, setSelectedRound] = useState(maxRound);

  useEffect(() => {
    if (cumulative) setSelectedRound(maxRound);
  }, [cumulative, maxRound]);

  const effectiveRound = Math.max(1, Math.min(maxRound, selectedRound));

  const { cards, maxMetric, team } = useMemo(() => {
    const stats = buildSeatTelemetryMetrics(report, cumulative ? 'all' : effectiveRound);
    const list = stats.cards.map(card => {
      const s = card.seat;
      const lineup = report.lineups[s];
      const hp = report.hp[s];
      const elim = report.eliminated[s];
      const bonds = visibleSeatCovenants(lineup, report.deckPool, compact ? 4 : 8);
      return {
        ...card,
        label: seatDisplayText(s, report),
        isSelf: report.self === s,
        isFocus: focusSeat === s,
        hp,
        shopLevel: Math.max(lineup?.shopLevel ?? 0, report.shopLevels?.[s] ?? 0) || null,
        elim,
        eliminated: elim !== undefined,
        bonds,
      };
    });

    return { ...stats, cards: list };
  }, [compact, cumulative, effectiveRound, focusSeat, report]);

  const stepRound = (delta: number) => {
    if (cumulative) {
      setCumulative(false);
      setSelectedRound(maxRound);
      return;
    }
    setSelectedRound(prev => Math.max(1, Math.min(maxRound, prev + delta)));
  };

  const isLiteBrand = PRODUCT_BRAND.mode === 'telemetry';
  const themeId = useDesktopTheme();
  const chart = getThemeChartPalette(themeId);
  const accentColor = themeId === 'protocol'
    ? '#1de2b0'
    : themeId === 'ursus'
      ? '#f29b24'
      : themeId === 'closure'
        ? (isLiteBrand ? '#1cf2ff' : '#ffd83d')
        : (isLiteBrand ? '#22d3ee' : '#ffe600');
  const accentFg = contrastInkForHex(accentColor);
  const assistColor = chart.blue;
  const assistFg = contrastInkForHex(assistColor);
  const stripStyle = {
    ['--u-accent' as string]: accentColor,
    ['--u-accent-fg' as string]: accentFg,
    ['--u-assist' as string]: assistColor,
    ['--u-assist-fg' as string]: assistFg,
    ['--u-warn' as string]: chart.ochre,
    ['--u-danger' as string]: chart.crimson,
    ['--u-safe' as string]: chart.sage,
  } as CSSProperties;

  return (
    <section
      className="d-unified-seats"
      data-layout={solo ? 'solo' : layout}
      data-compact={compact}
      data-brand={isLiteBrand ? 'lite' : 'full'}
      data-theme={themeId}
      style={stripStyle}
      aria-label={solo ? '单兵实时态势' : '四席实时态势'}
    >
      {showScopeBar && (
        <header className="d-unified-seats-bar">
          <div className="d-unified-seats-left">
            {title && (
              <span className="d-unified-seats-title">
                <b className="d-unified-slash">//</b>
                {title}
              </span>
            )}
            <div className="d-unified-seg" role="group" aria-label="漏兜统计范围">
              <button
                type="button"
                data-active={cumulative}
                onClick={() => setCumulative(true)}
              >
                累计
              </button>
              <button
                type="button"
                data-active-round={!cumulative}
                onClick={() => {
                  setCumulative(false);
                  setSelectedRound(maxRound);
                }}
              >
                单回合
              </button>
            </div>
            <div className="d-unified-stepper">
              <button type="button" onClick={() => stepRound(-1)} aria-label="上一回合" title="上一回合">
                <ChevronLeft size={12} />
              </button>
              <span>{cumulative ? `R1-${String(maxRound).padStart(2, '0')}` : `R${String(effectiveRound).padStart(2, '0')}`}</span>
              <button type="button" onClick={() => stepRound(1)} aria-label="下一回合" title="下一回合">
                <ChevronRight size={12} />
              </button>
            </div>
            {onResetPerspective && focusSeat !== null && focusSeat !== report.self && !solo && (
              <button type="button" className="d-unified-reset-btn" onClick={onResetPerspective}>
                回自己视角
              </button>
            )}
          </div>

          {!solo && (
            <div className="d-unified-pills" aria-label="队伍漏兜汇总">
              <span className="d-unified-pill" data-tone={team.leaks?.value ? 'leak' : 'muted'}>
                漏 {metricText(team.leaks)}
              </span>
              <span className="d-unified-pill" data-tone={team.assists?.value ? 'assist' : 'muted'}>
                兜 {metricText(team.assists)}
              </span>
              <span className="d-unified-pill" data-tone={team.escaped?.value ? 'escape' : 'muted'}>
                {team.escaped?.value === 0 ? '零逃' : `逃 ${metricText(team.escaped)}`}
              </span>
            </div>
          )}
        </header>
      )}

      {prepReady && (
        <div
          className="d-unified-prep-bar"
          data-testid="seat-prep-summary"
          data-solo={prepReady.soloBottleneckSeat !== null ? 'true' : undefined}
        >
          <span>
            准备进度 {prepReady.readyCount}/{prepReady.aliveCount}
            {prepReady.soloBottleneckSeat !== null ? ` · ${prepReady.soloBottleneckSeat}席未准备` : ''}
          </span>
        </div>
      )}

      <div className="d-unified-seats-grid">
        {cards.map(card => {
          const assistPct = ((card.assists?.value ?? 0) / maxMetric) * 100;
          const coveredPct = (card.covered / maxMetric) * 100;
          const escapedPct = ((card.escaped?.value ?? 0) / maxMetric) * 100;
          const assistTone = card.assists?.value ? 'assist' : undefined;
          const leakTone = card.escaped?.value ? 'escape' : card.leaks?.value ? 'leak' : undefined;
          const seatPrep = !card.eliminated ? (prepReady?.bySeat[card.seat] ?? null) : null;
          const interactive = Boolean(onSelectSeat && !solo);
          const Tag = interactive ? 'button' : 'div';
          return (
            <Tag
              key={card.seat}
              {...(interactive ? { type: 'button' as const, onClick: () => onSelectSeat?.(card.seat) } : {})}
              className="d-unified-seat-card"
              data-self={card.isSelf}
              data-focus={card.isFocus}
              data-escaped={escapedPct > 0 && !card.eliminated}
              data-eliminated={card.eliminated}
              data-prep-solo={seatPrep?.isSoloBottleneck ? 'true' : undefined}
              title={interactive ? '点击切换主视角席位' : undefined}
            >
              <div className="d-unified-seat-top">
                <span className="d-unified-seat-ident">
                  {card.isSelf && <b className="d-unified-me-tag">我</b>}
                  {!card.isSelf && card.isFocus && <b className="d-unified-view-tag">视角</b>}
                  <span className="d-unified-seat-name">{card.label}</span>
                </span>
                <span className="d-unified-seat-meta">
                  {card.eliminated ? (
                    <span className="d-unified-elim-tag">
                      <Skull size={11} />R{card.elim}淘汰
                    </span>
                  ) : (
                    <>
                      {seatPrep && (
                        <span
                          className={`d-prep-badge is-${seatPrep.state}`}
                          data-testid={`seat-prep-badge-${card.seat}`}
                          data-prep-state={seatPrep.state}
                        >
                          {seatPrep.label}
                        </span>
                      )}
                      <span className="d-unified-hp" data-low={(card.hp ?? 99) <= 5}>
                        <Heart size={10} />
                        <b>{card.hp ?? '—'}</b>
                      </span>
                      <span className="d-unified-tier-chip">
                        {card.shopLevel ? `${card.shopLevel}本` : '—'}
                      </span>
                    </>
                  )}
                </span>
              </div>

              {!card.eliminated && card.bonds.shown.length > 0 && (
                <div
                  className="d-unified-bonds"
                  aria-label="当前激活盟约"
                  title={formatCovenantsTooltip(card.bonds.all)}
                >
                  {card.bonds.shown.map(b => (
                    <span
                      key={b.name}
                      className="d-unified-bond-chip"
                      data-active={b.active}
                      data-tier={b.tierTone ?? 'normal'}
                      title={formatCovenantChipTitle(b)}
                    >
                      {formatCovenantChipLabel(b, compact ? 'compact' : 'full')}
                    </span>
                  ))}
                  {card.bonds.hiddenCount > 0 && (
                    <span
                      className="d-unified-bond-more"
                      title={formatCovenantsTooltip(card.bonds.all)}
                    >
                      +{card.bonds.hiddenCount}
                    </span>
                  )}
                </div>
              )}

              {card.eliminated && (cumulative || effectiveRound > card.elim) ? (
                <div className="d-unified-recycled">持卡已回流共享池</div>
              ) : (
                <div className="d-unified-bars">
                  <div className="d-unified-bar-row">
                    <span className="d-unified-bar-tag" data-tone={assistTone}>兜</span>
                    <span className="d-unified-bar-track">
                      {assistPct > 0 && <i className="is-assist" style={{ width: `${assistPct}%` }} />}
                    </span>
                    <b className="d-unified-bar-val" data-tone={assistTone}>
                      {card.assists?.value ? '+' : ''}{metricText(card.assists)}
                    </b>
                  </div>
                  <div className="d-unified-bar-row">
                    <span className="d-unified-bar-tag" data-tone={leakTone}>漏</span>
                    <span className="d-unified-bar-track">
                      {coveredPct > 0 && <i className="is-covered" style={{ width: `${coveredPct}%` }} />}
                      {escapedPct > 0 && <i className="is-escaped" style={{ width: `${escapedPct}%` }} />}
                    </span>
                    <b className="d-unified-bar-val" data-tone={leakTone}>
                      {metricText(card.leaks)}{card.escaped?.value ? ` 逃${metricText(card.escaped)}` : ''}
                    </b>
                  </div>
                </div>
              )}
            </Tag>
          );
        })}
      </div>
    </section>
  );
}
