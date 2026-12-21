# 青逝痕 Tenkinoko 制作
"""Round statistics derived from decoded Garrison Protocol messages."""
from collections import Counter
from dataclasses import dataclass, field
from math import floor
import struct
from time import monotonic
from typing import Iterable, Mapping
from . import operator_catalog as _op_catalog
from .operator_catalog import (
    CHESS_BY_IDENTIFIER,
    TRAP_BY_IDENTIFIER,
    get_shop_slots,
    resolve_char_by_numeric_id,
    resolve_chess_identifier,
    resolve_chess_tier,
    resolve_mode_info,
    resolve_operator_name,
    resolve_strategist_name,
    resolve_trap_identifier,
)
from .wave_power import EnemyInstance, _enemy, _power, player_for_escapes, resolve_enemy_id, wave_report
from .wire import EscapedEnemy, SpawnGroup, SpawnPreview
PREP_TRACE_MAX_FRAMES = 800
BOSS_ROUNDS = (14, 15)
MAX_UPLINK_HIT_DAMAGE = 20_000_000
HelpKill = tuple[int, bool, int] | tuple[int, bool, int, int] | tuple[int, bool, int, int, str]
StepAction = tuple[int, tuple[int, ...]]

from .operator_catalog import BOND_IDENTIFIER_TO_ID, BOND_ID_TO_NAME


def _has_packed_board_positions(positions: Mapping | None) -> bool:
    if not positions:
        return False
    return any(isinstance(p, int) and not isinstance(p, bool) and p >= 65536 for p in positions.values())


def _is_deployed_position(pos_val, has_packed_board: bool) -> bool:
    if not isinstance(pos_val, (int, float)) or isinstance(pos_val, bool):
        return False
    return pos_val > 0 if has_packed_board else pos_val >= 0


def _strip_chess_grade(chess_id: str) -> str:
    clean = (chess_id or "").strip()
    if clean.endswith("_a") or clean.endswith("_b"):
        return clean[:-2]
    return clean


def _match_own_squad_slot(
    slots: Iterable[Mapping],
    char_id: str,
    chess_id: str,
    name: str,
) -> Mapping | None:
    """Match a piece strictly against its OWN seat's squad slots (never cross-seat)."""
    slot_list = tuple(slots or ())
    if not slot_list:
        return None
    clean_char = (char_id or "").strip()
    has_real_char = bool(clean_char and not clean_char.startswith("piece_"))
    clean_chess = (chess_id or "").strip()
    base_chess = _strip_chess_grade(clean_chess) if clean_chess else ""
    clean_name = (name or "").strip()

    if has_real_char:
        for slot in slot_list:
            if str(slot.get("char_id") or "").strip() == clean_char:
                return slot
    if clean_chess:
        for slot in slot_list:
            s_chess = str(slot.get("chess_id") or "").strip()
            s_char = str(slot.get("char_id") or "").strip()
            if has_real_char and s_char and s_char != clean_char:
                continue
            if s_chess and (s_chess == clean_chess or _strip_chess_grade(s_chess) == base_chess):
                return slot
    if clean_name:
        for slot in slot_list:
            s_char = str(slot.get("char_id") or "").strip()
            if has_real_char and s_char and s_char != clean_char:
                continue
            if s_char and resolve_operator_name(s_char) == clean_name:
                return slot
    return None


def decode_raw_bonds(raw_bonds, *, detailed: bool = False, previous=()) -> list[dict]:
    """解析 7 字节盟约帧：b0=激活态，b1..b2(>H)=永久层数，b3..b4(>H)=附加/临时层数，b5=官方1..26枚举号，b6=人数。"""
    # Only occupied 328 board updates carry a patch. Seed it with the latest
    # live rows so an explicit zero can remove one ID without dropping others.
    decoded: dict[str, dict] = {row['bond_id']: row for row in previous}
    for item in raw_bonds or ():
        if not isinstance(item, str) or len(item) != 14:
            continue
        try:
            raw = bytes.fromhex(item)
        except ValueError:
            continue
        if len(raw) != 7:
            continue
        bond_id = BOND_IDENTIFIER_TO_ID.get(raw[5])
        if not bond_id:
            continue
        active = raw[0] != 0
        base_stacks = (raw[1] << 8) | raw[2]
        temp_stacks = (raw[3] << 8) | raw[4]
        total_stacks = base_stacks + temp_stacks
        op_count = raw[6]
        if not active and total_stacks <= 0 and op_count <= 0:
            decoded.pop(bond_id, None)
            continue
        if detailed:
            entry = {
                "bond_id": bond_id,
                "name": BOND_ID_TO_NAME.get(bond_id, bond_id),
                "active": active,
                "count": op_count,
                "base_stacks": min(999, max(0, base_stacks)),
                "temp_stacks": min(999, max(0, temp_stacks)),
                "stacks": min(999, max(0, total_stacks)),
            }
        else:
            entry = {
                "bond_id": bond_id,
                "stacks": min(999, max(0, total_stacks)),
                "count": op_count,
                "active": active,
            }
            if temp_stacks > 0:
                entry["temp_stacks"] = min(999, temp_stacks)
        decoded[bond_id] = entry
    return list(decoded.values())

def _loadout_bonds(loadout: Mapping) -> list[dict]:
    # Live updates are copy-on-write. A later full board replaces them, even
    # when the new total is lower. Never use a historical peak as a live value.
    live = loadout.get('live_bonds')
    return [dict(b) for b in live] if live is not None else decode_raw_bonds(loadout.get('raw_bonds'), detailed=True)


def _enemy_outcome(enemy_id: str, count: int) -> dict:
    name, raw, factor = _enemy(enemy_id)
    return {'id': enemy_id, 'name': name, 'count': count,
            'unit_power': _power(raw, factor) if raw is not None else None}


def boss_player_damage(data: dict) -> tuple[dict[int, int], dict[int, int]]:
    """Resolve player totals and usable settlement rows from a saved round."""
    combat = data.get('boss_totals', {})
    settlement = data.get('boss_settlement', {})
    damaging_players = {row['player'] for row in data.get('boss_official', ()) if row['damage'] > 0}
    damaging_players.update((player for player, ratio in data.get('boss_ratios', {}).items() if ratio > 0))
    has_damage = bool(damaging_players) or any(combat.values()) or any(settlement.values())
    def usable(snapshot):
        if has_damage and (not any(snapshot.values())):
            return {}
        else:
            return {player: damage for player, damage in snapshot.items() if damage or player not in damaging_players}
    settled = usable(settlement)
    return ({**usable(combat), **settled}, settled)
def _single(value: float) -> float:
    return struct.unpack('=f', struct.pack('=f', value))[0]
def _avatar_percent(ratio: float) -> int:
    return floor(_single(_single(ratio) * 100))
@dataclass
class RoundStats:
    phase: str = 'other'
    leaks: Counter[int] | None = None
    local_leaks: dict[int, int] = field(default_factory=dict)
    realtime_self_escapes: set[tuple[int, bool]] = field(default_factory=set)
    realtime_help_escapes: set[tuple[int, bool]] = field(default_factory=set)
    self_finish_seen: bool = False
    self_kills: dict[int, int] = field(default_factory=dict)
    char_status: dict[int, tuple[int, int, int]] = field(default_factory=dict)
    char_info: dict[int, tuple[int, int]] = field(default_factory=dict)
    spawn_preview: tuple[SpawnPreview, ...] = ()
    prep_extras: dict[int, tuple] = field(default_factory=dict)
    boss_plan: dict | None = None
    global_effects: tuple[tuple[str, int], ...] | None = None
    player_effects: dict[int, tuple[tuple[str, int], ...]] = field(default_factory=dict)
    spawn_groups: tuple[SpawnGroup, ...] = ()
    boss_spawns: tuple[SpawnGroup, ...] = ()
    escaped_details: tuple[EscapedEnemy, ...] | None = None
    escaped_special: dict[tuple[int, bool], bool] = field(default_factory=dict)
    local_escaped: dict[int, tuple[EscapedEnemy, ...]] = field(default_factory=dict)
    spawn_instances: set[tuple[int, int]] = field(default_factory=set)
    enemy_ids: dict[EnemyInstance, set[str]] = field(default_factory=dict)
    owners: dict[tuple[int, bool], int | None] = field(default_factory=dict)
    help_kills: dict[tuple[int, bool, int], HelpKill] = field(default_factory=dict)
    help_kill_records: dict[tuple[int, bool], dict] = field(default_factory=dict)
    help_finish: tuple[HelpKill, ...] | None = None
    help_escaped: tuple[EscapedEnemy, ...] = ()
    help_finish_partial: bool = False
    skipped_hp_costs: dict[int, int] | None = None
    hp_costs: dict[int, int] = field(default_factory=dict)
    boss_totals: dict[int, int] = field(default_factory=dict)
    boss_settlement: dict[int, int] = field(default_factory=dict)
    boss_ended: bool = False
    boss_round_basis: str = ""
    boss_hp: int | None = None
    boss_live_hp: int | None = None
    boss_live_hp_sequence: tuple[int, int] = (-1, -1)
    boss_countdown_sec: int | None = None
    boss_cleared_enemies: int | None = None
    boss_countdown_sequence: tuple[int, int] = (-1, -1)
    boss_uplink_seqs: set[int] = field(default_factory=set)
    boss_acked_seqs_by_group: dict[int, set[int]] = field(default_factory=dict)
    boss_max_step_seq: int = 0
    boss_observed_step_seqs: set[int] = field(default_factory=set)
    boss_zero_damage_seq: int | None = None
    boss_pre_combat_max_seq: int = 0
    boss_combat_start_seq: int | None = None
    boss_kill_seq: int | None = None
    boss_ratios: dict[int, float] = field(default_factory=dict)
    boss_official: list[dict[str, int]] = field(default_factory=list)
    boss_rank_sequence: tuple[int, int] = ((-1), (-1))
    boss_uplink: Counter[tuple[int, int, int]] = field(default_factory=Counter)
    boss_uplink_seen: set[tuple[int, int | None, tuple[StepAction, ...]]] = field(default_factory=set)
    boss_started_at: float | None = None
    boss_last_at: float | None = None
    boss_combat_started_at: float | None = None
    boss_combat_ended_at: float | None = None
    boss_timeline: list[tuple[float, float]] = field(default_factory=list)
    seat_loadouts: dict[int, dict] = field(default_factory=dict)

    def note_boss_pre_combat_seq(self, seq: int) -> None:
        if not (0 < seq <= 36000):
            return
        if self.boss_zero_damage_seq is None or seq < self.boss_zero_damage_seq:
            self.boss_zero_damage_seq = seq
        if self.boss_combat_start_seq is None or seq < self.boss_combat_start_seq:
            if seq > self.boss_pre_combat_max_seq:
                self.boss_pre_combat_max_seq = seq

    def note_boss_combat_damage_seq(self, seq: int) -> None:
        if not (0 < seq <= 36000):
            return
        if self.boss_combat_start_seq is None or seq < self.boss_combat_start_seq:
            self.boss_combat_start_seq = seq
            if self.boss_pre_combat_max_seq >= seq:
                self.boss_pre_combat_max_seq = 0

    def note_boss_kill_seq(self, seq: int) -> None:
        if not (0 < seq <= 36000):
            return
        if self.boss_kill_seq is None or seq < self.boss_kill_seq:
            self.boss_kill_seq = seq

    def resolve_boss_combat_window(self) -> tuple[int, int, bool]:
        if self.boss_max_step_seq <= 0:
            return (0, 0, False)
        if self.boss_zero_damage_seq is not None and self.boss_combat_start_seq is None:
            return (0, 0, True)
        if self.boss_kill_seq is not None and self.boss_kill_seq > 0:
            end_seq = self.boss_kill_seq
            if self.boss_combat_start_seq is not None and end_seq < self.boss_combat_start_seq:
                end_seq = self.boss_combat_start_seq
        else:
            end_seq = self.boss_max_step_seq
        pre_verified = (
            self.boss_zero_damage_seq is not None
            and self.boss_combat_start_seq is not None
            and self.boss_zero_damage_seq <= self.boss_combat_start_seq
        )
        if pre_verified:
            start = self.boss_combat_start_seq
            assert start is not None
            if 0 < self.boss_pre_combat_max_seq < start:
                origin_seq = max(start - 15, self.boss_pre_combat_max_seq)
            else:
                origin_seq = max(0, start - 1)
        else:
            origin_seq = 0
        return (origin_seq, end_seq, False)

    def observe_enemy_id(self, owner: int, instance: int, is_token: bool, enemy_id: str) -> None:
        # Typed instance evidence survives sparse refreshes of outcome and spawn lists.
        if owner in range(1, 5) and enemy_id:
            self.enemy_ids.setdefault((owner, instance, is_token), set()).add(enemy_id)

    def enemy_id(self, owner: int | None, instance: int, is_token: bool) -> str:
        known = self.enemy_ids.get((owner, instance, is_token), ()) if owner is not None else ()
        return resolve_enemy_id(instance, is_token, known)

    def merge_help_finish(self, kills: tuple[HelpKill, ...], escaped: tuple[EscapedEnemy, ...], *, partial=False) -> None:
        # A later settlement only corrects the instances it actually lists (including ones
        # listed as escaped). Don't erase earlier evidence just because a replay is shorter.
        seen = {row[:2] for row in kills} | {(enemy.instance, enemy.is_token) for enemy in escaped}
        old_kills = tuple(row for row in self.help_finish or () if row[:2] not in seen)
        old_escaped = tuple(enemy for enemy in self.help_escaped if (enemy.instance, enemy.is_token) not in seen)
        unique = {row[:4]: row for row in old_kills}
        for row in kills:
            if row[:4] not in unique or (len(row) == 5 and row[4]):
                unique[row[:4]] = row
        self.help_finish = tuple(unique.values())
        self.help_escaped = tuple(dict.fromkeys((*old_escaped, *escaped)))
        self.help_finish_partial = partial or bool(old_kills or old_escaped)

class MatchStats:
    """Keep result snapshots and partial observations separate for one match."""
    def __init__(self):
        self.players = {}
        self.rounds = {}
        self.current_round = 0
        self.broadcast_milestones: list[dict] = []
        self.spawn_plan = {}
        self.hp = {}
        self.streaks: dict[int, int] = {}
        self.shop_levels: dict[int, int] = {}
        self.known_boss_plans: dict[bool, dict] = {}
        self.eliminated = {}
        self.enemy_types = ()
        self.stage_id: str = ""
        self.battle_config = {}
        self.banned_bonds: tuple[str, ...] = ()
        # A roster explicitly carries one array per seat, even when no bans
        # apply. A partial scene without that field must not clear a live round.
        self.ban_roster_seats: set[int] = set()
        self.defeated_boss_rounds: set[int] = set()
        self.observed_boss_rounds: set[int] = set()
        self.squads: dict[int, list[dict]] = {}
        self.banned_units: dict[int, list[dict]] = {}
        self.seat_loadouts: dict[int, dict] = {}
        self.prep_trace = []
        self.prep_trace_truncated = False
        self._prep_trace_first_ts = None
        self._prep_trace_last_t = 0
        self._prep_trace_last_sig = None
        self._prep_trace_first_sig = None
        self._prep_trace_seat = None
        self.seat_piece_history: dict[int, dict[int, int]] = {}
        self.self_battle_peaks: dict[int, dict[int, tuple[int, int]]] = {}
        self.loadout_revision: int = 0
        self.player_game_states = {}
        self.player_conn_states = {}
        self.runtime_alive = {}
        self.prep_force_end_ts = None
        self.prep_window = None
        self.prep_history = []
        self.prep_rounds = 0
        self.pace = {s: Counter() for s in range(1, 5)}
        self.reminders = {}
        self.instance_owners = {}
        self.stack_peaks = {}
        self.stack_generators = {}
        self.bond_stacks_revision = 0
        self._stack_events = set()
        self._stack_event_round = 0

    def prep_phase(self, number, phase, timestamp, *, has_runtime=False):
        if timestamp is None:
            return
        target = number if phase == 'prep' and number > 0 else None
        if self.prep_window == target:
            return
        if self.prep_window is not None and self.prep_history:
            self.close_prep(timestamp)
        self.prep_window = target
        self.prep_history = []
        if target and not has_runtime:
            self.record_prep(timestamp)

    def record_prep(self, timestamp):
        if timestamp is None or self.prep_window is None:
            return
        states = {s: (self.runtime_alive[s], self.player_game_states.get(s), self.player_conn_states.get(s))
                  for s in sorted(self.runtime_alive)}
        if not self.prep_history or self.prep_history[-1][1] != states:
            self.prep_history.append((timestamp, states))

    def close_prep(self, end):
        start = self.prep_history[0][0]
        duration = end - start
        if duration < 1:
            return
        ready_at = {}
        last = None
        previous = {}
        for index, (time, states) in enumerate(self.prep_history):
            stop = self.prep_history[index + 1][0] if index + 1 < len(self.prep_history) else end
            alive = [s for s, (live, _, _) in states.items() if live]
            unready = [s for s in alive if states[s][1] != 3]
            if len(alive) >= 2 and len(unready) == 1 and states[unready[0]][2] == 1:
                self.pace[unready[0]]['solo'] += max(0, stop - time)
            for s, (_, state, _) in states.items():
                old = previous.get(s)
                if old is None:
                    continue
                if old[1] == 3 and state == 2:
                    self.pace[s]['cancel'] += 1
                    ready_at.pop(s, None)
                elif old[1] != 3 and state == 3:
                    ready_at[s] = time - start
                    last = s
            previous = states
        if len(alive) >= 2:
            self.prep_rounds += 1
            for s in alive:
                p = self.pace[s]
                p['rounds'] += 1
                p['elapsed'] += duration if s in unready else ready_at.get(s, 0)
                p['timeout'] += int(s in unready)
            for s in unready or ([last] if last is not None else []):
                self.pace[s]['last'] += 1

    def pace_snapshot(self):
        if not self.prep_rounds:
            return None
        return dict(valid_rounds=self.prep_rounds, total_solo_wait_sec=round(sum(p['solo'] for p in self.pace.values()), 1),
                    seats={str(s): dict(solo_wait_sec=round(p['solo'], 1), last_ready_count=p['last'],
                                        timeout_count=p['timeout'], cancel_count=p['cancel'], valid_rounds=p['rounds'],
                                        avg_ready_sec=round(p['elapsed'] / max(1, p['rounds']), 1))
                           for s, p in self.pace.items()})

    def stack_peak(self, seat, number, identifier, temp, total):
        bond = BOND_IDENTIFIER_TO_ID.get(identifier)
        if seat not in range(1, 5) or number not in range(1, 16) or not bond or total <= 0:
            return
        pair = self.stack_peaks.setdefault((seat, bond), {}).setdefault(number, [0, 0])
        index = int(bool(temp))
        if total > pair[index]:
            pair[index] = total
            self.bond_stacks_revision += 1

    def raw_stack_peaks(self, seat, number, rows):
        for row in rows or ():
            try:
                _, base, temp, ident, _ = struct.unpack('>BHHBB', bytes.fromhex(row))
            except (ValueError, TypeError, struct.error):
                continue
            self.stack_peak(seat, number, ident, False, base)
            self.stack_peak(seat, number, ident, True, temp)

    def _record_stack_total(self, seat, number, identifier, temp, added, total, event, *, update_live=True):
        bond = BOND_IDENTIFIER_TO_ID.get(identifier)
        if (not bond or seat not in range(1, 5) or number not in range(1, 16)
                or temp not in (0, 1) or not 0 < added <= total <= 65535):
            return False
        if number != self.current_round:
            return False
        if number != self._stack_event_round:
            self._stack_events.clear()
            self._stack_event_round = number
        # A relayed step or retry must not undo a subsequent board correction.
        key = (seat, identifier, temp, total, event)
        if key in self._stack_events:
            return False
        self._stack_events.add(key)
        self.stack_peak(seat, number, identifier, temp, total)
        loadout = self.seat_loadouts.get(seat)
        if not update_live or not loadout or loadout.get('round') != number:
            return True
        rows = _loadout_bonds(loadout)
        field = 'temp_stacks' if temp else 'base_stacks'
        for row in rows:
            if row['bond_id'] != bond or not row['active'] or min(999, total) <= row[field]:
                continue
            # total is the running value of ONE component, not an increment.
            row[field] = min(999, total)
            row['stacks'] = min(999, row['base_stacks'] + row['temp_stacks'])
            loadout['live_bonds'] = rows
            self.rounds.setdefault(number, RoundStats()).seat_loadouts[seat] = dict(loadout)
            self.loadout_revision += 1
            break
        return True

    def add_bond_updates(self, source, updates, self_seat, req_seq=None):
        # Preserve the historical estimate, but the sender of a relayed 339
        # is not proof of ownership for the current board.
        owner = self.instance_owners.get(source)
        seat, ident, equip = owner or (self_seat, None, False)
        if seat not in range(1, 5) or not self.current_round:
            return
        info = resolve_trap_identifier(ident) if equip else resolve_chess_identifier(ident)
        for temp, identifier, added, total in updates:
            if not self._record_stack_total(seat, self.current_round, identifier, temp, added, total,
                                            (source, req_seq), update_live=owner is not None):
                continue
            bond = BOND_IDENTIFIER_TO_ID.get(identifier)
            if not info or not bond or not added:
                continue
            key = (info['trap_id' if equip else 'char_id'], info['name'], equip)
            counts = self.stack_generators.setdefault((seat, bond), {}).setdefault(key, [0, 0])
            counts[int(bool(temp))] += added
            self.bond_stacks_revision += 1

    def stack_snapshot(self):
        seats = {str(s): [] for s in range(1, 5)}
        max_round = max([self.current_round, *self.rounds, *(r for rounds in self.stack_peaks.values() for r in rounds)])
        for (seat, bond), peaks in sorted(self.stack_peaks.items()):
            base = previous = 0
            series = []
            for number in range(1, max_round + 1):
                observed, temp = peaks.get(number, (0, 0))
                base = max(base, observed)
                total = base + temp
                series.append(dict(round=number, base=base, temp=temp, total=total, delta=total - previous))
                previous = total
            peak = max(series, key=lambda row: row['delta'])
            generators = self.stack_generators.get((seat, bond), {})
            added = sum(sum(pair) for pair in generators.values())
            ranked = [dict(char_id=char, name=name, is_equip=equip, perm_added=p, temp_added=t,
                           total_added=p+t, share_pct=round((p+t)*100/added, 1))
                      for (char, name, equip), (p, t) in sorted(generators.items(), key=lambda item: -sum(item[1]))]
            seats[str(seat)].append(dict(bond_id=bond, name=BOND_ID_TO_NAME.get(bond, bond), seat=seat,
                                         current_base=base, current_temp=temp, current_total=total,
                                         peak_delta=peak['delta'], peak_delta_round=peak['round'], series=series, generators=ranked))
        for curves in seats.values():
            curves.sort(key=lambda c: -c['current_total'])
        return seats

    def expected_boss_rounds(self) -> tuple[int, ...]:
        mode_id = str(self.battle_config.get("mode_id") or "")
        base = tuple(resolve_mode_info(mode_id).get("boss_rounds") or BOSS_ROUNDS) if mode_id else BOSS_ROUNDS
        combined = sorted(set(base) | self.observed_boss_rounds)
        return tuple(combined)

    def is_boss_round(self, round_number: int) -> bool:
        if not 1 <= round_number <= 15:
            return False
        row = self.rounds.get(round_number)
        is_boss = round_number in self.expected_boss_rounds() or bool(
            row and (row.phase == "boss" or row.boss_ended or row.boss_plan or row.boss_spawns))
        if is_boss and row is not None and row.boss_plan is None:
            row.boss_plan = self.known_boss_plans.get(round_number == self.resolve_boss_record_round(True))
        return is_boss

    def resolve_boss_record_round(self, is_hidden: bool) -> int:
        mode_id = str(self.battle_config.get("mode_id") or "")
        base = tuple(resolve_mode_info(mode_id).get("boss_rounds") or BOSS_ROUNDS) if mode_id else BOSS_ROUNDS
        if not base:
            return 15 if is_hidden else 14
        if not is_hidden:
            return base[0]
        return base[1] if len(base) >= 2 else min(15, base[0] + 1)

    def _note_boss_progress(self, data: RoundStats) -> None:
        now = monotonic()
        if data.boss_started_at is None:
            data.boss_started_at = now
        data.boss_last_at = now
        total_official = sum(int(r.get("damage") or 0) for r in data.boss_official)
        total_uplink = sum(data.boss_uplink.values())
        total_runtime = sum(data.boss_totals.values())
        total_settle = sum(data.boss_settlement.values())
        dealt = data.boss_hp - data.boss_live_hp if data.boss_hp and data.boss_live_hp is not None else 0
        current_total = float(max(total_settle, total_runtime, total_official, total_uplink, dealt))
        if current_total <= 0:
            return
        if data.boss_combat_started_at is None:
            data.boss_combat_started_at = now
        wall_end = data.boss_combat_ended_at if data.boss_combat_ended_at is not None else now
        wall_elapsed = max(0.0, round(wall_end - data.boss_combat_started_at, 2))
        eff_step = data.boss_max_step_seq
        if data.boss_kill_seq is not None and data.boss_kill_seq > 0:
            eff_step = min(eff_step, data.boss_kill_seq) if eff_step > 0 else data.boss_kill_seq
        step_elapsed = round(eff_step * 0.1, 2) if eff_step > 0 else 0.0
        elapsed = step_elapsed if step_elapsed > 0 else wall_elapsed
        if not data.boss_timeline:
            data.boss_timeline.append((elapsed, current_total))
        elif int(elapsed * 10) > int(data.boss_timeline[-1][0] * 10):
            if len(data.boss_timeline) >= 900:
                # 压缩较早的点，后续 10Hz 更新仍保留完整时间顺序。
                data.boss_timeline[1:-1] = data.boss_timeline[2:-1:2]
            data.boss_timeline.append((elapsed, current_total))
        elif current_total > data.boss_timeline[-1][1]:
            data.boss_timeline[-1] = (data.boss_timeline[-1][0], current_total)

    def set_roster_squads(self, squads: Mapping | None, banned_units: Mapping | None = None) -> None:
        if squads:
            for seat, slots in squads.items():
                if seat in range(1, 5) and slots:
                    cleaned_slots = []
                    for slot in slots:
                        if not (slot.get("char_id") or slot.get("chess_id")):
                            continue
                        raw_skill = slot.get("skill_index")
                        skill_index = (
                            int(raw_skill)
                            if isinstance(raw_skill, int) and not isinstance(raw_skill, bool) and 0 <= raw_skill <= 3
                            else 0
                        )
                        raw_pot = slot.get("potential")
                        potential = (
                            int(raw_pot)
                            if isinstance(raw_pot, int) and not isinstance(raw_pot, bool) and 0 <= raw_pot <= 6
                            else 0
                        )
                        raw_stype = slot.get("slot_type")
                        slot_type = (
                            int(raw_stype)
                            if isinstance(raw_stype, int) and not isinstance(raw_stype, bool)
                            else 0
                        )
                        cleaned_slots.append({
                            "chess_id": str(slot.get("chess_id") or ""),
                            "char_id": str(slot.get("char_id") or ""),
                            "tmpl_id": str(slot.get("tmpl_id") or ""),
                            "cultivate_id": str(slot.get("cultivate_id") or ""),
                            "uniequip_id": str(slot.get("uniequip_id") or ""),
                            "slot_type": slot_type,
                            "potential": potential,
                            "skill_index": skill_index,
                            "bonds": tuple(slot.get("bonds") or ()),
                            "is_banned": bool(slot.get("is_banned")),
                        })
                    self.squads[seat] = cleaned_slots
        if banned_units:
            for seat, items in banned_units.items():
                if seat not in range(1, 5) or not isinstance(items, (list, tuple)):
                    continue
                self.ban_roster_seats.add(seat)
                if items:
                    self.banned_units[seat] = [dict(item) for item in items]

    def record_prep_trace(self, seat: int, timestamp: float | None = None, round_hint: int | None = None) -> bool:
        board = self.seat_loadouts.get(seat)
        if seat not in range(1, 5) or not board or self._prep_trace_seat not in (None, seat):
            return False
        if len(self.prep_trace) >= PREP_TRACE_MAX_FRAMES:
            self.prep_trace_truncated = True
            return False
        number = round_hint or board.get('round') or self.current_round
        if not 1 <= number <= 15 or board.get('round', number) > number:
            return False
        reminder = self.reminders.get(seat, {})
        equips, traps = board.get('equips', {}), board.get('traps', {})
        positions, meta = board.get('positions', {}), board.get('pos_meta', {})
        raw_bonds = []
        for item in board.get('raw_bonds', ()):
            try:
                raw = bytes.fromhex(item)
            except ValueError:
                continue
            if len(raw) == 7:
                raw_bonds.append(raw)
        frame = dict(r=number, lv=board.get('shop_level', 0), c=reminder.get('coin', -1),
                     fr=reminder.get('free_refresh_cnt', 0), rq=board.get('refresh_seq', 0),
                     gt=board.get('goods_type', 0), sr=board.get('special_refresh', 0))
        skill = reminder.get('skill_status')
        if skill:
            frame['sk'] = [int(bool(skill.get('is_active'))), *[skill.get(key, 0) for key in
                           ('cost', 'used_count', 'limited_count', 'available_round')]]
        frame['sh'] = sorted([g['slot'], g['price'], g['chess_id'], int(bool(g['frozen']))]
                             for g in board.get('shop', ()))
        frame['p'] = [[inst, ident, positions.get(inst, -1), *meta.get(inst, (0, 0)),
                       list(board.get('piece_equips', {}).get(inst, ()))]
                      for inst, ident in sorted(board.get('pieces', {}).items())]
        frame['eq'] = sorted([inst, ident] for items in (equips, traps) for inst, ident in items.items())
        bonds = sorted([raw[5], int.from_bytes(raw[1:3], 'big'), int.from_bytes(raw[3:5], 'big')]
                       for raw in raw_bonds if any(raw[:5]))
        if bonds:
            frame['bd'] = bonds
        signature = (frame, sorted(traps.items()), sorted(raw_bonds), sorted(positions.items()),
                     sorted(meta.items()), sorted((skill or {}).items()))
        if signature == self._prep_trace_last_sig:
            return False
        now = monotonic() if timestamp is None else timestamp
        if self._prep_trace_first_ts is None:
            self._prep_trace_first_ts = now
            self._prep_trace_seat = seat
            self._prep_trace_first_sig = signature
        self._prep_trace_last_t = max(self._prep_trace_last_t, round((now - self._prep_trace_first_ts) * 1000))
        self.prep_trace.append(dict(frame, s=len(self.prep_trace) + 1, t=self._prep_trace_last_t))
        self._prep_trace_last_sig = signature
        return True

    def merge_prep_trace(self, observed, max_round=15, self_seat=None):
        if (self_seat is not None and observed._prep_trace_seat != self_seat
                or self._prep_trace_seat not in (None, observed._prep_trace_seat)):
            return
        frames = [frame for frame in observed.prep_trace if frame['r'] <= max_round]
        if not frames:
            return
        if self._prep_trace_first_ts is None:
            self._prep_trace_first_ts = observed._prep_trace_first_ts + frames[0]['t'] / 1000
            self._prep_trace_seat = observed._prep_trace_seat
            self._prep_trace_first_sig = observed._prep_trace_first_sig
        offset = round((observed._prep_trace_first_ts - self._prep_trace_first_ts) * 1000)
        for frame in frames:
            if frame is observed.prep_trace[0] and observed._prep_trace_first_sig == self._prep_trace_last_sig:
                continue
            if len(self.prep_trace) >= PREP_TRACE_MAX_FRAMES:
                self.prep_trace_truncated = True
                break
            self._prep_trace_last_t = max(self._prep_trace_last_t, offset + frame['t'])
            self.prep_trace.append(dict(frame, s=len(self.prep_trace) + 1, t=self._prep_trace_last_t))
        self.prep_trace_truncated |= observed.prep_trace_truncated
        if frames[-1] is observed.prep_trace[-1]:
            self._prep_trace_last_sig = observed._prep_trace_last_sig

    def set_shops(self, shops: Iterable[Mapping], *, late_preparation=False) -> None:
        for shop in shops or ():
            seat = shop.get("seat")
            round_no = shop.get("round")
            if seat not in range(1, 5):
                continue
            pieces = dict(shop.get("pieces") or {})
            raw_piece_equips = shop.get("piece_equips") or {}
            piece_equips: dict[int, list[int]] = {}
            for raw_inst, raw_eq_ids in raw_piece_equips.items():
                if isinstance(raw_inst, int) and not isinstance(raw_inst, bool) and raw_eq_ids:
                    cleaned = [int(x) for x in raw_eq_ids if isinstance(x, int) and not isinstance(x, bool)]
                    if cleaned:
                        piece_equips[int(raw_inst)] = cleaned
            raw_bonds = [str(b) for b in (shop.get("raw_bonds") or ()) if isinstance(b, str) and b]
            positions = dict(shop.get("positions") or {})
            raw_pos_meta = shop.get("pos_meta") or {}
            pos_meta: dict[int, tuple[int, int]] = {}
            for raw_inst, raw_pair in raw_pos_meta.items():
                if (
                    isinstance(raw_inst, int)
                    and not isinstance(raw_inst, bool)
                    and isinstance(raw_pair, (tuple, list))
                    and len(raw_pair) == 2
                ):
                    b0, b1 = raw_pair
                    if (
                        isinstance(b0, (int, float))
                        and not isinstance(b0, bool)
                        and isinstance(b1, (int, float))
                        and not isinstance(b1, bool)
                    ):
                        pos_meta[int(raw_inst)] = (int(b0), int(b1))
            equips = dict(shop.get("equips") or {})
            traps = dict(shop.get("traps") or {})
            goods = list(shop.get("shop") or ())
            skill_id = str(shop.get("skill_id") or "")
            has_packed = _has_packed_board_positions(positions)
            deployed_piece_count = sum(
                1
                for inst_id in pieces
                if _is_deployed_position(positions.get(inst_id), has_packed)
            )
            if pieces:
                hist = self.seat_piece_history.setdefault(seat, {})
                for p_inst, p_ident in pieces.items():
                    if isinstance(p_inst, int) and not isinstance(p_inst, bool) and isinstance(p_ident, int) and not isinstance(p_ident, bool):
                        hist[p_inst] = p_ident
            summary = {
                "round": int(round_no) if isinstance(round_no, int) and 1 <= round_no <= 15 else self.current_round,
                "shop_level": int(shop.get("shop_level") or 0),
                "refresh_seq": int(shop.get("refresh_seq") or 0),
                "goods_type": int(shop.get("goods_type") or 0),
                "special_refresh": int(shop.get("special_refresh") or 0),
                "skill_id": skill_id,
                "strategist": resolve_strategist_name(skill_id),
                "piece_count": len(pieces),
                "deployed_count": deployed_piece_count,
                "pieces": pieces,
                "piece_equips": piece_equips,
                "positions": positions,
                "pos_meta": pos_meta,
                "equips": equips,
                "traps": traps,
                "shop": goods,
                "raw_bonds": raw_bonds,
                "chess_ids": sorted({int(cid) for cid in pieces.values() if isinstance(cid, int) and cid > 0}),
            }
            for entries, equip in ((pieces, False), (equips, True), (traps, True)):
                for inst, ident in entries.items():
                    self.instance_owners[inst] = (seat, ident, equip)
            self.raw_stack_peaks(seat, round_no, raw_bonds)
            prev = self.seat_loadouts.get(seat)
            if 'skill_status' in shop and (prev is None or summary['round'] >= prev.get('round', 0)):
                self.reminders[seat] = {key: shop[key] for key in ('seat', 'round', 'coin', 'free_refresh_cnt', 'skill_id', 'skill_status')}
            # A delayed 306 must not rewind the combat observation. Keep the
            # same-round board (including an explicit clear) on shop-only refreshes too.
            if (prev and summary["round"] == prev.get("round") and (not raw_bonds or late_preparation)
                    and (prev.get("raw_bonds") or prev.get("board_bonds_received"))):
                for key in ("raw_bonds", "live_bonds", "board_bonds_received"):
                    if key in prev:
                        summary[key] = prev[key]
            if prev is None or summary["round"] >= prev.get("round", 0):
                self.seat_loadouts[seat] = summary
                self.loadout_revision += 1
            if isinstance(round_no, int) and 1 <= round_no <= 15:
                self.rounds.setdefault(round_no, RoundStats()).seat_loadouts[seat] = dict(summary)

    def update_board_status(self, round_no, seat, positions, pos_meta, raw_bonds) -> None:
        if seat not in range(1, 5):
            return
        prev = self.seat_loadouts.get(seat, {})
        eff_round = round_no if isinstance(round_no, int) and 1 <= round_no <= 15 else int(prev.get('round') or 0)
        if eff_round < prev.get('round', 0):
            return
        self.raw_stack_peaks(seat, eff_round, raw_bonds)
        has_packed = _has_packed_board_positions(positions)
        prev_pieces = prev.get('pieces') or {}
        if prev_pieces:
            deployed_count = sum(
                1 for inst in prev_pieces if _is_deployed_position(positions.get(inst), has_packed)
            )
        else:
            deployed_count = sum(
                1 for pos in positions.values() if _is_deployed_position(pos, has_packed)
            )
        loadout = {
            **prev,
            'round': eff_round,
            'positions': dict(positions),
            'pos_meta': dict(pos_meta),
            'deployed_count': deployed_count,
            'shop_level': prev.get('shop_level') or self.shop_levels.get(seat, 0),
        }
        # 328 操作帧可能只带位置；新实例也可能先于商店棋子表到达。
        occupied = deployed_count or any(_is_deployed_position(p, has_packed) for p in positions.values())
        same_board = occupied and eff_round > 0 and eff_round == prev.get('round')
        if raw_bonds or not same_board:
            loadout['raw_bonds'] = list(raw_bonds)
            loadout['board_bonds_received'] = bool(raw_bonds) or not occupied
            if same_board:
                loadout['live_bonds'] = decode_raw_bonds(raw_bonds, detailed=True, previous=_loadout_bonds(prev))
            else:
                loadout.pop('live_bonds', None)
        self.seat_loadouts[seat] = loadout
        if 1 <= eff_round <= 15:
            self.rounds.setdefault(eff_round, RoundStats()).seat_loadouts[seat] = dict(loadout)
        self.loadout_revision += 1

    def record_self_battle_info(self, round_number: int, char_info: Iterable[tuple[int, int, int]]) -> None:
        """Persist intra-round and cross-round peak ATK/ASPD samples for local player's units."""
        if not 1 <= round_number <= 15:
            return
        bucket = self.self_battle_peaks.setdefault(round_number, {})
        for inst_id, final_atk, final_atk_speed in char_info or ():
            if (
                not isinstance(inst_id, int) or isinstance(inst_id, bool)
                or not isinstance(final_atk, int) or isinstance(final_atk, bool)
                or not isinstance(final_atk_speed, int) or isinstance(final_atk_speed, bool)
            ):
                continue
            if final_atk <= 0:
                continue
            prev = bucket.get(inst_id)
            if prev is None or final_atk > prev[0] or (final_atk == prev[0] and final_atk_speed > prev[1]):
                bucket[inst_id] = (final_atk, final_atk_speed)

    def set_scene_bonds(self, round_no: int, scene_bonds: Mapping[int, Iterable[str]] | None) -> None:
        """从 302 协防/Boss 部署帧补齐并更新各席 7 字节盟约快照（含 b3..b4 临时层数探针）。"""
        for seat, raw_list in (scene_bonds or {}).items():
            if seat not in range(1, 5):
                continue
            cleaned = [str(b).lower() for b in raw_list if isinstance(b, str) and len(b) == 14]
            if not cleaned:
                continue
            eff_round = round_no if isinstance(round_no, int) and 1 <= round_no <= 15 else self.current_round
            self.raw_stack_peaks(seat, eff_round, cleaned)
            prev = self.seat_loadouts.get(seat)
            if prev is None:
                self.seat_loadouts[seat] = {
                    "round": eff_round,
                    "shop_level": 0,
                    "refresh_seq": 0,
                    "goods_type": 0,
                    "special_refresh": 0,
                    "skill_id": "",
                    "strategist": "",
                    "piece_count": 0,
                    "deployed_count": 0,
                    "pieces": {},
                    "piece_equips": {},
                    "positions": {},
                    "pos_meta": {},
                    "equips": {},
                    "traps": {},
                    "shop": [],
                    "raw_bonds": cleaned,
                    "chess_ids": [],
                }
                self.loadout_revision += 1
            elif eff_round >= prev.get("round", 0):
                prev.pop('live_bonds', None)
                prev["raw_bonds"] = cleaned
                if eff_round > prev.get("round", 0):
                    prev["round"] = eff_round
                self.loadout_revision += 1
            if 1 <= eff_round <= 15 and self.seat_loadouts[seat]['round'] == eff_round:
                self.rounds.setdefault(eff_round, RoundStats()).seat_loadouts[seat] = dict(self.seat_loadouts[seat])

    def _fallback_squad_slots(self, exclude_seat: int | None = None) -> list[dict]:
        merged: list[dict] = []
        for s in sorted(self.squads):
            if s == exclude_seat:
                continue
            merged.extend(self.squads.get(s) or ())
        return merged

    def resolve_boss_attacker(
        self,
        player: int,
        attacker: int,
        source: int | None = None,
        *,
        official: bool = False,
        round_number: int | None = None,
    ) -> tuple[str, str]:
        if player not in range(1, 5) or (source is not None and source not in (0, 1, 2, 3)):
            return ("", "")
        if attacker < 0:
            return ("__env__", "非单卡/同步伤害")
        slots = self.squads.get(player) or ()
        fallback_slots = self._fallback_squad_slots(player)
        squad_chars = tuple(s["char_id"] for s in slots if s.get("char_id"))
        mapped_ident = None
        if not official:
            loadout_chain: list[dict] = []
            if round_number is not None:
                for rno in sorted((r for r in self.rounds if r <= round_number), reverse=True):
                    r_loadout = self.rounds[rno].seat_loadouts.get(player)
                    if r_loadout:
                        loadout_chain.append(r_loadout)
            cur_loadout = self.seat_loadouts.get(player)
            if cur_loadout:
                loadout_chain.append(cur_loadout)
            for rno in sorted(self.rounds, reverse=True):
                if round_number is not None and rno <= round_number:
                    continue
                r_loadout = self.rounds[rno].seat_loadouts.get(player)
                if r_loadout:
                    loadout_chain.append(r_loadout)
            lookup_keys = ("traps", "equips", "pieces") if source == 2 else ("pieces", "traps", "equips")
            for loadout in loadout_chain:
                for map_key in lookup_keys:
                    mapping = loadout.get(map_key) or {}
                    if attacker in mapping:
                        mapped_ident = mapping[attacker]
                        break
                if mapped_ident is not None:
                    break
        # 1. Exact chess/trap identifier lookup:
        #    - For official rank rows (op=20), `attacker` IS the chess identifier (0..311) or trap/equip (312..427).
        #    - For uplink hit rows (341 op=3), `attacker` is a board instance ID that maps via `pieces`/`traps`/`equips`
        #      (or, for `source == 2`, may directly be a trap identifier in TRAP_BY_IDENTIFIER).
        if official:
            info = resolve_chess_identifier(attacker, slots, fallback_slots)
            if info is not None:
                if info.get("char_id"):
                    return (info["char_id"], info["name"])
                # Known DIY slot without squad mapping must NOT fall through to char_NNN matching (e.g. 301 -> 刻刀)
                return ("", "")
            tinfo = resolve_trap_identifier(attacker)
            if tinfo is not None:
                return (tinfo["trap_id"] or tinfo["chess_id"], tinfo["name"])
        elif mapped_ident is not None:
            info = resolve_chess_identifier(mapped_ident, slots, fallback_slots)
            if info is not None:
                if info.get("char_id"):
                    return (info["char_id"], info["name"])
                return ("", "")
            tinfo = resolve_trap_identifier(mapped_ident)
            if tinfo is not None:
                return (tinfo["trap_id"] or tinfo["chess_id"], tinfo["name"])
        elif source == 2:
            tinfo = resolve_trap_identifier(attacker)
            if tinfo is not None:
                return (tinfo["trap_id"] or tinfo["chess_id"], tinfo["name"])
        # 2. Numeric char_id fallback (only when identifier is NOT a known chess/trap slot)
        candidate_num = mapped_ident if mapped_ident is not None else attacker
        if candidate_num in CHESS_BY_IDENTIFIER or candidate_num in TRAP_BY_IDENTIFIER:
            return ("", "")
        if candidate_num > 0 and (mapped_ident is not None or squad_chars):
            char_id, name = resolve_char_by_numeric_id(candidate_num, squad_chars)
            if char_id:
                return (char_id, name)
        return ("", "")
    def add_spawn_plan(self, previews: Iterable[SpawnPreview], source: str, seen_round: int=0) -> None:
        """Keep every previewed batch under its own round, with the earliest round it was seen in.\n\n        seen_round 0 means loading, before the first round.\n        """
        for preview in previews:
            if not 1 <= preview.round_number <= 15:
                continue
            else:
                key = (preview.round_number, preview.action_index, preview.enemy_id)
                entry = self.spawn_plan.setdefault(key, {'sources': [], 'seen_round': seen_round})
                entry.update(count=preview.count, enemy_type=preview.enemy_type, seen_round=min(entry['seen_round'], seen_round))
                if source not in entry['sources']:
                    entry['sources'].append(source)
    def set_players(self, players: Mapping[int, str]) -> None:
        for player, name in players.items():
            if 1 <= player <= 4 and (name or player not in self.players):
                        self.players[player] = name
    def set_phase(self, round_number: int, phase: str) -> None:
        if round_number > 0:
            self.current_round = round_number
            data = self.rounds.setdefault(round_number, RoundStats())
            data.phase = phase
            if phase == 'boss':
                self.observed_boss_rounds.add(round_number)
                data.boss_round_basis = 'confirmed'
                if data.boss_started_at is None:
                    data.boss_started_at = monotonic()

    def observe_round(self, round_number: int) -> None:
        """Record an observed round even if its sender's seat is still unknown."""
        self.rounds.setdefault(round_number, RoundStats())

    def merge_reconnect(self, observed: 'MatchStats', self_seat=None) -> None:
        """同一局的新连接可能先收到结算，随后才收到能确认对局身份的场景。"""
        for row in observed.broadcast_milestones:
            self.record_broadcast_milestone(row['seat'], row['code'], row['round'], tuple(row['args']))
        self.set_players(observed.players)
        self.streaks.update(observed.streaks)
        self.shop_levels.update(observed.shop_levels)
        self.known_boss_plans.update(observed.known_boss_plans)
        if observed.stage_id and not self.stage_id:
            self.stage_id = observed.stage_id
        if observed.banned_bonds and not self.banned_bonds:
            self.banned_bonds = observed.banned_bonds
        self.ban_roster_seats.update(observed.ban_roster_seats)
        self.defeated_boss_rounds.update(observed.defeated_boss_rounds)
        self.observed_boss_rounds.update(observed.observed_boss_rounds)
        for p, v in observed.hp.items():
            self.hp.setdefault(p, v)
        for p, r in observed.eliminated.items():
            if p not in self.eliminated or r < self.eliminated[p]:
                self.eliminated[p] = r
        for seat, slots in observed.squads.items():
            self.squads.setdefault(seat, slots)
        for seat, items in observed.banned_units.items():
            self.banned_units.setdefault(seat, items)
        for seat, hist in observed.seat_piece_history.items():
            target_hist = self.seat_piece_history.setdefault(seat, {})
            for inst_id, cid in hist.items():
                target_hist.setdefault(inst_id, cid)
        for rno, peaks in observed.self_battle_peaks.items():
            target_peaks = self.self_battle_peaks.setdefault(rno, {})
            for inst_id, (atk, spd) in peaks.items():
                cur = target_peaks.get(inst_id)
                if cur is None or atk > cur[0] or (atk == cur[0] and spd > cur[1]):
                    target_peaks[inst_id] = (atk, spd)
        self.merge_prep_trace(observed, self_seat=self_seat)
        for seat, loadout in observed.seat_loadouts.items():
            current = self.seat_loadouts.get(seat)
            if current is None or loadout.get("round", 0) >= current.get("round", 0):
                self.seat_loadouts[seat] = loadout
                self.loadout_revision += 1
        for number, incoming in observed.rounds.items():
            row = self.rounds.setdefault(number, incoming)
            if row is incoming:
                if number in self.defeated_boss_rounds:
                    row.boss_live_hp = 0
                continue
            if row.leaks is None and incoming.leaks is not None:
                row.leaks, row.escaped_details = incoming.leaks, incoming.escaped_details
            row.spawn_instances.update(incoming.spawn_instances)
            row.realtime_self_escapes.update(incoming.realtime_self_escapes)
            row.realtime_help_escapes.update(incoming.realtime_help_escapes)
            if incoming.self_finish_seen:
                row.local_leaks.update(incoming.local_leaks)
                row.local_escaped.update(incoming.local_escaped)
                row.self_finish_seen = True
            if not row.self_finish_seen and row.realtime_self_escapes:
                for seat in row.local_leaks.keys() | incoming.local_leaks.keys():
                    row.local_leaks[seat] = len(row.realtime_self_escapes)
            row.self_kills.update(incoming.self_kills)
            row.char_status.update(incoming.char_status)
            row.char_info.update(incoming.char_info)
            row.boss_uplink_seqs.update(incoming.boss_uplink_seqs)
            for group, acks in incoming.boss_acked_seqs_by_group.items():
                row.boss_acked_seqs_by_group.setdefault(group, set()).update(acks)
            row.boss_max_step_seq = max(row.boss_max_step_seq, incoming.boss_max_step_seq)
            row.boss_observed_step_seqs |= incoming.boss_observed_step_seqs
            if incoming.boss_zero_damage_seq is not None:
                if row.boss_zero_damage_seq is None or incoming.boss_zero_damage_seq < row.boss_zero_damage_seq:
                    row.boss_zero_damage_seq = incoming.boss_zero_damage_seq
            if incoming.boss_combat_start_seq is not None:
                row.note_boss_combat_damage_seq(incoming.boss_combat_start_seq)
            if incoming.boss_pre_combat_max_seq > 0:
                if row.boss_combat_start_seq is None or incoming.boss_pre_combat_max_seq < row.boss_combat_start_seq:
                    row.boss_pre_combat_max_seq = max(row.boss_pre_combat_max_seq, incoming.boss_pre_combat_max_seq)
            if incoming.boss_kill_seq is not None:
                row.note_boss_kill_seq(incoming.boss_kill_seq)
            if number in self.defeated_boss_rounds or 0 in (row.boss_live_hp, incoming.boss_live_hp):
                row.boss_live_hp = 0
            elif incoming.boss_live_hp is not None and incoming.boss_live_hp_sequence >= row.boss_live_hp_sequence:
                row.boss_live_hp = incoming.boss_live_hp
            row.boss_live_hp_sequence = max(row.boss_live_hp_sequence, incoming.boss_live_hp_sequence)
            if incoming.boss_plan is not None:
                row.boss_plan = incoming.boss_plan
            if incoming.boss_countdown_sequence > row.boss_countdown_sequence:
                row.boss_countdown_sequence = incoming.boss_countdown_sequence
                row.boss_countdown_sec = incoming.boss_countdown_sec
                row.boss_cleared_enemies = incoming.boss_cleared_enemies
            for key, ids in incoming.enemy_ids.items():
                row.enemy_ids.setdefault(key, set()).update(ids)
            if incoming.help_finish is not None:
                row.merge_help_finish(incoming.help_finish, incoming.help_escaped, partial=incoming.help_finish_partial)
            if incoming.skipped_hp_costs is not None:
                if row.skipped_hp_costs is None:
                    row.skipped_hp_costs = {}
                for player, cost in incoming.skipped_hp_costs.items():
                    row.skipped_hp_costs[player] = max(row.skipped_hp_costs.get(player, 0), cost)
            for stored, extra in ((row.local_leaks, incoming.local_leaks), (row.local_escaped, incoming.local_escaped),
                                  (row.owners, incoming.owners), (row.help_kills, incoming.help_kills),
                                  (row.prep_extras, incoming.prep_extras), (row.player_effects, incoming.player_effects),
                                  (row.seat_loadouts, incoming.seat_loadouts)):
                for key, value in extra.items():
                    stored.setdefault(key, value)
            for key, is_sp in incoming.escaped_special.items():
                if is_sp:
                    row.escaped_special[key] = True
            for key, rec in incoming.help_kill_records.items():
                self._merge_help_kill_record(row, key, rec)
            for uid, ratio in incoming.boss_ratios.items():
                row.boss_ratios[uid] = max(row.boss_ratios.get(uid, 0.0), ratio)
            for player, cost in incoming.hp_costs.items():
                row.hp_costs[player] = max(row.hp_costs.get(player, 0), cost)
            for stored, extra in ((row.boss_totals, incoming.boss_totals), (row.boss_settlement, incoming.boss_settlement)):
                for uid, damage in extra.items():
                    if uid not in stored or damage > stored[uid]:
                        stored[uid] = damage
            row.boss_ended = row.boss_ended or incoming.boss_ended
            if incoming.boss_round_basis == "confirmed" or not row.boss_round_basis:
                row.boss_round_basis = incoming.boss_round_basis
            if row.boss_hp is None:
                row.boss_hp = incoming.boss_hp
            if incoming.boss_official:
                incoming_official_sum = sum(int(r.get("damage") or 0) for r in incoming.boss_official)
                row_official_sum = sum(int(r.get("damage") or 0) for r in row.boss_official)
                if (
                    not row.boss_official
                    or incoming.boss_rank_sequence > row.boss_rank_sequence
                    or incoming_official_sum > row_official_sum
                ):
                    row.boss_official = [dict(r) for r in incoming.boss_official]
                    row.boss_rank_sequence = incoming.boss_rank_sequence
            if incoming.boss_uplink or incoming.boss_uplink_seen:
                if not row.boss_uplink and not row.boss_uplink_seen:
                    row.boss_uplink = Counter(incoming.boss_uplink)
                    row.boss_uplink_seen = set(incoming.boss_uplink_seen)
                elif incoming.boss_uplink_seen:
                    for seen_key in incoming.boss_uplink_seen - row.boss_uplink_seen:
                        row.boss_uplink_seen.add(seen_key)
                        _seq, _uid, hits = seen_key
                        for _, (damage, attacker, source, player) in hits:
                            if 0 < damage < MAX_UPLINK_HIT_DAMAGE and 1 <= player <= 4:
                                row.boss_uplink[player, attacker, source] += damage
                                self.set_players({player: ''})
                elif incoming.boss_uplink:
                    for ukey, dmg in incoming.boss_uplink.items():
                        row.boss_uplink[ukey] = max(row.boss_uplink.get(ukey, 0), dmg)
            if row.boss_started_at is None and incoming.boss_started_at is not None:
                row.boss_started_at = incoming.boss_started_at
            if incoming.boss_last_at is not None and (row.boss_last_at is None or incoming.boss_last_at > row.boss_last_at):
                row.boss_last_at = incoming.boss_last_at
            if incoming.boss_combat_started_at is not None and (
                row.boss_combat_started_at is None or incoming.boss_combat_started_at < row.boss_combat_started_at
            ):
                row.boss_combat_started_at = incoming.boss_combat_started_at
            if incoming.boss_combat_ended_at is not None and (
                row.boss_combat_ended_at is None or incoming.boss_combat_ended_at < row.boss_combat_ended_at
            ):
                row.boss_combat_ended_at = incoming.boss_combat_ended_at
            if len(incoming.boss_timeline) > len(row.boss_timeline):
                row.boss_timeline = list(incoming.boss_timeline)
            if row.phase == 'other' or (row.phase in ('prep', 'special_prep')
                                        and incoming.phase in ('self', 'assist', 'boss', 'settle', 'end')) or (
                    row.phase == 'boss' and incoming.boss_ended and incoming.phase in ('settle', 'end')):
                row.phase = incoming.phase
        for key, preview in observed.spawn_plan.items():
            stored = self.spawn_plan.setdefault(key, preview)
            if stored is not preview:
                stored['seen_round'] = min(stored['seen_round'], preview['seen_round'])
                stored['sources'].extend(source for source in preview['sources'] if source not in stored['sources'])

    def set_spawns(self, round_number: int, previews: tuple[SpawnPreview, ...], groups: tuple[SpawnGroup, ...], boss_spawns: tuple[SpawnGroup, ...]) -> None:
        data = self.rounds[round_number]
        if previews:
            data.spawn_preview = previews
        if groups:
            players = {group.player for group in groups}
            data.spawn_groups = tuple((group for group in data.spawn_groups if group.player not in players)) + groups
            for group in groups:
                if group.player in range(1, 5):
                    for instance in group.instances:
                        data.spawn_instances.add((group.player, instance))
                        data.observe_enemy_id(group.player, instance, False, group.enemy_id)
        if boss_spawns:
            data.boss_spawns = boss_spawns

    def set_prep_extras(self, round_number: int, preparation: tuple, player_status: Mapping | None=None) -> None:
        player, hp, number, enemies, effects = preparation
        data = self.rounds.get(round_number)
        if data is None or number != round_number or player not in range(1, 5):
            return None
        else:
            status = (player_status or {}).get(player, {})
            if status.get('hp', hp) <= 0 or status.get('finished'):
                data.prep_extras.pop(player, None)
                data.player_effects.pop(player, None)
            else:
                data.prep_extras[player] = enemies
                data.player_effects[player] = effects
    def set_global_effects(self, round_number: int, effects: tuple[tuple[str, int], ...]) -> None:
        self.rounds[round_number].global_effects = effects
    def set_boss_plan(self, round_number: int, plan: dict) -> None:
        self.rounds[round_number].boss_plan = plan
    def identify_own_player(self, round_number: int, instances: tuple[int, ...]) -> int | None:
        data = self.rounds.get(round_number)
        return player_for_escapes(data.spawn_instances, instances) if data else None
    def identify_player_from_help(self, round_number: int, escaped_ids: tuple[int, ...],
                                  token_ids: tuple[int, ...]) -> int | None:
        """Use a complete, unambiguous same-round join, never just the number of leaks."""
        data = self.rounds.get(round_number)
        local = {(instance, token) for ids, token in ((escaped_ids, False), (token_ids, True))
                 for instance in ids}
        if not data or data.help_finish is None or not local:
            return None
        by_owner: dict[int, set[tuple[int, bool]]] = {}
        evidence = [(enemy.instance, enemy.is_token, enemy.owner) for enemy in data.help_escaped]
        evidence += [(row[0], row[1], row[3] if len(row) >= 4 else None) for row in data.help_finish]
        for instance, token, owner in evidence:
            key = (instance, token)
            if owner in range(1, 5):
                by_owner.setdefault(owner, set()).add(key)
            elif key in local:
                return None
        matches = [(owner, instances) for owner, instances in by_owner.items() if local & instances]
        if len(matches) == 1:
            owner, instances = matches[0]
            if instances == local and all(data.owners.get(key, owner) == owner for key in local):
                return owner
        return None

    def own_leak_enemies(self, round_number: int, player: int | None, local) -> list[dict]:
        """Name local escape instances. Token types do not require a known seat."""
        data = self.rounds[round_number]
        if local is None:
            wanted = {(enemy.instance, enemy.is_token) for enemy in data.local_escaped.get(player, ())}
        else:
            wanted = {(instance, token) for field, token in (('escaped_ids', False), ('escaped_token_ids', True))
                      for instance in local[field]}
        counts = Counter()
        for instance, is_token in wanted:
            enemy_id = data.enemy_id(player, instance, is_token)
            if enemy_id:
                counts[enemy_id] += 1
        return [_enemy_outcome(enemy_id, count) for enemy_id, count in sorted(counts.items())]

    def set_leaks(self, round_number: int, escaped_players: Iterable[int] | Mapping[int, int], *, escaped_enemies: Iterable[tuple[int, int, bool]]=(), escaped_details: tuple[EscapedEnemy, ...] | None=None) -> None:
        """Record the server's list of monsters entering the cooperative stage."""
        data = self.rounds.setdefault(round_number, RoundStats())
        for enemy in escaped_details or ():
            data.observe_enemy_id(enemy.owner, enemy.instance, enemy.is_token, enemy.enemy_id)
            if enemy.is_special:
                data.escaped_special[(enemy.instance, bool(enemy.is_token))] = True
        if data.leaks is None:
            data.leaks = Counter(escaped_players)
            data.escaped_details = escaped_details
            self.set_players(dict.fromkeys(data.leaks, ''))
            for owner, instance, is_token in escaped_enemies:
                key = (instance, is_token)
                if data.owners.setdefault(key, owner) != owner:
                    data.owners[key] = None
    def set_self_leaks(self, round_number: int, player: int, count: int, *, from_rejoin: bool=False, escaped_ids: tuple[int, ...] | None=None, token_ids: tuple[int, ...]=()) -> None:
        if not from_rejoin:
            if 1 <= player <= 4:
                data = self.rounds.setdefault(round_number, RoundStats())
                data.local_leaks[player] = count
                if escaped_ids is not None:
                    data.local_escaped[player] = tuple((EscapedEnemy(player, instance, is_token, '', False) for ids, is_token in ((escaped_ids, False), (token_ids, True)) for instance in ids))
                self.set_players({player: ''})
    @staticmethod
    def _merge_help_kill_record(data: RoundStats, key: tuple[int, bool], incoming: Mapping) -> None:
        existing = data.help_kill_records.get(key)
        if existing is None:
            data.help_kill_records[key] = {
                "credited_uid": incoming.get("credited_uid") if incoming.get("credited_uid") in range(1, 5) else 0,
                "attacker_inst_id": int(incoming.get("attacker_inst_id") or 0),
                "damage_src": int(incoming.get("damage_src") or 0),
                "owner": incoming.get("owner") if incoming.get("owner") in range(1, 5) else None,
                "enemy_id": str(incoming.get("enemy_id") or ""),
                "is_special": bool(incoming.get("is_special")),
            }
            return
        if incoming.get("credited_uid") in range(1, 5):
            existing["credited_uid"] = int(incoming["credited_uid"])
        inc_attacker = int(incoming.get("attacker_inst_id") or 0)
        if inc_attacker > 0:
            existing["attacker_inst_id"] = inc_attacker
            existing["damage_src"] = int(incoming.get("damage_src") or existing.get("damage_src") or 0)
        if incoming.get("owner") in range(1, 5):
            existing["owner"] = int(incoming["owner"])
        if incoming.get("enemy_id"):
            existing["enemy_id"] = str(incoming["enemy_id"])
        if incoming.get("is_special"):
            existing["is_special"] = True

    def add_help_kill(
        self,
        enemy_inst_id: int,
        is_token: bool,
        credited_uid: int,
        *,
        round_number: int | None=None,
        attacker_inst_id: int = 0,
        damage_src: int = 0,
    ) -> None:
        data = self.rounds.get(self.current_round if round_number is None else round_number)
        if data is not None and (round_number is not None or data.phase == 'assist'):
                key = (enemy_inst_id, is_token, credited_uid)
                data.help_kills.setdefault(key, key)
                dedup_key = (enemy_inst_id, bool(is_token))
                owner = data.owners.get(dedup_key)
                enemy_id = data.enemy_id(owner, enemy_inst_id, bool(is_token)) if owner in range(1, 5) else ""
                self._merge_help_kill_record(data, dedup_key, {
                    "credited_uid": credited_uid,
                    "attacker_inst_id": attacker_inst_id,
                    "damage_src": damage_src,
                    "owner": owner,
                    "enemy_id": enemy_id,
                    "is_special": bool(data.escaped_special.get(dedup_key)),
                })
                self.set_players({credited_uid: ''})
    def set_help_finish(self, round_number: int, kills: Iterable[HelpKill], *, from_rejoin: bool=False,
                        escaped_enemies: tuple[EscapedEnemy, ...]=(),
                        kill_attackers: Iterable[tuple]=(),
                        kill_details: Iterable[tuple]=()) -> None:
        current = self.rounds.get(round_number)
        previous = self.rounds.get(round_number - 1)
        if current and current.phase in ('prep', 'special_prep'):
                if previous and previous.phase == 'assist':
                        round_number -= 1
        data = self.rounds.setdefault(round_number, RoundStats())
        rows = tuple(kills)
        for enemy in escaped_enemies:
            data.observe_enemy_id(enemy.owner, enemy.instance, enemy.is_token, enemy.enemy_id)
            if enemy.is_special:
                data.escaped_special[(enemy.instance, bool(enemy.is_token))] = True
        for instance, is_token, _killer, *detail in rows:
            if len(detail) == 2:
                owner, enemy_id = detail
                data.observe_enemy_id(owner, instance, is_token, enemy_id)
        if kill_details:
            for inst_id, is_token, player, owner, enemy_id, is_special, attacker, source in kill_details:
                dedup_key = (inst_id, bool(is_token))
                if is_special:
                    data.escaped_special[dedup_key] = True
                self._merge_help_kill_record(data, dedup_key, {
                    "credited_uid": player,
                    "attacker_inst_id": attacker,
                    "damage_src": source,
                    "owner": owner if owner in range(1, 5) else data.owners.get(dedup_key),
                    "enemy_id": enemy_id or "",
                    "is_special": bool(is_special) or bool(data.escaped_special.get(dedup_key)),
                })
        elif kill_attackers:
            row_by_key = {(r[0], bool(r[1])): r for r in rows}
            for inst_id, is_token, player, attacker, source in kill_attackers:
                dedup_key = (inst_id, bool(is_token))
                matched_row = row_by_key.get(dedup_key)
                owner = matched_row[3] if matched_row and len(matched_row) >= 4 else data.owners.get(dedup_key)
                enemy_id = matched_row[4] if matched_row and len(matched_row) >= 5 else ""
                self._merge_help_kill_record(data, dedup_key, {
                    "credited_uid": player,
                    "attacker_inst_id": attacker,
                    "damage_src": source,
                    "owner": owner,
                    "enemy_id": enemy_id or "",
                    "is_special": bool(data.escaped_special.get(dedup_key)),
                })
        if from_rejoin:
            for row in rows:
                key = (row[0], row[1], row[2])
                if len(row) >= 4 or key not in data.help_kills:
                    data.help_kills[key] = row
        else:
            data.merge_help_finish(rows, escaped_enemies)
        # The settlement can identify both sides even when the player roster was missed.
        self.set_players(dict.fromkeys((seat for row in rows for seat in row[2:4]), ''))
        self.set_players(dict.fromkeys((enemy.owner for enemy in escaped_enemies), ''))
    def set_hp_costs(self, round_number: int, hp_costs: Mapping[int, int]) -> None:
        """HP each player lost in a round, from the server's last-battle results."""
        if not 1 <= round_number <= 15:
            return None
        costs = {player: cost for player, cost in hp_costs.items() if 1 <= player <= 4 and cost >= 0}
        data = self.rounds.setdefault(round_number, RoundStats())
        for player, cost in costs.items():
            data.hp_costs[player] = max(data.hp_costs.get(player, 0), cost)
            if data.skipped_hp_costs is not None:
                data.skipped_hp_costs[player] = max(data.skipped_hp_costs.get(player, 0), cost)

    def set_player_status(self, round_number: int, status: Mapping[int, Mapping], *, phase: str = "", timestamp=None) -> None:
        """未结算的零血不覆盖观测值；后续正血量撤销淘汰标记。"""
        for player, entry in status.items():
            if not 1 <= player <= 4:
                continue
            hp = entry['hp']
            if 'state' in entry:
                self.player_game_states[player] = int(entry['state'])
            if 'connection' in entry:
                self.player_conn_states[player] = int(entry['connection'])
            if 'finished' in entry:
                self.runtime_alive[player] = not (hp <= 0 and entry['finished'])
            if 'shop_lv' in entry:
                level = self.shop_levels[player] = entry['shop_lv']
                loadout = self.seat_loadouts.get(player)
                if level > 0 and loadout is not None and loadout.get('shop_level') != level:
                    loadout['shop_level'] = level
                    self.loadout_revision += 1
                if level > 0 and round_number in self.rounds and player in self.rounds[round_number].seat_loadouts:
                    self.rounds[round_number].seat_loadouts[player]['shop_level'] = level
            if 'streak' in entry:
                self.streaks[player] = 0 if hp <= 0 and player in self.eliminated else entry['streak']
            if hp <= 0 and entry.get('finished') is False:
                continue
            self.hp[player] = hp
            if hp > 0:
                self.eliminated.pop(player, None)
            elif round_number > 0:
                elim_round = max(1, round_number - 1) if phase in ('prep', 'special_prep') and round_number > 1 else round_number
                self.eliminated.setdefault(player, elim_round)
                self.streaks[player] = 0
        self.record_prep(timestamp)

    def set_help_skipped(self, round_number: int, hp_costs: Mapping[int, int]) -> None:
        # irreducible cflow, using cdg fallback
        data = self.rounds[round_number]
        if data.leaks is None and (not data.help_kills) and (data.help_finish is None):
            if data.skipped_hp_costs is None:
                data.skipped_hp_costs = {}
            for player, cost in hp_costs.items():
                if 1 <= player <= 4 and cost >= 0:
                    data.skipped_hp_costs[player] = max(data.skipped_hp_costs.get(player, 0), cost)
            self.set_players(dict.fromkeys(data.skipped_hp_costs, ''))
    def set_boss_totals(self, round_number: int, totals: Mapping[int, int], *, at_settlement: bool = False, inferred: bool = False) -> None:
        """Keep combat totals and the same-round settlement packet separately."""
        if not self.is_boss_round(round_number):
            return None
        clean = {uid: damage for uid, damage in totals.items() if 1 <= uid <= 4 and damage >= 0}
        if not clean:
            return None
        self.observed_boss_rounds.add(round_number)
        data = self.rounds.setdefault(round_number, RoundStats())
        target = data.boss_settlement if at_settlement else data.boss_totals
        # End/refresh can reset the runtime fields without correcting any damage.
        if not any(clean.values()) and any(target.values()):
            return
        target.update(clean)
        data.boss_round_basis = "inferred" if inferred and data.boss_round_basis != "confirmed" else "confirmed"
        if not at_settlement:
            for player, damage in clean.items():
                if damage > 0:
                    data.boss_ratios.pop(player, None)
        self._note_boss_progress(data)
        self.set_players(dict.fromkeys(clean, ""))

    def set_boss_hp(self, round_number: int, hp: int | None) -> None:
        if hp is None:
            return
        if hp > 0:
            self.observed_boss_rounds.add(round_number)
            self.rounds.setdefault(round_number, RoundStats()).boss_hp = hp

    def record_broadcast_milestone(self, uid: int, code: int, round_number: int, args: tuple[str, ...] = ()) -> None:
        if len(self.broadcast_milestones) >= 24:
            return
        if any((row['code'], row['seat'], row['round']) == (code, uid, round_number)
               for row in self.broadcast_milestones):
            return
        self.broadcast_milestones.append({'code': code, 'seat': uid, 'round': round_number, 'args': list(args)})

    def set_boss_ratio(self, round_number: int, uid: int, ratio: float, *, inferred: bool = False) -> None:
        if self.is_boss_round(round_number):
            if 1 <= uid <= 4:
                self.observed_boss_rounds.add(round_number)
                data = self.rounds.setdefault(round_number, RoundStats())
                data.boss_ratios[uid] = ratio
                data.boss_round_basis = "inferred" if inferred and data.boss_round_basis != "confirmed" else "confirmed"
                self.set_players({uid: ''})

    def finish_boss_round(self, round_number: int) -> None:
        self.observed_boss_rounds.add(round_number)
        row = self.rounds.setdefault(round_number, RoundStats())
        row.boss_ended = True
        if row.boss_combat_ended_at is None:
            row.boss_combat_ended_at = monotonic()

    def record_stack_steps(self, round_number, actions, seq=None):
        for op, params in actions:
            if op == 12 and len(params) == 5:
                seat, ident, temp, added, total = params
                self._record_stack_total(seat, round_number, ident, temp, added, total, ('step', seq))

    def add_step(self, round_number: int, seq: int, actions: Iterable[StepAction], *, uplink: bool=False, uid: int | None=None, inferred: bool=False) -> None:
        actions = tuple(actions)
        self.record_stack_steps(round_number, actions, seq)
        data = self.rounds.get(round_number)
        if not self.is_boss_round(round_number) or data is None or (uplink and not inferred and data.phase != 'boss'):
            return None
        else:
            if uplink:
                previous = self.rounds.get(round_number - 1)
                recovered_combat = inferred and data.boss_official and self.current_round == 0
                if data.phase in ('prep', 'special_prep') and previous and previous.boss_ended and not recovered_combat:
                    return
                data.boss_uplink_seqs.add(seq)
                if 0 <= seq <= 36000:
                    data.boss_max_step_seq = max(data.boss_max_step_seq, seq)
                hits = tuple(((op, tuple(params)) for op, params in actions if op == 3 and len(params) == 4))
                key = (seq, uid, hits)
                if hits and key not in data.boss_uplink_seen:
                    data.boss_uplink_seen.add(key)
                    recorded = False
                    for _, (damage, attacker, source, player) in hits:
                        if 0 < damage < MAX_UPLINK_HIT_DAMAGE and 1 <= player <= 4:
                            data.boss_uplink[player, attacker, source] += damage
                            self.set_players({player: ''})
                            recorded = True
                    if recorded:
                        data.note_boss_combat_damage_seq(seq)
                        self.observed_boss_rounds.add(round_number)
                        data.boss_round_basis = "inferred" if inferred and data.boss_round_basis != "confirmed" else "confirmed"
                        self._note_boss_progress(data)
                return None
            else:
                if 0 < seq <= 36000:
                    data.boss_observed_step_seqs.add(seq)
                    data.boss_max_step_seq = max(data.boss_max_step_seq, seq)
                step_had_damage = False
                step_proved_zero_damage = False
                for index, (op, params) in enumerate(actions):
                    sequence = (seq, index)
                    if op == 8 and len(params) >= 2:
                        remain, group = params[:2]
                        if group in (1, 2) and len(params) > 2:
                            data.boss_acked_seqs_by_group.setdefault(group, set()).update(s for s in params[2:] if s >= 0)
                        if remain >= 0 and data.boss_hp and data.boss_hp > 0:
                            if remain < data.boss_hp:
                                step_had_damage = True
                                data.note_boss_combat_damage_seq(seq)
                            elif remain == data.boss_hp:
                                step_proved_zero_damage = True
                        if sequence >= data.boss_live_hp_sequence and remain >= 0 and (not data.boss_hp or remain <= data.boss_hp):
                            data.boss_live_hp_sequence = sequence
                            data.boss_live_hp = 0 if round_number in self.defeated_boss_rounds else remain
                            if remain == 0:
                                data.boss_ended = True
                                self.defeated_boss_rounds.add(round_number)
                                data.note_boss_kill_seq(seq)
                                if data.boss_combat_ended_at is None:
                                    data.boss_combat_ended_at = monotonic()
                            self._note_boss_progress(data)
                    if op == 9 and len(params) >= 2 and sequence > data.boss_countdown_sequence:
                        data.boss_countdown_sec = max(0, params[0])
                        data.boss_cleared_enemies = max(0, params[1])
                        data.boss_countdown_sequence = sequence
                        if data.boss_countdown_sec >= 115 and 0 < seq <= 80:
                            step_proved_zero_damage = True
                    if op != 20 or not params or len(params) % 3 or (sequence <= data.boss_rank_sequence):
                        continue
                    else:
                        if any(damage > 0 for damage in params[2::3]):
                            step_had_damage = True
                            data.note_boss_combat_damage_seq(seq)
                        self.observed_boss_rounds.add(round_number)
                        data.boss_official = [{'player': player, 'identifier': identifier, 'damage': damage} for player, identifier, damage in zip(params[::3], params[1::3], params[2::3])]
                        data.boss_rank_sequence = sequence
                        data.boss_round_basis = "inferred" if inferred and data.boss_round_basis != "confirmed" else "confirmed"
                        self._note_boss_progress(data)
                        self.set_players(dict.fromkeys(params[::3], ''))
                if (
                    0 < seq <= 36000
                    and not step_had_damage
                    and (
                        step_proved_zero_damage
                        or (data.boss_combat_start_seq is None and seq <= 30)
                        or (
                            data.boss_zero_damage_seq is not None
                            and (data.boss_combat_start_seq is None or seq < data.boss_combat_start_seq)
                        )
                    )
                ):
                    data.note_boss_pre_combat_seq(seq)
    def _ban_seats_for(self, self_seat: int | None) -> list[int]:
        if self_seat in range(1, 5):
            if self.banned_units.get(self_seat):
                return [self_seat]
            # 802 is global. A teammate's private roster cannot stand in for ours.
            return [0] if 0 in self.banned_units else []
        return sorted(self.banned_units)

    def _resolve_banned_operators(self, self_seat: int | None = None) -> tuple[list[str], list[str], dict[str, list[str]]]:
        seen_char_ids: set[str] = set()
        banned_operators: list[str] = []
        banned_char_ids: list[str] = []
        banned_operators_by_bond: dict[str, list[str]] = {}

        if self.banned_units:
            for seat in self._ban_seats_for(self_seat):
                for item in self.banned_units.get(seat) or ():
                    bond_id = str(item.get("bond_id") or "").strip()
                    for ident in item.get("chess_identifiers") or ():
                        if not isinstance(ident, int) or isinstance(ident, bool):
                            continue
                        entry = CHESS_BY_IDENTIFIER.get(ident)
                        if not entry:
                            continue
                        char_id = str(entry.get("char_id") or "").strip()
                        if not char_id:
                            continue
                        name = resolve_operator_name(char_id)
                        if not name:
                            continue
                        if char_id not in seen_char_ids:
                            seen_char_ids.add(char_id)
                            banned_char_ids.append(char_id)
                            banned_operators.append(name)
                        if bond_id:
                            bucket = banned_operators_by_bond.setdefault(bond_id, [])
                            if name not in bucket:
                                bucket.append(name)

        squad_slots = None
        if self_seat in range(1, 5) and self_seat in self.squads:
            squad_slots = self.squads[self_seat]
        elif self_seat is None and len(self.squads) == 1:
            squad_slots = next(iter(self.squads.values()))

        if squad_slots:
            for slot in squad_slots:
                if not slot.get("is_banned"):
                    continue
                char_id = str(slot.get("char_id") or "").strip()
                if not char_id:
                    continue
                name = resolve_operator_name(char_id)
                if not name:
                    continue
                if char_id not in seen_char_ids:
                    seen_char_ids.add(char_id)
                    banned_char_ids.append(char_id)
                    banned_operators.append(name)

        return banned_operators, banned_char_ids, banned_operators_by_bond

    def _extract_raw_banned_units(self, self_seat: int | None = None) -> list[dict]:
        if not self.banned_units:
            return []
        seat_keys = self._ban_seats_for(self_seat)
        raw_items: list[dict] = []
        seen: set[tuple[str, tuple[int, ...]]] = set()
        for seat in seat_keys:
            for item in self.banned_units.get(seat) or ():
                bond_id = str(item.get("bond_id") or "").strip()
                idents = [
                    int(ident)
                    for ident in (item.get("chess_identifiers") or ())
                    if isinstance(ident, int) and not isinstance(ident, bool)
                ]
                if not idents and seat != 0:
                    continue
                dedup_key = (bond_id, tuple(idents))
                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                raw_items.append({
                    "bond_id": bond_id,
                    "chess_identifiers": idents,
                })
        return raw_items

    def _resolve_seat_instance_operator(
        self,
        seat: int,
        inst_id: int,
        *,
        round_number: int | None = None,
        include_equips: bool = False,
    ) -> tuple[str, str, bool]:
        """Resolve (char_id, name, is_golden) for a board instance ID owned by `seat`."""
        if seat not in range(1, 5) or inst_id <= 0:
            return ("", "", False)
        slots = self.squads.get(seat) or ()
        fallback_slots = self._fallback_squad_slots(seat)
        loadout_chain: list[dict] = []
        if round_number is not None:
            for rno in sorted((r for r in self.rounds if r <= round_number), reverse=True):
                r_loadout = self.rounds[rno].seat_loadouts.get(seat)
                if r_loadout:
                    loadout_chain.append(r_loadout)
        cur_loadout = self.seat_loadouts.get(seat)
        if cur_loadout:
            loadout_chain.append(cur_loadout)
        for rno in sorted(self.rounds):
            if round_number is not None and rno <= round_number:
                continue
            r_loadout = self.rounds[rno].seat_loadouts.get(seat)
            if r_loadout:
                loadout_chain.append(r_loadout)

        piece_ident = None
        for loadout in loadout_chain:
            pieces = loadout.get("pieces") or {}
            if inst_id in pieces:
                piece_ident = pieces[inst_id]
                break
        if piece_ident is None:
            hist = self.seat_piece_history.get(seat) or {}
            if inst_id in hist:
                piece_ident = hist[inst_id]

        if piece_ident is not None:
            info = resolve_chess_identifier(piece_ident, slots, fallback_slots)
            if info is not None:
                if info.get("char_id") and info.get("name"):
                    return (str(info["char_id"]), str(info["name"]), bool(info.get("is_golden")))
                return ("", "", False)
            tinfo = resolve_trap_identifier(piece_ident)
            if include_equips and tinfo is not None and tinfo.get("name"):
                return (str(tinfo["trap_id"] or tinfo["chess_id"]), str(tinfo["name"]), bool(tinfo.get("is_golden")))
            squad_chars = tuple(s["char_id"] for s in slots if s.get("char_id"))
            cid, cname = resolve_char_by_numeric_id(piece_ident, squad_chars)
            if cid and cname:
                return (cid, cname, False)
            return ("", "", False)

        if include_equips:
            for map_key in ("traps", "equips"):
                for loadout in loadout_chain:
                    mapping = loadout.get(map_key) or {}
                    if inst_id in mapping:
                        tinfo = resolve_trap_identifier(mapping[inst_id])
                        if tinfo is not None and tinfo.get("name"):
                            return (
                                str(tinfo["trap_id"] or tinfo["chess_id"]),
                                str(tinfo["name"]),
                                bool(tinfo.get("is_golden")),
                            )
                        return ("", "", False)
        return ("", "", False)

    def _find_unique_piece_seat(self, inst_id: int) -> int | None:
        matched: set[int] = set()
        for seat in range(1, 5):
            if inst_id in (self.seat_piece_history.get(seat) or {}):
                matched.add(seat)
                continue
            cur = self.seat_loadouts.get(seat)
            if cur and inst_id in (cur.get("pieces") or {}):
                matched.add(seat)
                continue
            for row in self.rounds.values():
                r_loadout = row.seat_loadouts.get(seat)
                if r_loadout and inst_id in (r_loadout.get("pieces") or {}):
                    matched.add(seat)
                    break
        return next(iter(matched)) if len(matched) == 1 else None

    def _compute_self_operator_peaks(
        self,
        self_seat: int | None,
    ) -> tuple[list[dict], dict[str, dict], dict[str, dict], dict[int, dict]]:
        merged_samples: dict[int, dict[int, tuple[int, int]]] = {}
        for rno, bucket in self.self_battle_peaks.items():
            if 1 <= rno <= 15:
                merged_samples[rno] = dict(bucket)
        for rno, row in self.rounds.items():
            if not (1 <= rno <= 15) or not row.char_info:
                continue
            target = merged_samples.setdefault(rno, {})
            for inst_id, (atk, spd) in row.char_info.items():
                if atk <= 0:
                    continue
                cur = target.get(inst_id)
                if cur is None or atk > cur[0] or (atk == cur[0] and spd > cur[1]):
                    target[inst_id] = (int(atk), int(spd))

        peaks_by_inst: dict[int, dict] = {}
        by_op: dict[str, dict] = {}
        for rno, inst_map in sorted(merged_samples.items()):
            for inst_id, (atk, spd) in inst_map.items():
                if atk <= 0:
                    continue
                inst_rec = peaks_by_inst.get(inst_id)
                if (
                    inst_rec is None
                    or atk > inst_rec["peak_atk"]
                    or (atk == inst_rec["peak_atk"] and spd > inst_rec["peak_atk_speed"])
                ):
                    peaks_by_inst[inst_id] = {
                        "peak_atk": int(atk),
                        "peak_atk_speed": int(spd),
                        "peak_round": int(rno),
                    }
                seat = self_seat if self_seat in range(1, 5) else self._find_unique_piece_seat(inst_id)
                if seat is None:
                    continue
                char_id, name, _ = self._resolve_seat_instance_operator(seat, inst_id, round_number=rno)
                if not char_id and not name:
                    continue
                op_key = char_id or name
                entry = by_op.get(op_key)
                if entry is None:
                    entry = {
                        "char_id": char_id,
                        "name": name or char_id,
                        "peak_atk": int(atk),
                        "peak_atk_speed": int(spd),
                        "peak_round": int(rno),
                        "rounds": {int(rno): (int(atk), int(spd))},
                    }
                    by_op[op_key] = entry
                else:
                    if not entry["char_id"] and char_id:
                        entry["char_id"] = char_id
                    if (not entry["name"] or entry["name"] == entry["char_id"]) and name:
                        entry["name"] = name
                    prev_r = entry["rounds"].get(int(rno))
                    if prev_r is None or atk > prev_r[0] or (atk == prev_r[0] and spd > prev_r[1]):
                        entry["rounds"][int(rno)] = (int(atk), int(spd))
                    if (
                        atk > entry["peak_atk"]
                        or (atk == entry["peak_atk"] and spd > entry["peak_atk_speed"])
                    ):
                        entry["peak_atk"] = int(atk)
                        entry["peak_atk_speed"] = int(spd)
                        entry["peak_round"] = int(rno)

        peaks_list: list[dict] = []
        peaks_by_char: dict[str, dict] = {}
        peaks_by_name: dict[str, dict] = {}
        for entry in sorted(by_op.values(), key=lambda x: (-x["peak_atk"], x["name"])):
            summary = {
                "char_id": entry["char_id"],
                "name": entry["name"],
                "peak_atk": entry["peak_atk"],
                "peak_atk_speed": entry["peak_atk_speed"],
                "peak_round": entry["peak_round"],
                "series": [
                    [int(rno), int(r_atk), int(r_spd)]
                    for rno, (r_atk, r_spd) in sorted(entry["rounds"].items())
                ],
            }
            peaks_list.append(summary)
            if entry["char_id"]:
                peaks_by_char[entry["char_id"]] = summary
            if entry["name"]:
                peaks_by_name[entry["name"]] = summary
        return peaks_list, peaks_by_char, peaks_by_name, peaks_by_inst

    def _build_assist_kills_by_operator(self, round_number: int, data: RoundStats) -> list[dict]:
        if not data.help_kill_records:
            return []
        agg: dict[tuple[int, str], dict] = {}
        for (enemy_inst_id, is_token), rec in data.help_kill_records.items():
            seat = rec.get("credited_uid")
            attacker_inst_id = int(rec.get("attacker_inst_id") or 0)
            if seat not in range(1, 5) or attacker_inst_id <= 0:
                continue
            char_id, name, is_golden = self._resolve_seat_instance_operator(
                seat,
                attacker_inst_id,
                round_number=round_number,
                include_equips=True,
            )
            if not char_id or not name:
                continue
            owner = rec.get("owner")
            if owner not in range(1, 5):
                owner = data.owners.get((enemy_inst_id, is_token))
            enemy_id = str(rec.get("enemy_id") or "")
            if not enemy_id:
                enemy_id = data.enemy_id(owner, enemy_inst_id, is_token)
            is_special = bool(rec.get("is_special")) or bool(data.escaped_special.get((enemy_inst_id, is_token)))
            unit_power = None
            if enemy_id:
                _ename, raw, factor = _enemy(enemy_id)
                if raw is not None:
                    unit_power = _power(raw, factor)
            is_elite = is_special or (unit_power is not None and unit_power >= 50000.0)
            key = (seat, char_id)
            entry = agg.get(key)
            if entry is None:
                entry = {
                    "seat": int(seat),
                    "name": name,
                    "char_id": char_id,
                    "is_golden": bool(is_golden),
                    "kills": 0,
                    "elite_kills": 0,
                    "victim_seats": set(),
                }
                agg[key] = entry
            elif is_golden:
                entry["is_golden"] = True
            entry["kills"] += 1
            if is_elite:
                entry["elite_kills"] += 1
            if owner in range(1, 5) and owner != seat:
                entry["victim_seats"].add(int(owner))

        out = [
            {
                "seat": item["seat"],
                "name": item["name"],
                "char_id": item["char_id"],
                "is_golden": item["is_golden"],
                "kills": item["kills"],
                "elite_kills": item["elite_kills"],
                "victim_seats": sorted(item["victim_seats"]),
            }
            for item in agg.values()
        ]
        out.sort(key=lambda item: (-item["kills"], -item["elite_kills"], item["seat"], item["name"]))
        return out

    def _build_round_lineups(self) -> dict[str, dict[str, dict]]:
        round_lineups: dict[str, dict[str, dict]] = {}
        for round_number, data in sorted(self.rounds.items()):
            if not (1 <= round_number <= 15) or not data.seat_loadouts:
                continue
            per_seat: dict[str, dict] = {}
            for seat, loadout in sorted(data.seat_loadouts.items()):
                if seat not in range(1, 5) or not isinstance(loadout, Mapping):
                    continue
                slots = self.squads.get(seat) or ()
                fallback_slots = self._fallback_squad_slots(seat)
                pieces = loadout.get("pieces") or {}
                piece_equips = loadout.get("piece_equips") or {}
                positions = loadout.get("positions") or {}
                pos_meta = loadout.get("pos_meta") or {}
                raw_equips = loadout.get("equips") or {}
                raw_traps = loadout.get("traps") or {}

                equip_names_by_inst: dict[int, str] = {}
                for eq_inst, eq_ident in (*raw_equips.items(), *raw_traps.items()):
                    tinfo = resolve_trap_identifier(eq_ident)
                    if tinfo and tinfo.get("name"):
                        equip_names_by_inst[int(eq_inst)] = str(tinfo["name"])

                has_packed = _has_packed_board_positions(positions)
                deployed_compact: list[dict] = []
                bench_names: list[str] = []
                for inst_id, chess_ident in pieces.items():
                    resolved = resolve_chess_identifier(chess_ident, slots, fallback_slots)
                    if resolved is None:
                        cid, cname = self.resolve_boss_attacker(seat, inst_id, round_number=round_number)
                        if not cid and isinstance(chess_ident, int) and chess_ident > 0:
                            cid, cname = resolve_char_by_numeric_id(
                                chess_ident, tuple(s["char_id"] for s in slots if s.get("char_id"))
                            )
                        resolved = {
                            "char_id": cid or f"piece_{chess_ident}",
                            "name": cname or f"干员 #{chess_ident}",
                            "tier": 0,
                            "is_golden": False,
                        }
                    pos_val = positions.get(inst_id)
                    if _is_deployed_position(pos_val, has_packed):
                        eq_names = [
                            equip_names_by_inst[int(eq_id)]
                            for eq_id in piece_equips.get(inst_id, ())
                            if int(eq_id) in equip_names_by_inst
                        ]
                        dep_entry: dict = {
                            "name": str(resolved["name"]),
                            "char_id": str(resolved["char_id"]),
                            "tier": int(resolved["tier"] or 0),
                            "is_golden": bool(resolved["is_golden"]),
                            "position": int(pos_val),
                        }
                        meta_val = pos_meta.get(inst_id)
                        if isinstance(meta_val, (tuple, list)) and len(meta_val) == 2:
                            dep_entry["pos_meta"] = [int(meta_val[0]), int(meta_val[1])]
                        dep_entry["equip_names"] = eq_names
                        deployed_compact.append(dep_entry)
                    else:
                        bench_names.append(str(resolved["name"]))

                active_bonds_compact = [
                    {
                        "bond_id": b["bond_id"],
                        "name": b["name"],
                        "count": b["count"],
                        "stacks": b["stacks"],
                        "active": b["active"],
                    }
                    for b in _loadout_bonds(loadout)
                ]
                shop_level = int(loadout.get("shop_level") or 0)
                if not deployed_compact and not bench_names and not active_bonds_compact and shop_level <= 0:
                    continue
                per_seat[str(seat)] = {
                    "shop_level": shop_level,
                    "deployed": deployed_compact,
                    "bench": bench_names,
                    "active_bonds": active_bonds_compact,
                }
            if per_seat:
                round_lineups[str(round_number)] = per_seat
        return round_lineups

    def snapshot(self, self_seat: int | None = None, include_prep_trace=True) -> dict:
        players = dict(sorted(self.players.items()))
        rounds = {}
        for round_number, data in sorted(self.rounds.items()):
            hp_costs = dict(data.skipped_hp_costs or {})
            for player, cost in data.hp_costs.items():
                hp_costs[player] = max(hp_costs.get(player, 0), cost)
            help_recorded = data.help_finish is not None
            help_complete = help_recorded and not data.help_finish_partial
            help_skipped = data.skipped_hp_costs is not None and not help_recorded and not data.help_kills
            complete_or_skipped = help_complete or help_skipped
            help_owners = {}
            for enemy in data.help_escaped:
                key = (enemy.instance, enemy.is_token)
                owner = enemy.owner if enemy.owner in range(1, 5) else None
                if key in help_owners and help_owners[key] != owner:
                    help_owners[key] = None
                else:
                    help_owners.setdefault(key, owner)
            for row in data.help_finish or ():
                key = (row[0], row[1])
                owner = row[3] if len(row) >= 4 and row[3] in range(1, 5) else None
                if key in help_owners and help_owners[key] != owner:
                    help_owners[key] = None
                else:
                    help_owners.setdefault(key, owner)
            help_leaks = Counter(owner for owner in help_owners.values() if owner in range(1, 5))
            help_owners_complete = help_complete and all(owner in range(1, 5) for owner in help_owners.values())
            help_matches_local = all(help_leaks[player] == count for player, count in data.local_leaks.items())
            help_leaks_complete = help_owners_complete and help_matches_local
            leak_minimums = {} if data.leaks is not None or help_leaks_complete else {
                player: count for player, count in help_leaks.items()
                if count > 0 and player not in data.local_leaks
            }
            uncovered_leaks = Counter()
            uncovered_enemies = Counter()
            for enemy in data.help_escaped:
                if help_owners.get((enemy.instance, enemy.is_token)) == enemy.owner and enemy.owner in range(1, 5):
                    uncovered_leaks[enemy.owner] += 1
                    enemy_id = data.enemy_id(enemy.owner, enemy.instance, enemy.is_token) or enemy.enemy_id
                    if enemy_id:
                        uncovered_enemies[enemy.owner, enemy_id] += 1
            if not help_recorded:
                for instance, token in data.realtime_help_escapes:
                    owner = data.owners.get((instance, token))
                    if owner in range(1, 5):
                        uncovered_leaks[owner] += 1
            kills = data.help_finish if data.help_finish is not None else data.help_kills.values()
            assist = Counter((row[2] for row in kills))
            assisted_others = Counter()
            assist_pairs = Counter()
            assist_enemies = Counter()
            unknown_owner = Counter()
            for instance, token, player, *detail in kills:
                owner = detail[0] if detail else data.owners.get((instance, token))
                if owner not in range(1, 5) or player not in range(1, 5):
                    unknown_owner[player] += 1
                else:
                    assist_pairs[player, owner] += 1
                    enemy_id = data.enemy_id(owner, instance, token)
                    if enemy_id:
                        assist_enemies[player, owner, enemy_id] += 1
                    if owner != player:
                        assisted_others[player] += 1
            uplink = Counter()
            for (player, _attacker, _source), damage in data.boss_uplink.items():
                if player in players:
                    uplink[player] += damage
            mode_id = str(self.battle_config.get("mode_id") or "")
            is_single_mode = bool(mode_id and resolve_mode_info(mode_id).get("is_single"))
            active_seats = [1] if is_single_mode else [
                p for p in range(1, 5)
                if p not in self.eliminated or round_number <= self.eliminated[p]
            ]
            if not active_seats:
                active_seats = [1] if is_single_mode else list(range(1, 5))
            if data.leaks is not None:
                leaks = {
                    p: data.leaks[p]
                    for p in range(1, 5)
                    if p in active_seats or data.leaks[p] > 0
                }
                leaks_status = "reported"
            elif help_leaks_complete:
                leaks = {
                    p: help_leaks[p]
                    for p in range(1, 5)
                    if p in active_seats or help_leaks[p] > 0
                }
                leaks_status = "reported"
            else:
                leaks = dict(data.local_leaks)
                for player, count in help_leaks.items():
                    if player not in leaks:
                        leaks[player] = count
                leaks_status = "observed" if data.local_leaks or help_recorded else "unknown"
            rounds[round_number] = {
                "phase": data.phase,
                "leaks": leaks,
                "leaks_status": leaks_status,
                "leak_minimums": leak_minimums,
                "uncovered_leaks": dict(uncovered_leaks),
                "uncovered_status": "reported" if help_leaks_complete else ("observed" if help_recorded or data.realtime_help_escapes else "unknown"),
                "assists": {p: assist[p] for p in players if complete_or_skipped or p in assist},
                "assists_status": "reported" if help_complete else ("skipped" if help_skipped else ("observed" if help_recorded or kills else "unknown")),
                "assists_others": {p: assisted_others[p] for p in players if assisted_others[p] or (complete_or_skipped and not unknown_owner[p])},
                "assists_others_status": "reported" if help_complete and not unknown_owner else ("skipped" if help_skipped else ("observed" if assisted_others else "unknown")),
                "unattributed_assists": sum(unknown_owner.values()),
                "assist_pairs": [{"killer": killer, "owner": owner, "count": count} for (killer, owner), count in sorted(assist_pairs.items())],
                "assist_enemies": [{"killer": killer, "owner": owner, **_enemy_outcome(enemy_id, count)}
                                   for (killer, owner, enemy_id), count in sorted(assist_enemies.items())],
                "uncovered_enemies": [{"owner": owner, **_enemy_outcome(enemy_id, count)}
                                      for (owner, enemy_id), count in sorted(uncovered_enemies.items())],
                "hp_costs": hp_costs,
                "boss_totals": dict(data.boss_totals),
                "boss_status": "unknown",
                "boss_official": [
                    {
                        **dict(row),
                        **(
                            {"char_id": cid, "operator_name": op_name}
                            if (cid_pair := self.resolve_boss_attacker(row["player"], row["identifier"], official=True, round_number=round_number))[0]
                            and (cid := cid_pair[0]) and (op_name := cid_pair[1])
                            else {}
                        ),
                    }
                    for row in data.boss_official
                ],
                "boss_uplink": dict(uplink),
                "boss_uplink_rows": [
                    {
                        "player": player,
                        "attacker": attacker,
                        "source": source,
                        "damage": damage,
                        **(
                            {"char_id": cid, "operator_name": op_name}
                            if (cid_pair := self.resolve_boss_attacker(player, attacker, source, round_number=round_number))[0]
                            and (cid := cid_pair[0]) and (op_name := cid_pair[1])
                            else {}
                        ),
                    }
                    for (player, attacker, source), damage in data.boss_uplink.items()
                ],
            }
            result = rounds[round_number]
            is_boss = self.is_boss_round(round_number)
            if data.boss_plan:
                result["boss_plan"] = data.boss_plan
            if self_seat and data.self_kills:
                counts = Counter(self.resolve_boss_attacker(self_seat, attacker, round_number=round_number)
                                 for attacker in data.self_kills.values() if attacker >= 0)
                result["self_kills_by_operator"] = [
                    {"char_id": cid, "operator_name": name, "kills": count}
                    for (cid, name), count in sorted(counts.items(), key=lambda item: (-item[1], item[0])) if cid]
            assist_kills_by_op = self._build_assist_kills_by_operator(round_number, data)
            if assist_kills_by_op:
                result["assist_kills_by_operator"] = assist_kills_by_op
            if data.global_effects is not None:
                result["global_effects"] = [list(effect) for effect in data.global_effects]
            if data.player_effects:
                result["player_effects"] = [
                    {"player": player, "effects": [list(effect) for effect in effects]}
                    for player, effects in sorted(data.player_effects.items())
                ]
            if data.prep_extras:
                result["prep_extras"] = [
                    {"player": player, "effect": effect, "enemy_id": enemy_id, "count": count}
                    for player, enemies in sorted(data.prep_extras.items())
                    for effect, enemy_id, count in enemies
                    if count
                ]
            if (data.spawn_groups or data.spawn_preview or data.boss_spawns
                    or data.escaped_details is not None or data.local_escaped or data.help_escaped):
                if data.escaped_details is not None:
                    escaped = data.escaped_details
                    confirmed = set(players)
                elif data.local_escaped:
                    escaped = tuple((enemy for entries in data.local_escaped.values() for enemy in entries))
                    confirmed = set(data.local_escaped)
                else:
                    escaped = data.help_escaped
                    confirmed = set()
                result["wave_power"] = wave_report(
                    data.spawn_groups or data.boss_spawns,
                    data.spawn_preview,
                    escaped,
                    confirmed,
                    enemy_ids=data.enemy_ids,
                    boss_groups=bool(data.boss_spawns and not data.spawn_groups),
                )
            if help_skipped:
                costs = data.skipped_hp_costs
                exact = result["leaks"]
                minimums = dict(result["leak_minimums"])
                for p, cost in costs.items():
                    if cost > 0 and p not in exact:
                        minimums[p] = max(minimums.get(p, 0), 1)
                result["skipped_hp_costs"] = dict(costs)
                result["leak_minimums"] = minimums
                result["all_players_leaked"] = (not is_single_mode) and bool(active_seats) and all(
                    exact.get(p, minimums.get(p, 0)) > 0 for p in active_seats
                )
            if not is_boss:
                continue
            live_hp = 0 if round_number in self.defeated_boss_rounds else data.boss_live_hp
            result["boss_live_hp"] = live_hp
            result["boss_dealt_hp"] = max(0, data.boss_hp - live_hp) if data.boss_hp and live_hp is not None else None
            result["boss_countdown_sec"] = data.boss_countdown_sec
            result["boss_cleared_enemies"] = data.boss_cleared_enemies
            steps = sorted(data.boss_observed_step_seqs)
            continuity = 0.0
            if steps and data.boss_max_step_seq > 0:
                last = max(data.boss_max_step_seq, steps[-1])
                missing_prefix = steps[0] - 1 if steps[0] > 30 else 0
                missing_mid = sum(b - a - 1 for a, b in zip(steps, steps[1:]) if b - a > 30)
                continuity = max(0.0, (last - max(missing_prefix, missing_mid)) / last)
            group_seats = {g['group']: set(g.get('seats') or ()) for g in (data.boss_plan or {}).get('group_sizes', ())}
            uplink_seats = {seat for seat, _, _ in data.boss_uplink}
            coverage = {}
            for group, acked in sorted(data.boss_acked_seqs_by_group.items()):
                if not acked:
                    continue
                seats = group_seats.get(group)
                if seats:
                    local = self_seat in seats if self_seat in range(1, 5) else bool(uplink_seats) and uplink_seats <= seats
                else:
                    local = len(data.boss_acked_seqs_by_group) == 1 and bool(uplink_seats)
                coverage[str(group)] = round(len(acked & data.boss_uplink_seqs) / len(acked) * continuity, 4) if local else 0.0
            result["boss_group_coverage"] = coverage
            result["boss_settlement"] = dict(data.boss_settlement)
            result["boss_ended"] = data.boss_ended
            result["boss_round_basis"] = data.boss_round_basis
            result["boss_hp"] = data.boss_hp
            result["boss_ratios"] = dict(data.boss_ratios)
            origin_seq, end_seq, pre_waiting = data.resolve_boss_combat_window()
            if data.boss_max_step_seq > 0:
                if not pre_waiting and end_seq > 0:
                    step_duration = round(max(0.0, (end_seq - origin_seq) * 0.1), 2)
                    result["boss_duration"] = round(max(1.0, step_duration), 2)
            elif data.boss_combat_started_at is not None:
                end_ts = data.boss_combat_ended_at if data.boss_combat_ended_at is not None else (data.boss_last_at or data.boss_combat_started_at)
                result["boss_duration"] = round(max(1.0, end_ts - data.boss_combat_started_at), 2)
            elif data.boss_started_at is not None and data.boss_last_at is not None:
                result["boss_duration"] = round(max(1.0, data.boss_last_at - data.boss_started_at), 2)
            if data.boss_timeline:
                if data.boss_max_step_seq > 0 and (origin_seq > 0 or (data.boss_kill_seq is not None and data.boss_kill_seq > 0)):
                    origin_sec = origin_seq * 0.1
                    max_rel = round(max(0.1, (end_seq - origin_seq) * 0.1), 2) if end_seq > origin_seq else 0.1
                    shifted: list[list[float]] = []
                    for t, d in data.boss_timeline:
                        t_rel = round(min(max_rel, max(0.1, t - origin_sec)), 2) if origin_seq > 0 else round(min(max_rel, t), 2)
                        if shifted and int(t_rel * 10) <= int(shifted[-1][0] * 10):
                            if d > shifted[-1][1]:
                                shifted[-1][1] = d
                        else:
                            shifted.append([t_rel, d])
                    result["boss_timeline"] = shifted
                else:
                    result["boss_timeline"] = [[t, d] for t, d in data.boss_timeline]
            damage, usable_settlement = boss_player_damage(result)
            result["boss_damage"] = damage
            ratios = dict(data.boss_ratios)
            if data.boss_hp:
                for player, value in damage.items():
                    ratios.setdefault(player, _single(value) / _single(data.boss_hp))
                for player, value in usable_settlement.items():
                    ratios[player] = _single(value) / _single(data.boss_hp)
            result["boss_percent"] = {player: _avatar_percent(ratio) for player, ratio in ratios.items()}
            result["boss_status"] = "settlement" if usable_settlement else ("reported" if result["boss_damage"] else "unknown")
        plan = []
        for (round_number, action, enemy_id), entry in sorted(self.spawn_plan.items()):
            name, raw, factor = _enemy(enemy_id)
            plan.append(
                {
                    "round": round_number,
                    "action": action,
                    "enemy_id": enemy_id,
                    "name": name,
                    "unit_power": _power(raw, factor) if raw is not None else None,
                    **entry,
                    "sources": list(entry["sources"]),
                }
            )
        battle_config = dict(self.battle_config)
        stage_id = str(self.stage_id or battle_config.get("stage_id") or "")
        if stage_id:
            battle_config["stage_id"] = stage_id
        mode_id = str(battle_config.get("mode_id") or "")
        mode_info = resolve_mode_info(mode_id) if mode_id else {}
        if mode_info.get("name"):
            battle_config["mode_name"] = mode_info["name"]
        if mode_info.get("max_round"):
            battle_config["max_round"] = int(mode_info["max_round"])
        bans_confirmed = 0 in self.banned_units or self_seat in self.ban_roster_seats
        if battle_config or self.banned_bonds or self.banned_units or bans_confirmed:
            battle_config["bans_confirmed"] = bans_confirmed
        if self.banned_bonds or bans_confirmed:
            battle_config["banned_bonds"] = list(self.banned_bonds)
        banned_operators, banned_char_ids, banned_operators_by_bond = self._resolve_banned_operators(self_seat=self_seat)
        if banned_operators or bans_confirmed:
            battle_config["banned_operators"] = banned_operators
        if banned_char_ids or bans_confirmed:
            battle_config["banned_char_ids"] = banned_char_ids
        if banned_operators_by_bond or bans_confirmed:
            battle_config["banned_operators_by_bond"] = banned_operators_by_bond
        raw_banned_units = self._extract_raw_banned_units(self_seat=self_seat)
        if raw_banned_units or bans_confirmed:
            battle_config["raw_banned_units"] = raw_banned_units
        self_operator_peaks, peaks_by_char, peaks_by_name, peaks_by_inst = self._compute_self_operator_peaks(self_seat)
        lineups = {}
        for seat in sorted(set(self.squads) | set(self.seat_loadouts)):
            loadout = self.seat_loadouts.get(seat) or {}
            slots = self.squads.get(seat) or ()
            fallback_slots = self._fallback_squad_slots(seat)
            pieces = loadout.get("pieces") or {}
            piece_equips = loadout.get("piece_equips") or {}
            positions = loadout.get("positions") or {}
            pos_meta = loadout.get("pos_meta") or {}
            raw_equips = loadout.get("equips") or {}
            raw_traps = loadout.get("traps") or {}
            raw_shop = loadout.get("shop") or ()
            has_packed = _has_packed_board_positions(positions)

            deployed = []
            bench = []
            for inst_id, chess_ident in pieces.items():
                resolved = resolve_chess_identifier(chess_ident, slots, fallback_slots)
                if resolved is None:
                    cid, cname = self.resolve_boss_attacker(seat, inst_id)
                    if not cid and isinstance(chess_ident, int) and chess_ident > 0:
                        cid, cname = resolve_char_by_numeric_id(chess_ident, tuple(s["char_id"] for s in slots if s.get("char_id")))
                    resolved = {
                        "identifier": chess_ident,
                        "chess_id": "",
                        "char_id": cid or f"piece_{chess_ident}",
                        "name": cname or f"干员 #{chess_ident}",
                        "tier": 0,
                        "is_golden": False,
                        "copies": 1,
                    }
                item = {
                    "inst_id": int(inst_id),
                    "identifier": int(resolved["identifier"]),
                    "chess_id": resolved["chess_id"],
                    "char_id": resolved["char_id"],
                    "name": resolved["name"],
                    "tier": resolved["tier"],
                    "is_golden": resolved["is_golden"],
                    "equip_ids": [int(x) for x in piece_equips.get(inst_id, ())],
                }
                own_slot = _match_own_squad_slot(slots, resolved["char_id"], resolved["chess_id"], resolved["name"])
                if own_slot is not None:
                    item["skill_index"] = int(own_slot.get("skill_index") or 0)
                    item["uniequip_id"] = str(own_slot.get("uniequip_id") or "")
                    item["potential"] = int(own_slot.get("potential") or 0)
                    item["tmpl_id"] = str(own_slot.get("tmpl_id") or "")
                    item["cultivate_id"] = str(own_slot.get("cultivate_id") or "")
                pos_val = positions.get(inst_id)
                has_pos = isinstance(pos_val, (int, float)) and not isinstance(pos_val, bool)
                if has_pos:
                    item["position"] = int(pos_val)
                meta_val = pos_meta.get(inst_id)
                if isinstance(meta_val, (tuple, list)) and len(meta_val) == 2:
                    item["pos_meta"] = [int(meta_val[0]), int(meta_val[1])]
                if _is_deployed_position(pos_val, has_packed):
                    if seat == self_seat:
                        current = self.rounds.get(self.current_round)
                        if current:
                            if inst_id in current.char_status:
                                item.update(zip(('hp_pct', 'sp_pct', 'respawn_pct'), current.char_status[inst_id]))
                            if inst_id in current.char_info:
                                item.update(zip(('final_atk', 'final_atk_speed'), current.char_info[inst_id]))
                        peak = (
                            peaks_by_char.get(resolved["char_id"])
                            or peaks_by_name.get(resolved["name"])
                            or peaks_by_inst.get(inst_id)
                        )
                        if peak and peak["peak_atk"] > 0:
                            item["peak_atk"] = int(peak["peak_atk"])
                            item["peak_atk_speed"] = int(peak["peak_atk_speed"])
                            item["peak_round"] = int(peak["peak_round"])
                    deployed.append(item)
                else:
                    bench.append(item)

            seat_equips = []
            for inst_id, equip_ident in (*raw_equips.items(), *raw_traps.items()):
                tinfo = resolve_trap_identifier(equip_ident)
                if tinfo:
                    eq_item = {
                        "inst_id": int(inst_id),
                        "identifier": tinfo["identifier"],
                        "chess_id": tinfo["chess_id"],
                        "trap_id": tinfo["trap_id"],
                        "name": tinfo["name"],
                        "tier": tinfo["tier"],
                        "is_golden": tinfo["is_golden"],
                        "item_type": tinfo["item_type"],
                        **({"give_bond_id": tinfo["give_bond_id"]} if tinfo.get("give_bond_id") else {}),
                    }
                    eq_pos = positions.get(inst_id)
                    if isinstance(eq_pos, int) and not isinstance(eq_pos, bool):
                        eq_item["position"] = int(eq_pos)
                    seat_equips.append(eq_item)

            shop_goods = []
            for g in raw_shop:
                cid = g.get("chess_id")
                if not isinstance(cid, int):
                    continue
                cinfo = resolve_chess_identifier(cid, slots, fallback_slots)
                if cinfo:
                    shop_goods.append({
                        "kind": "operator",
                        "slot": int(g.get("slot") or 0),
                        "price": int(g.get("price") or 0),
                        "frozen": bool(g.get("frozen")),
                        "identifier": int(cinfo["identifier"]),
                        "chess_id": cinfo["chess_id"],
                        "is_golden": bool(cinfo["is_golden"]),
                        "char_id": cinfo["char_id"],
                        "name": cinfo["name"],
                        "tier": cinfo["tier"],
                    })
                    continue
                tinfo = resolve_trap_identifier(cid)
                if tinfo:
                    shop_goods.append({
                        "kind": "equip",
                        "slot": int(g.get("slot") or 0),
                        "price": int(g.get("price") or 0),
                        "frozen": bool(g.get("frozen")),
                        "identifier": int(tinfo["identifier"]),
                        "is_golden": bool(tinfo["is_golden"]),
                        "trap_id": tinfo["trap_id"],
                        "chess_id": tinfo["chess_id"],
                        "name": tinfo["name"],
                        "tier": tinfo["tier"],
                        "item_type": tinfo["item_type"],
                        **({"give_bond_id": tinfo["give_bond_id"]} if tinfo.get("give_bond_id") else {}),
                    })

            active_bonds = _loadout_bonds(loadout)
            lineups[seat] = {
                "round": loadout.get("round") or None,
                "shop_level": loadout.get("shop_level") or None,
                "refresh_seq": int(loadout.get("refresh_seq") or 0),
                "goods_type": int(loadout.get("goods_type") or 0),
                "special_refresh": int(loadout.get("special_refresh") or 0),
                "skill_id": loadout.get("skill_id") or "",
                "strategist": loadout.get("strategist") or "",
                "piece_count": len(deployed) + len(bench),
                "deployed_count": len(deployed) if pieces else int(loadout.get("deployed_count") or 0),
                "deployed": deployed,
                "bench": bench,
                "equips": seat_equips,
                "shop_goods": shop_goods,
                "squad": [
                    {
                        "chess_id": slot["chess_id"],
                        "char_id": slot["char_id"],
                        "name": resolve_operator_name(slot["char_id"]),
                        "bonds": list(slot["bonds"]),
                        "is_banned": slot["is_banned"],
                        "skill_index": int(slot.get("skill_index") or 0),
                        "uniequip_id": str(slot.get("uniequip_id") or ""),
                        "potential": int(slot.get("potential") or 0),
                        "slot_type": int(slot.get("slot_type") or 0),
                        "tmpl_id": str(slot.get("tmpl_id") or ""),
                        "cultivate_id": str(slot.get("cultivate_id") or ""),
                    }
                    for slot in slots
                ],
                **({"active_bonds": active_bonds} if loadout.get("raw_bonds") or loadout.get("board_bonds_received") else {}),
            }

        boss_rounds = sorted(self.expected_boss_rounds())
        deck_pool = self._build_deck_pool(lineups, mode_id, self_seat)
        if battle_config or rounds or plan or lineups or self.banned_bonds or self.banned_units:
            battle_config["catalog_version"] = _op_catalog.CATALOG_VERSION
            battle_config.setdefault("stage_id", "")
        round_lineups = self._build_round_lineups()
        stacks = self.stack_snapshot()
        return {
            **({"prep_trace": list(self.prep_trace)} if include_prep_trace and self.prep_trace else {}),
            **({"prep_trace_truncated": True} if self.prep_trace_truncated else {}),
            "player_game_states": {str(s): v for s, v in self.player_game_states.items()},
            "player_conn_states": {str(s): v for s, v in self.player_conn_states.items()},
            "prep_force_end_ts": self.prep_force_end_ts,
            "broadcast_milestones": list(self.broadcast_milestones),
            "prep_pace": self.pace_snapshot(),
            "prep_reminders": self.reminders.get(self_seat),
            "seat_bond_stacks": stacks,
            "bond_stack_curves": stacks.get(str(self_seat), max(stacks.values(), key=lambda rows: sum(r['current_total'] for r in rows))),
            "stage_id": stage_id,
            "players": players,
            "rounds": rounds,
            "spawn_plan": plan,
            "enemy_types": list(self.enemy_types),
            "hp": dict(sorted(self.hp.items())),
            "streaks": dict(sorted(self.streaks.items())),
            "shop_levels": dict(sorted(self.shop_levels.items())),
            "eliminated": dict(sorted(self.eliminated.items())),
            "battle_config": battle_config,
            "boss_rounds": boss_rounds,
            "defeated_boss_rounds": sorted(self.defeated_boss_rounds),
            "lineups": lineups,
            "self_operator_peaks": self_operator_peaks,
            "round_lineups": round_lineups,
            **({"deck_pool": deck_pool} if deck_pool is not None else {}),
        }

    def _build_deck_pool(self, lineups: Mapping[int, Mapping], mode_id: str, self_seat: int | None = None) -> dict | None:
        if not self.squads and not self.seat_loadouts:
            return None
        mode_info = _op_catalog.MODES_BY_ID.get(mode_id, {}) if mode_id else {}
        seats = {s for s in (*self.players, *self.squads, *self.seat_loadouts) if s in range(1, 5)}
        is_single = mode_info.get("is_single") is True
        player_count = 1 if is_single else len(seats) if len(seats) >= 2 else 0
        verified = (isinstance(mode_info.get("is_single"), bool)
                    and not mode_info.get("capacity_unverified") and mode_info.get("capacity_verified") is not False)
        if self_seat not in range(1, 5):
            self_seat = None
        banned_bonds = set(self.banned_bonds)

        # Owner 0 denotes a shared pool. Never borrow another seat's DIY slot.
        op_pool: dict[tuple[str, int, int], dict] = {}
        char_tiers: dict[str, set[int]] = {}
        for seat, slots in self.squads.items():
            for slot in slots:
                char_id = str(slot.get("char_id") or "")
                chess_id = str(slot.get("chess_id") or "")
                owner = seat if "_diy" in chess_id else 0
                if not char_id or slot.get("is_banned") or (owner and self_seat and owner != self_seat):
                    continue
                tier = resolve_chess_tier(chess_id)
                if tier <= 0:
                    continue
                if not owner:
                    char_tiers.setdefault(char_id, set()).add(tier)
                pkey = (char_id, tier, owner)
                entry = op_pool.get(pkey)
                if entry is None:
                    op_pool[pkey] = {
                        "char_id": char_id,
                        "name": resolve_operator_name(char_id),
                        "tier": tier,
                        "bonds": list(slot.get("bonds") or ()),
                        "total_copies": _op_catalog.pool_capacity(char_id, tier, is_single, player_count, bool(owner)),
                        "taken_by": {},
                        "in_shop_seats": [],
                    }
                else:
                    if not entry["bonds"] and slot.get("bonds"):
                        entry["bonds"] = list(slot["bonds"])

        # 2. Subtract held pieces of ALIVE players (eliminated players return cards to shared pool)
        for seat, loadout in self.seat_loadouts.items():
            if seat in self.eliminated:
                continue
            slots = self.squads.get(seat) or ()
            pieces = loadout.get("pieces") or {}
            for _inst, chess_ident in pieces.items():
                resolved = resolve_chess_identifier(chess_ident, slots)
                if not resolved or not resolved.get("char_id"):
                    continue
                cid = resolved["char_id"]
                tier = resolved["tier"] or 1
                owner = seat if "_diy" in resolved["chess_id"] else 0
                pkey = (cid, tier, owner)
                if owner and pkey not in op_pool:
                    continue
                if not owner and pkey not in op_pool and len(char_tiers.get(cid, ())) == 1:
                    only_tier = next(iter(char_tiers[cid]))
                    pkey = (cid, only_tier, 0)
                    tier = only_tier
                copies = int(resolved.get("copies") or 1)
                entry = op_pool.setdefault(
                    pkey,
                    {
                        "char_id": cid,
                        "name": resolved["name"],
                        "tier": tier,
                        "bonds": [],
                        "total_copies": _op_catalog.pool_capacity(cid, tier, is_single, player_count, False),
                        "taken_by": {},
                        "in_shop_seats": [],
                    },
                )
                entry["taken_by"][seat] = entry["taken_by"].get(seat, 0) + copies
            for g in (lineups.get(seat) or {}).get("shop_goods") or ():
                if g.get("kind") == "operator" and g.get("char_id"):
                    g_cid = g["char_id"]
                    g_tier = int(g.get("tier") or 0)
                    owner = seat if "_diy" in str(g.get("chess_id") or "") else 0
                    g_key = (g_cid, g_tier, owner)
                    if not owner and g_key not in op_pool and len(char_tiers.get(g_cid, ())) == 1:
                        only_tier = next(iter(char_tiers[g_cid]))
                        g_key = (g_cid, only_tier, 0)
                    if g_key in op_pool and seat not in op_pool[g_key]["in_shop_seats"]:
                        op_pool[g_key]["in_shop_seats"].append(seat)

        operators_out = []
        tier_stats = {t: {"tier": t, "operator_kinds": 0, "total_copies": 0, "taken_copies": 0, "remaining_copies": 0, "equip_kinds": 0} for t in range(1, 7)}
        for (_, _, owner), entry in sorted(op_pool.items(), key=lambda item: (item[0][1], item[0][0], item[0][2])):
            taken_total = sum(entry["taken_by"].values())
            capacity = entry["total_copies"]
            remaining = capacity - taken_total if verified and 0 < capacity and taken_total <= capacity else None
            operators_out.append({
                "char_id": entry["char_id"],
                "name": entry["name"],
                "tier": entry["tier"],
                "bonds": entry["bonds"],
                "total_copies": entry["total_copies"],
                "taken_by": {str(k): v for k, v in sorted(entry["taken_by"].items())},
                "taken_total": taken_total,
                "remaining": remaining,
                **({"personal_seat": owner} if owner else {}),
                "capacity_unverified": remaining is None,
                "in_shop_seats": entry["in_shop_seats"],
            })
            if owner and self_seat is None:
                continue
            ts = tier_stats.get(entry["tier"])
            if ts is not None:
                ts["operator_kinds"] += 1
                ts["total_copies"] += entry["total_copies"]
                ts["taken_copies"] += taken_total
                if remaining is None:
                    ts["capacity_unverified"] = True
                else:
                    ts["remaining_copies"] += remaining

        # 3. Build shop equipment pool and count held equips among ALIVE players
        equip_taken: dict[str, dict[int, int]] = {}
        equip_in_shop: dict[str, list[int]] = {}
        for seat, loadout in self.seat_loadouts.items():
            if seat in self.eliminated:
                continue
            for _inst, ident in (*(loadout.get("equips") or {}).items(), *(loadout.get("traps") or {}).items()):
                tinfo = resolve_trap_identifier(ident)
                if not tinfo or not tinfo.get("trap_id"):
                    continue
                tid = tinfo["trap_id"]
                equip_taken.setdefault(tid, {})
                equip_taken[tid][seat] = equip_taken[tid].get(seat, 0) + int(tinfo.get("copies") or 1)
            for g in (lineups.get(seat) or {}).get("shop_goods") or ():
                if g.get("kind") == "equip" and g.get("trap_id"):
                    lst = equip_in_shop.setdefault(g["trap_id"], [])
                    if seat not in lst:
                        lst.append(seat)

        equips_out = []
        for eq in _op_catalog.SHOP_EQUIPS:
            tid = eq["trap_id"]
            give_bond = eq.get("give_bond_id") or ""
            bond_banned = bool(give_bond and give_bond in banned_bonds)
            if bond_banned:
                continue
            taken_by = equip_taken.get(tid) or {}
            tier = int(eq.get("tier") or 1)
            equips_out.append({
                "trap_id": tid,
                "chess_id": eq["chess_id"],
                "name": eq["name"],
                "tier": tier,
                "item_type": eq.get("item_type") or "EQUIP",
                "give_bond_id": give_bond,
                "taken_by": {str(k): v for k, v in sorted(taken_by.items())},
                "taken_total": sum(taken_by.values()),
                "in_shop_seats": equip_in_shop.get(tid, []),
            })
            ts = tier_stats.get(tier)
            if ts is not None:
                ts["equip_kinds"] += 1

        shop_slots = {str(lv): get_shop_slots(mode_id, lv) for lv in range(1, 7)}
        return {
            "mode_id": mode_id,
            "is_single": is_single,
            "shop_slots": shop_slots,
            "tier_summary": [tier_stats[t] for t in range(1, 7)],
            "operators": operators_out,
            "equips": equips_out,
        }
