// 青逝痕 Tenkinoko 制作
import { memo, useId, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, History, ListFilter } from 'lucide-react';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { CAREER_CORE_BONDS, careerCoreBonds, type CareerLedgerEntry } from './careerLedger';

export function CareerBondPicker({
  selected, onSelect, match, onMatch, counts,
}: {
  selected: readonly string[];
  onSelect: (names: readonly string[]) => void;
  match: 'any' | 'all';
  onMatch: (value: 'any' | 'all') => void;
  counts: ReadonlyMap<string, number>;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="d-career-bonds">
      <div className="d-career-bond-head">
        <button type="button" className="d-career-bond-toggle" aria-expanded={open}
          aria-controls={panelId} onClick={() => setOpen(!open)}>
          <ListFilter size={15} aria-hidden="true" />
          <strong>筛选大盟约</strong>
          <span>{selected.length
            ? `${selected.length > 1 ? (match === 'all' ? '全部' : '任一') + ' · ' : ''}${selected.join('、')}`
            : '本人激活 · 不限'}</span>
          <ChevronDown size={15} aria-hidden="true" />
        </button>
        {selected.length > 0 && (
          <button type="button" className="d-career-guide-btn" onClick={() => onSelect([])}>清空盟约</button>
        )}
      </div>
      <div id={panelId} className="d-career-bond-options" hidden={!open}>
        <div className="d-career-match-mode">
          <div className="d-career-seg" role="group" aria-label="大盟约匹配方式">
            <button type="button" aria-pressed={match === 'any'} onClick={() => onMatch('any')}>任意一个</button>
            <button type="button" aria-pressed={match === 'all'} onClick={() => onMatch('all')}>全部激活</button>
          </div>
          <small>数字为本人激活过该盟约的局数。未确认的盟约不计入。</small>
        </div>
        <div className="d-career-bond-grid" role="group" aria-label="本人激活的大盟约">
          {CAREER_CORE_BONDS.map(name => {
            const checked = selected.includes(name);
            return (
              <button key={name} type="button" className="d-career-chip" aria-pressed={checked}
                onClick={() => onSelect(checked ? selected.filter(item => item !== name) : [...selected, name])}>
                <CovenantEmblemSvg name={name} size={20} />
                <span>{name}</span>
                {checked && <Check size={13} strokeWidth={3} aria-hidden="true" />}
                <b>{counts.get(name) ?? 0}</b>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const PAGE_SIZE = 4;

export const CareerMatchHistory = memo(function CareerMatchHistory({
  matches, selected, loading, clearRate, formatDate, availableReportIds, onJumpToReport,
}: {
  matches: CareerLedgerEntry[];
  selected: readonly string[];
  loading: boolean;
  clearRate: string;
  formatDate: (ms: number) => string;
  availableReportIds?: ReadonlySet<string>;
  onJumpToReport?: (id: string) => void;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(matches.length / PAGE_SIZE);
  const current = Math.min(page, Math.max(0, pages - 1));
  const start = current * PAGE_SIZE;

  return (
    <section className="d-career-section d-career-history" aria-label="历史对局">
      <header className="d-career-section-head">
        <h2>
          <span className="d-career-slash" aria-hidden="true">//</span>
          <History size={15} aria-hidden="true" />
          历史对局
        </h2>
        <small role="status">{matches.length} 局{matches.length ? ` · 通关率 ${clearRate}` : ''}</small>
        {pages > 1 && (
          <div className="d-career-pager">
            <button type="button" className="d-career-guide-btn" aria-label="上一页对局"
              disabled={current === 0} onClick={() => setPage(current - 1)}>
              <ChevronLeft size={15} aria-hidden="true" />
            </button>
            <span>{current + 1} / {pages}</span>
            <button type="button" className="d-career-guide-btn" aria-label="下一页对局"
              disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>
        )}
      </header>
      {!matches.length ? (
        <div className="d-career-empty-guide">
          <p>{loading ? '正在整理本机对局…' : selected.length
            ? '没有符合条件的对局。缺少本人激活记录的场次不会计入，可清空盟约查看。'
            : '当前范围暂无历史对局，可调整筛选条件。'}</p>
        </div>
      ) : (
        <div className="d-career-match-grid">
          {matches.slice(start, start + PAGE_SIZE).map(entry => {
            const bonds = careerCoreBonds(entry);
            const source = entry.sourceReportId;
            const canOpen = source && availableReportIds?.has(source) && onJumpToReport;
            return (
              <article key={entry.matchKey} className="d-career-match">
                <div className="d-career-match-meta">
                  <strong className={entry.clearedFinal ? 'is-clear' : undefined}>
                    {entry.clearedFinal ? '已通关' : '未通关'}
                  </strong>
                  <span>{entry.difficulty}</span>
                  {entry.maxRound > 0 && <b>R{entry.maxRound}</b>}
                  <time>{formatDate(entry.endedAt)}</time>
                </div>
                <div className="d-career-match-body">
                  <div className="d-career-match-bonds" aria-label="本人激活的大盟约">
                    {bonds.length ? bonds.map(name => (
                      <span key={name} className={selected.includes(name) ? 'is-selected' : undefined}>
                        <CovenantEmblemSvg name={name} size={16} />{name}
                      </span>
                    )) : <small>{entry.selfSeat == null ? '本人席位未确认' : '暂无大盟约激活记录'}</small>}
                  </div>
                  {canOpen ? (
                    <button type="button" className="d-career-jump-btn" onClick={() => onJumpToReport(source)}>
                      <ExternalLink size={12} aria-hidden="true" />查看原战报
                    </button>
                  ) : <small>仅存摘要</small>}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
});
