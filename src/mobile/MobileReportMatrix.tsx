// 青逝痕 Tenkinoko 制作
import type { MobileCaptureRoundSummary, MobileCaptureState } from './MobileCapturePanel';

type Capture = Pick<MobileCaptureState, 'phase' | 'round' | 'rounds' | 'seats' | 'leak'>;
type Seat = MobileCaptureRoundSummary['seats'][number];

// 与 roundMetrics 一致：缺失不是 0，不用扣血、怪物数量或其他席位反推本席。
function readCell(seat: Seat, settled: boolean) {
  function metric(value: number, known?: boolean) {
    if (!Number.isSafeInteger(value) || value < 0) return undefined;
    // 旧桥会给未结算席位预填 0，只保留已经观测到的正数。
    return (known ?? (settled || value > 0)) ? value : undefined;
  }
  return {
    leaked: metric(seat.leaked, seat.leakKnown),
    assisted: metric(seat.assisted, seat.assistKnown),
    escaped: metric(seat.escaped, seat.escapeKnown),
  };
}

type Cell = ReturnType<typeof readCell>;

function MatrixCell({ cell }: { cell: Cell | null | undefined }) {
  if (!cell) {
    const reason = cell === null ? '已淘汰' : '该回合缺席或未采集';
    return <td className="is-elim-cell" title={reason} aria-label={reason}>—</td>;
  }
  const { assisted, leaked, escaped } = cell;
  const label = `兜底 ${assisted ?? '未确认'}，漏怪 ${leaked ?? '未确认'}，逃脱 ${escaped ?? '未确认'}`;
  if (assisted === 0 && leaked === 0 && escaped === 0) return <td className="is-zero" aria-label={label}>0</td>;
  if (assisted === undefined && leaked === undefined && escaped === undefined) {
    return <td className="is-unknown" aria-label={label} title={label}>—</td>;
  }
  const partial = assisted === undefined || leaked === undefined || escaped === undefined;
  return (
    <td aria-label={label} title={label}>
      <span className="mlite-matrix-values">
        {assisted ? <b className="is-assist">兜+{assisted}</b> : partial && <span>兜{assisted ?? '—'}</span>}
        {leaked ? (
          <b className={escaped ? 'is-escape' : 'is-leak'}>漏{leaked}{escaped ? `(逃${escaped})` : ''}</b>
        ) : partial && <span>漏{leaked ?? '—'}</span>}
        {!!escaped && !leaked && <b className="is-escape">逃{escaped}</b>}
        {partial && !escaped && <span>逃{escaped ?? '—'}</span>}
      </span>
    </td>
  );
}

/** 矩阵、主窗、浮窗与 Lite 统一按席位和回合取值。selected=0 表示累计。 */
export function buildMobileReportMetrics(capture: Capture | null, selected = 0) {
  const seats = Array.isArray(capture?.seats) ? capture.seats : [];
  const rounds = Array.isArray(capture?.rounds) ? capture.rounds : [];
  // 标题、结算判断和累计范围共用桥回合，不跟随手动选中的回合。
  const currentRound = capture?.round ?? 0;
  // 淘汰回合可随总席位或某一帧回合记录下发，不能从当前血量反推历史。
  const eliminated = new Map<number, number>();
  for (const row of rounds) {
    for (const s of Array.isArray(row.seats) ? row.seats : []) {
      if (s.elimRound && s.elimRound > 0) eliminated.set(s.seat, s.elimRound);
    }
  }
  for (const s of seats) {
    if (s.elimRound && s.elimRound > 0) eliminated.set(s.seat, s.elimRound);
  }
  const byRound = new Map(rounds.filter(row => Number.isInteger(row.round) && row.round > 0 && row.round <= currentRound).map(row => [row.round, row]));
  const rows = [...byRound.values()].sort((a, b) => b.round - a.round).map(row => {
    const settled = row.round < currentRound
      || (row.round === currentRound && (capture?.phase === 'settle' || capture?.phase === 'end'));
    const roundSeats = Array.isArray(row.seats) ? row.seats : [];
    const cells = seats.map(s => {
      // 桥会补齐四席。淘汰当回合仍有结算，之后的占位不参与累计完整性检查。
      const elimRound = eliminated.get(s.seat);
      if (elimRound !== undefined && row.round > elimRound) return null;
      const seat = roundSeats.find(item => item.seat === s.seat);
      return seat ? readCell(seat, settled) : undefined;
    });
    return { round: row.round, cells };
  });
  const round = byRound.get(selected);
  const scope = selected ? rows.filter(r => r.round === selected) : rows;
  const complete = selected ? !!round : currentRound > 0 && rows.length === currentRound;
  function metric(key: keyof Cell, value?: number, index?: number) {
    const values = scope.flatMap(row => index === undefined ? row.cells : [row.cells[index]])
      .filter(cell => cell !== null).map(cell => cell?.[key]);
    const observed = values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
    if (complete && values.length && values.every(v => v !== undefined)) return observed;
    // 单回合分席以该格为准；累计明细缺包时，仍保留原生已知的正数。
    if ((index === undefined || !selected) && value && Number.isSafeInteger(value) && value > 0) return value;
    if (observed > 0) return observed;
    return undefined;
  }
  const totals = {
    leaked: metric('leaked', selected ? round?.totalLeaks : capture?.leak?.cumLeaks),
    assisted: metric('assisted', selected ? round?.totalAssisted : capture?.leak?.cumAssisted),
    escaped: metric('escaped', selected ? round?.totalEscaped : capture?.leak?.cumEscaped),
  };
  const displaySeats = seats.map((seat, i) => {
    const leaked = metric('leaked', seat.leaked, i);
    const assisted = metric('assisted', seat.assisted, i);
    const escaped = metric('escaped', seat.escaped, i);
    const covered = selected ? round?.seats?.find(s => s.seat === seat.seat)?.covered : seat.covered;
    return { ...seat, leaked: leaked ?? 0, assisted: assisted ?? 0, escaped: escaped ?? 0, covered: covered ?? 0,
      leakKnown: leaked !== undefined, assistKnown: assisted !== undefined };
  });
  const maxMetric = Math.max(1, ...displaySeats.map(s => Math.max(s.leaked, s.assisted)));
  return { rows, seats, totals, displaySeats, maxMetric, currentRound };
}

export function MobileLeakPills({ totals }: { totals: ReturnType<typeof buildMobileReportMetrics>['totals'] }) {
  return (
    <div className="mlite-top-pills">
      <span className={`mlite-pill${totals.leaked ? ' is-leak' : ''}`}>漏 {totals.leaked ?? '—'}</span>
      <span className={`mlite-pill${totals.assisted ? ' is-assist' : ''}`}>兜 {totals.assisted ?? '—'}</span>
      <span className={`mlite-pill${totals.escaped ? ' is-escape' : ''}`}>{totals.escaped === 0 ? '零逃' : `逃 ${totals.escaped ?? '—'}`}</span>
    </div>
  );
}

export function MobileReportMatrix({ capture, lite = false }: { capture: Capture | null; lite?: boolean }) {
  if (!capture) return null;
  const { seats, rows, totals, currentRound } = buildMobileReportMetrics(capture);
  return (
    <section className="mlite-panel mlite-matrix-panel" aria-label="本局回合漏兜矩阵">
      <div className="mlite-panel-head mlite-matrix-head">
        <span className="mlite-matrix-title">
          // {lite ? '本局 ' : ''}{currentRound > 0 ? `R01–R${String(currentRound).padStart(2, '0')} ` : ''}{lite ? '回合汇总' : '回合漏兜矩阵'}
        </span>
        <span className="mlite-matrix-summary">
          <span className="mlite-matrix-stat">漏{totals.leaked ?? '—'}</span>
          <span aria-hidden="true">·</span>
          <span className="mlite-matrix-stat">兜{totals.assisted ?? '—'}</span>
          <span aria-hidden="true">·</span>
          <span className="mlite-matrix-stat">逃{totals.escaped ?? '—'}</span>
        </span>
      </div>
      <div className="mlite-matrix-scroll">
        <table className="mlite-matrix-table">
          <thead>
            <tr>
              <th>回合</th>
              {seats.map(s => (
                <th key={s.seat} className={s.isSelf ? 'is-self-col' : undefined} title={s.name}>
                  <span className="mlite-matrix-seat-head">
                    {s.isSelf && <em className="mlite-matrix-me">我·</em>}
                    <span className="mlite-matrix-seat-name">{s.name}</span>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.round}>
                <td className={`mlite-matrix-round${row.cells.some(cell => cell?.escaped) ? ' is-escape' : ''}`}>
                  R{String(row.round).padStart(2, '0')}
                </td>
                {row.cells.map((cell, i) => <MatrixCell key={seats[i].seat} cell={cell} />)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
