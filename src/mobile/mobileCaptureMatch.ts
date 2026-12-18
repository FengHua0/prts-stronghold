import type { MobileCaptureState } from './MobileCapturePanel';

type MatchSnapshot = Pick<MobileCaptureState,
  'running' | 'status' | 'round' | 'phase' | 'overlayPresence' | 'inActiveMatch' | 'sessionFresh' | 'selfSeat' |
  'player_conn_states' | 'seats' | 'bansConfirmed' | 'bannedCovenants' | 'bannedOperators'>;

// 不确定时既不清 Ban，也不把可能已离局的快照回填到跟打。
export function mobileMatchState(cap: MatchSnapshot): 'active' | 'draft' | 'waiting' | 'outside' | 'uncertain' {
  if (cap.overlayPresence === 'EXITED' || cap.phase === 'end' || cap.phase === 'result') return 'outside';
  if (cap.status === 'error' || cap.overlayPresence === 'SUSPECT') return 'uncertain';
  if (cap.running === false) return 'outside';
  if (!cap.running) return 'uncertain';
  if (cap.sessionFresh === false) return 'waiting';
  if (cap.inActiveMatch === undefined) {
    const connection = cap.player_conn_states?.[String(cap.selfSeat)]
      ?? cap.seats?.find(seat => seat.isSelf || seat.seat === cap.selfSeat)?.connState;
    if (connection === 3) return 'outside';
  }
  if (cap.round === 0 && (cap.bansConfirmed || cap.bannedCovenants?.length || cap.bannedOperators?.length)) return 'draft';
  if (cap.phase === 'idle' || cap.phase === 'lobby') return 'outside';
  if (cap.round === 0) return 'waiting';
  return cap.inActiveMatch !== false && cap.round > 0 ? 'active' : 'uncertain';
}
