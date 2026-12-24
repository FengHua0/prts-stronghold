"""Synthetic events and frames only; no game process, network, or administrator access."""
import io
import json
import struct
import unittest
from contextlib import redirect_stderr, redirect_stdout
from threading import Event
from unittest.mock import patch

from electron.prts_battle_core.analyzer import Analyzer
from electron.prts_battle_core.live import collect_reports
from electron.prts_battle_core.stats import MatchStats
from electron.prts_battle_core.windows_capture import RetiredConnections, Segment, segments


OLD = (('192.0.2.1', 40001), ('192.0.2.2', 8443))
NEW = (('192.0.2.1', 40002), ('192.0.2.2', 8443))
TOKEN = (36 << 16) | 7
TOKEN_TYPE = 'enemy_1137_plasm'


def segment(key, seq, payload=b'', *, syn=False):
    return Segment(0.0, *key, payload, seq, syn, not syn, False, False)


def settle(number, leaks, *, rejoin=False):
    return dict(kind='self_finish', round=number, escaped_count=leaks, from_rejoin=rejoin,
                escaped_ids=tuple(range(1, leaks + 1)), escaped_token_ids=())


def wire_ints(values):
    return struct.pack(f'!H{len(values)}i', len(values), *values)


def settle_frame(number, leaks, *, rejoin=False, tokens=(), instances=None):
    ordinary = range(1, leaks + 1) if instances is None else instances
    body = struct.pack('!BB', number, rejoin) + wire_ints(ordinary) + wire_ints(tokens)
    return frame(311, body + bytes(4))  # Empty action results and character statuses.


def wire_text(value):
    raw = value.encode('utf-8')
    return struct.pack('!H', len(raw)) + raw


def frame(message_id, body):
    return struct.pack('!II', len(body), message_id) + body


def preview_frame(name, number=1):
    return frame(303, struct.pack('!HB', 1, 0) + wire_text(name) + struct.pack('!bBB', 0, 8, number))


def runtime_body(totals):
    return struct.pack('!H', len(totals)) + b''.join(
        struct.pack('!BBBBhBBBBi', seat, 1, 0, 0, 10, 0, 0, 0, 0, damage)
        for seat, damage in totals.items())


def boss_scene_frame(number, state, *, totals=None, records=(), hp=None, groups=None, cooperative=None, costs=None):
    body = struct.pack('!bBBq', 0, state, number, 0) + runtime_body(totals or {}) + bytes(8)
    groups = groups or {}
    body += struct.pack('!H', len(groups))
    for seat, spawns in groups.items():
        body += struct.pack('!BH', seat, len(spawns))
        for action, enemy_id, instances in spawns:
            body += wire_text(enemy_id) + struct.pack('!bi', action, 0) + wire_ints(instances)
    body += (bytes(2) if cooperative is None else struct.pack('!HH', 1, len(cooperative)) +
             b''.join(escaped(*enemy) for enemy in cooperative) + bytes(2))
    body += bytes(2) if hp is None else struct.pack('!HBihHH', 1, 0, hp, 0, 0, 0)
    costs = costs or {}
    body += struct.pack('!H', len(costs)) + b''.join(struct.pack('!Bh', seat, cost) for seat, cost in costs.items())
    body += (struct.pack('!HBH', 1, 1, len(records)) + b''.join(
        wire_text('synthetic_boss') + struct.pack('!BB', 1, record == 15) for record in records)
        if records else bytes(2))
    return frame(302, body + bytes(2))


def boss_rank_frame(damage, seq=1):
    return frame(348, struct.pack('!iiHBHiii', seq, 0, 1, 20, 3, 1, 777, damage))


def boss_ratio_frame(seat=1, tier=7):
    return frame(366, struct.pack('!BhHH', seat, tier, 0, 0))


def uplink_boss_hit_frame(damage, seat=4, attacker=42, source=1, seq=1):
    return frame(341, struct.pack('!iBHB', seq, seat, 1, 3) + wire_ints((damage, attacker, source, seat)))


def escaped(owner, instance, token=False, enemy_id='synthetic_enemy'):
    return struct.pack('!B', owner) + wire_text(enemy_id) + struct.pack('!iBB', instance, token, 0)


def help_frame(number, kills, *, remaining=(), rejoin=False):
    body = struct.pack('!BBH', number, rejoin, len(remaining))
    body += b''.join(escaped(*enemy) for enemy in remaining)
    body += struct.pack('!H', len(kills))
    body += b''.join(struct.pack('!B', killer) + escaped(*enemy) + bytes(5) for killer, *enemy in kills)
    return frame(313, body)


def roster_frame(self_seat, players, *, banned_bonds=(), banned_units=None, scene_round=0, truncate_scene=False):
    body = b''.join(wire_text(value) for value in ('mode_multi_hard', 'synthetic', '', ''))
    body += struct.pack('!iBH', 42, self_seat, len(banned_bonds))
    body += b''.join(wire_text(bond) for bond in banned_bonds)
    body += struct.pack('!H', len(players))
    banned_units = banned_units or {}
    for seat, label in players.items():
        body += struct.pack('!HbHH', 0, seat, 0, 0) + wire_text(label) + bytes(20)
        seat_bans = banned_units.get(seat, ())
        body += struct.pack('!H', len(seat_bans))
        for bond_id, ids in seat_bans:
            body += wire_text(bond_id) + struct.pack(f'!H{len(ids)}h', len(ids), *ids)
    if truncate_scene:
        body += struct.pack('!bBBq', 0, 1, scene_round, 0) + b'\x00'
    else:
        body += struct.pack('!bBBq', 0, 1, scene_round, 0) + bytes(24)
    return frame(300, body)


def phase(number, name='prep', *, seed=None, escaped=None, costs=None):
    event = dict(kind='phase', round=number, phase=name, spawn_preview=(), spawn_groups=(), boss_spawns=(),
                 preparations=(), global_effects=(), boss_plan=None, escaped_players=escaped, last_hp_cost=costs or {},
                 escaped_enemies=(), escaped_details=None, runtime={}, player_status={})
    if seed is not None:
        event.update(stage_seed=seed, stage_id='synthetic', self_uid=1, players={1: 'example'},
                     mode_id='mode_multi_hard', boss_id='', hidden_boss_id='')
    return event


class PreparationTelemetryTests(unittest.TestCase):
    def test_team_options_and_cross_connection_handoff(self):
        def team(options):
            header = bytes(11) + wire_text('mode_multi') + wire_text('') + bytes(2) + wire_text('') + struct.pack('!H', 1)
            player = wire_text('') + wire_text('博士A') + bytes(10) + bytes(1) + wire_text('') + bytes(3) + wire_text('')
            player += struct.pack('!iBBiiBBH', 1, 0, 1, 0, 0, 0, 2, len(options))
            for option, bond, ids in options:
                player += struct.pack('!BH', option, 1) + wire_text(bond) + struct.pack(f'!H{len(ids)}H', len(ids), *ids)
            return frame(802, header + player + bytes(2) + b'ext')
        from electron.prts_battle_core.wire import Message, decode_message
        fallback = team([(1, 'yanShip', [7]), (3, 'swiftShip', [88])])[8:]
        self.assertEqual(['yanShip'], decode_message(Message(802, fallback, 'down'))['banned_bonds'])
        analyzer = Analyzer()
        both = team([(1, 'yanShip', [6]), (2, 'swiftShip', [88, 88])])
        analyzer.accept(segment(OLD[::-1], 1, both), 'down')
        first = analyzer.snapshot()
        self.assertEqual(['swiftShip'], first['battle_config']['banned_bonds'])
        self.assertEqual([88], first['battle_config']['raw_banned_units'][0]['chess_identifiers'])
        self.assertTrue(first['battle_config']['banned_operators'])
        self.assertEqual(0, first['capture']['round'])
        analyzer.accept(segment(OLD[::-1], 1 + len(both), team([])), 'down')
        self.assertEqual(first['battle_config'], analyzer.snapshot()['battle_config'])
        analyzer.accept(segment(NEW[::-1], 1, roster_frame(1, {1:'博士A'}, scene_round=1)), 'down')
        last = analyzer.snapshot()
        self.assertEqual(first['capture']['match'], last['capture']['match'])
        self.assertEqual(first['battle_config']['raw_banned_units'], last['battle_config']['raw_banned_units'])
        self.assertEqual(1, analyzer.match_serial)
        next_seq = 1 + len(both) + len(team([]))
        analyzer.accept(segment(OLD[::-1], next_seq, both), 'down')
        self.assertEqual((2, 0), tuple(analyzer.snapshot()['capture'][k] for k in ('match', 'round')))

    def test_timestamped_ready_pace_with_disconnect_cancel_and_flash(self):
        analyzer = Analyzer()
        seq = 10
        def send(time, message):
            nonlocal seq
            analyzer.accept(Segment(time, *OLD[::-1], message, seq, False, True, False, False), 'down')
            seq += len(message)
        def status(a, b, conn=1):
            rows = [(1, 0, conn, 0, 10, a), (2, 0, 1, 0, 10, b), (3, 1, 1, 0, 0, 2)]
            return frame(310, struct.pack('!H', len(rows)) + b''.join(struct.pack('!BBBBhBBBBi', *row, 0, 0, 0, 0) for row in rows))
        send(0, boss_scene_frame(1, 2))
        send(1, status(2, 3))
        send(10, boss_scene_frame(1, 3))
        send(12, status(2, 3, 2))
        send(15, status(3, 3))
        send(16, status(2, 3))
        send(17, boss_scene_frame(1, 4))
        p = analyzer.snapshot()['prep_pace']
        self.assertEqual(1, p['valid_rounds'])
        self.assertEqual(dict(solo_wait_sec=3, last_ready_count=1, timeout_count=1, cancel_count=1,
                              avg_ready_sec=7, valid_rounds=1), p['seats']['1'])
        self.assertEqual(0, p['seats']['3']['valid_rounds'])
        send(20, boss_scene_frame(2, 3))
        send(20.4, status(3, 2))
        send(20.9, boss_scene_frame(2, 4))
        self.assertEqual(p, analyzer.snapshot()['prep_pace'])
        send(22, boss_scene_frame(3, 3))
        send(24, status(3, 3))
        send(25, boss_scene_frame(3, 4))
        self.assertEqual(1, analyzer.snapshot()['prep_pace']['seats']['2']['last_ready_count'])

    def test_pace_reports_multiple_timeouts_and_excludes_single_survivor(self):
        model = MatchStats()
        model.prep_phase(1, 'prep', 10)
        model.set_player_status(1, {s: dict(hp=5, finished=False, state=2, connection=1) for s in (1, 2)}, timestamp=10)
        model.prep_phase(2, 'prep', 11)
        model.set_player_status(2, {2: dict(hp=0, finished=True, state=2, connection=1)}, timestamp=11)
        model.prep_phase(2, 'self', 15)
        pace = model.pace_snapshot()
        self.assertEqual(1, pace['valid_rounds'])
        self.assertEqual(0, pace['total_solo_wait_sec'])
        for seat in ('1', '2'):
            self.assertEqual((1, 1, 1), tuple(pace['seats'][seat][k] for k in ('valid_rounds', 'timeout_count', 'last_ready_count')))

    def test_shop_reminders_and_deadline_decode(self):
        from electron.prts_battle_core.wire import Message, decode_message
        body = struct.pack('!BhB7B', 2, 24, 2, 3, 7, 0, 0, 0, 4, 0) + bytes(25)
        body += wire_text('aceffect_band_90') + struct.pack('!BBBBBii', 1, 0, 0, 1, 0, -2, 123456)
        model = MatchStats()
        for mid, prefix in [(306, b''), (354, bytes(6)+bytes([1]))]:
            decoded = decode_message(Message(mid, prefix + body, 'down'))
            model.set_shops(decoded['shops'])
            reminder = model.snapshot(self_seat=2)['prep_reminders']
            self.assertEqual((7, 4, -2, 123456), (reminder['coin'], reminder['free_refresh_cnt'],
                             reminder['skill_status']['unlock_cur'], reminder['skill_status']['unlock_tar']))
            self.assertIsNone(model.snapshot()['prep_reminders'])
        scene = bytearray(boss_scene_frame(1, 3)[8:])
        struct.pack_into('!q', scene, 3, 2**36)
        self.assertEqual(2**36, decode_message(Message(302, scene, 'down'))['force_end_ts'])

    def test_stack_frame_ownership_raw_peaks_and_non_boss_step(self):
        from electron.prts_battle_core.wire import Message, decode_message, WireError
        analyzer = Analyzer()
        analyzer.accept(segment(OLD[::-1], 1, boss_scene_frame(1, 3)), 'down')
        conn = analyzer.current[1]
        conn.player = 1
        conn.model.set_shops([dict(seat=2, round=1, pieces={77:88}, raw_bonds=['01000500040102'])])
        raw = struct.pack('!iHHBBHH', 77, 4, 1, 0, 1, 7, 10)
        analyzer.accept(segment(OLD, 1, frame(339, raw)), 'up')
        step = frame(341, struct.pack('!iBHB', 8, 2, 1, 12) + wire_ints([2, 1, 1, 3, 9]))
        analyzer.accept(segment(OLD, 1 + len(frame(339, raw)), step), 'up')
        live = conn.model.snapshot()['lineups'][2]['active_bonds'][0]
        self.assertEqual((2, 10, 9, 19), tuple(live[k] for k in ('count', 'base_stacks', 'temp_stacks', 'stacks')))
        conn.model.set_phase(2, 'prep')
        result = analyzer.snapshot()
        self.assertEqual([], result['bond_stack_curves'])
        curve = result['seat_bond_stacks']['2'][0]
        self.assertEqual([19, 10], [r['total'] for r in curve['series']])
        self.assertEqual([-9, 7, 100], [curve['series'][1]['delta'], curve['generators'][0]['perm_added'], curve['generators'][0]['share_pct']])
        self.assertEqual([curve], conn.model.snapshot()['bond_stack_curves'])
        for payload in (raw[:-1], struct.pack('!iHH', 77, 4, 65) + bytes(390)):
            with self.assertRaises(WireError):
                decode_message(Message(339, payload, 'up'))


class MatchStatsTests(unittest.TestCase):
    def test_pool_mode_capacity_and_astesi_recipe(self):
        from electron.prts_battle_core import operator_catalog as catalog
        rows = {v['char_id']: v for v in catalog.CHESS_BY_IDENTIFIER.values() if v.get('char_id') and not v['is_golden']}
        self.assertEqual(2, catalog.resolve_chess_identifier(231)['copies'])
        for mode, info in catalog.MODES_BY_ID.items():
            for count in ([1] if info['is_single'] else [2, 3, 4]):
                with self.subTest(mode=mode, count=count):
                    stats = MatchStats()
                    stats.battle_config = {'mode_id': mode}
                    stats.set_players({s: '' for s in range(1, count+1)})
                    slots = [dict(row, bonds=(), is_banned=False) for row in rows.values()]
                    stats.set_roster_squads({1: slots})
                    stats.set_shops([{'seat': 1, 'round': 1, 'shop_level': 2, 'pieces': {12: 231}, 'positions': {},
                                      'equips': {}, 'traps': {}, 'shop': []}])
                    pool = stats.snapshot(self_seat=1)['deck_pool']
                    self.assertEqual(count == 1, pool['is_single'])
                    ops = {op['char_id']: op for op in pool['operators']}
                    self.assertEqual(2, ops['char_274_astesi']['taken_total'])
                    self.assertEqual(4 if count == 1 else 8, ops['char_249_mlyss']['total_copies'])
                    self.assertEqual(set(range(1, 7)), {op['tier'] for op in ops.values()})
                    for cid, op in ops.items():
                        if cid != 'char_249_mlyss':
                            self.assertEqual([0, 12, 14, 18, 16, 8, 5][op['tier']] * (1 if count == 1 else 2), op['total_copies'])

    def test_diy_personal_pools_are_seat_scoped_and_overflow_is_unknown(self):
        stats = MatchStats()
        stats.battle_config = {'mode_id': 'mode_multi_normal'}
        stats.set_roster_squads({
            seat: [{'chess_id': 'chess_char_5_diy1_a', 'char_id': 'char_2027_wang'},
                   {'chess_id': 'chess_char_6_diy4_a', 'char_id': 'char_4055_bgsnow' if seat == 1 else 'char_1035_wisdel'},
                   {'chess_id': 'chess_char_5_01_a', 'char_id': 'char_ordinary'}]
            for seat in (1, 2)
        })
        stats.set_shops([{'seat': s, 'round': 5, 'shop_level': 6, 'pieces': pieces,
                          'positions': {}, 'equips': {}, 'traps': {}, 'shop': [{'slot': 0, 'price': 5, 'chess_id': 288}]}
                         for s, pieces in [(1, {1: 300, 2: 309, 3: 309}), (2, {4: 288, 5: 297})]])
        for seat, copies, name in [(1, 3, 'char_4055_bgsnow'), (2, 1, 'char_1035_wisdel')]:
            pool = stats.snapshot(self_seat=seat)['deck_pool']
            ops = {op['char_id']: op for op in pool['operators']}
            self.assertEqual({'char_2027_wang', name, 'char_ordinary'}, set(ops))
            self.assertEqual(seat, ops['char_2027_wang']['personal_seat'])
            self.assertNotIn('personal_seat', ops['char_ordinary'])
            self.assertEqual({str(seat): copies}, ops['char_2027_wang']['taken_by'])
            self.assertEqual([seat], ops['char_2027_wang']['in_shop_seats'])
            self.assertEqual(24, pool['tier_summary'][4]['total_copies'])
            self.assertEqual(5, pool['tier_summary'][5]['total_copies'])
            self.assertEqual(None if seat == 1 else 4, ops[name]['remaining'])
            self.assertEqual(seat == 1, ops[name]['capacity_unverified'])
            self.assertEqual(6 if seat == 1 else 1, pool['tier_summary'][5]['taken_copies'])
        archive_pool = stats.snapshot()['deck_pool']
        archived = archive_pool['operators']
        self.assertEqual({1: {'1': 3}, 2: {'2': 1}}, {
            op['personal_seat']: op['taken_by'] for op in archived if op['char_id'] == 'char_2027_wang'
        })
        self.assertEqual([(16, 16, 0, 1), (0, 0, 0, 0)], [
            (row['total_copies'], row['remaining_copies'], row['taken_copies'], row['operator_kinds'])
            for row in archive_pool['tier_summary'][4:]
        ])

    def test_full_legacy_pool_catalog_as_bundled_and_hot_override(self):
        from electron.prts_battle_core import operator_catalog as catalog
        bundled = catalog._load_catalog()
        legacy = dict(bundled)
        legacy.pop('operator_pool_copies')
        legacy.pop('pool_copies_by_player_count')
        legacy['pool_copies_by_tier'] = {'1': 12, '2': 14, '3': 18, '4': 16, '5': 8, '6': 5}
        try:
            for base, override in ((bundled, legacy), (legacy, None)):
                catalog._apply_catalog_data(base, override)
                self.assertEqual([12, 14, 18, 16, 8, 5], [catalog.pool_capacity('', t, True, 1, False) for t in range(1, 7)])
                self.assertEqual([24, 28, 36, 32, 16, 10], [catalog.pool_capacity('', t, False, 4, False) for t in range(1, 7)])
                self.assertEqual([0, 0, 0, 0, 8, 5], [catalog.pool_capacity('', t, False, 2, True) for t in range(1, 7)])
                self.assertEqual([4, 8], [catalog.pool_capacity('char_249_mlyss', 6, solo, 1 if solo else 4, False)
                                          for solo in (True, False)])
            custom = {**bundled, 'pool_copies_by_tier': {'multi': {'2': 35}, 'diy_personal': {'5': 9}}}
            catalog._apply_catalog_data(custom, legacy)
            self.assertEqual(35, catalog.pool_capacity('', 2, False, 4, False))
            self.assertEqual(9, catalog.pool_capacity('', 5, False, 4, True))
        finally:
            catalog._apply_catalog_data(bundled)

    def test_pool_requires_an_exact_verified_mode_and_preserves_fields_on_reload(self):
        from electron.prts_battle_core import operator_catalog as catalog
        bundled = catalog._load_catalog()
        try:
            catalog._apply_catalog_data(bundled, {'modes': {
                'mode_single_1': {'name': '改名'}, 'mode_multi_hard': {'name': '改名'},
                'partial': {'name': '未核'}, 'invalid': {'is_single': 1},
                'unverified': {'is_single': False, 'capacity_unverified': True},
                'disabled': {'is_single': True, 'capacity_verified': False},
            }})
            stats = MatchStats()
            stats.set_players({1: '', 2: ''})
            stats.set_roster_squads({1: [{'chess_id': 'chess_char_2_18_a', 'char_id': 'char_274_astesi'}]})
            for mode in ('mode_single_1', 'mode_multi_hard', '', 'mode_multi_future', 'mode_single_99',
                         'mode_training_99', 'unknown', 'partial', 'invalid', 'unverified', 'disabled'):
                with self.subTest(mode=mode):
                    stats.battle_config = {'mode_id': mode}
                    pool = stats.snapshot(self_seat=1)['deck_pool']
                    expected = {'mode_single_1': 14, 'mode_multi_hard': 28}.get(mode)
                    self.assertEqual(expected, pool['operators'][0]['remaining'])
                    self.assertEqual(expected is None, pool['operators'][0]['capacity_unverified'])
                    if expected is not None:
                        self.assertEqual('改名', catalog.MODES_BY_ID[mode]['name'])
                        self.assertEqual(bundled['modes'][mode]['is_single'], pool['is_single'])
        finally:
            catalog._apply_catalog_data(bundled)

    def test_pool_hot_override_legacy_and_player_count(self):
        from electron.prts_battle_core import operator_catalog as catalog
        bundled = catalog._CATALOG
        try:
            catalog._apply_catalog_data(bundled, {'pool_copies_by_tier': {'2': 17, '5': 11}})
            self.assertEqual(34, catalog.pool_capacity('', 2, False, 4, False))
            self.assertEqual(17, catalog.pool_capacity('', 2, True, 1, False))
            self.assertEqual(0, catalog.pool_capacity('', 2, False, 4, True))
            self.assertEqual(11, catalog.pool_capacity('', 5, False, 4, True))
            self.assertEqual(22, catalog.pool_capacity('', 5, False, 4, False))
            catalog._apply_catalog_data(bundled, {'pool_copies_by_tier': {'single': {'5': 11}}})
            self.assertEqual(11, catalog.pool_capacity('', 5, True, 1, False))
            self.assertEqual(16, catalog.pool_capacity('', 5, False, 4, False))
            self.assertEqual(8, catalog.pool_capacity('', 5, False, 4, True))
            catalog._apply_catalog_data(bundled, {'pool_copies_by_player_count': {'3': {'2': 21}},
                                                   'modes': {'mode_multi_hard': {'is_single': False, 'capacity_verified': False}}})
            self.assertEqual(21, catalog.pool_capacity('', 2, False, 3, False))
            self.assertEqual(28, catalog.pool_capacity('', 2, False, 2, False))
            stats = MatchStats()
            stats.battle_config = {'mode_id': 'mode_multi_hard'}
            stats.set_roster_squads({1: [{'chess_id': 'chess_char_2_18_a', 'char_id': 'char_274_astesi'}]})
            self.assertIsNone(stats.snapshot(self_seat=1)['deck_pool']['operators'][0]['remaining'])
        finally:
            catalog._apply_catalog_data(bundled)

    def test_active_layers_follow_seat_component_and_full_board_corrections(self):
        model = MatchStats()
        model.set_phase(4, 'self')
        for seat, base in enumerate([6, 10, 7, 8], 1):
            rows = [struct.pack('>BHHBB', 1, base, 0, 13, 3 if seat == 4 else 2).hex()]
            if seat == 3:
                rows += ['01000a00000b02', '01000200000e02', '00000400001201']
            model.set_shops([dict(seat=seat, round=4, raw_bonds=rows)])
        before = model.snapshot()
        def layers(result):
            return [result['lineups'][s]['active_bonds'][0]['stacks'] for s in range(1, 5)]
        actions = [(12, (s, 13, 1, 2, 2)) for s in range(1, 5)]
        model.add_step(4, 8, actions)
        model.add_step(4, 8, actions, uplink=True)
        model.record_stack_steps(4, [(12, (3, 18, 0, 2, 6)), (12, (3, 13, 3, 2, 20)), (12, (3, 13, 1, 1, 1))])
        after = model.snapshot()
        self.assertEqual([6, 10, 7, 8], layers(before))
        self.assertEqual([8, 12, 9, 10], layers(after))
        self.assertEqual([(2, 9), (2, 10), (2, 2), (1, 4)],
                         [(b['count'], b['stacks']) for b in after['lineups'][3]['active_bonds']])
        model.set_scene_bonds(4, {1: ['01000300000d02']})
        model.add_step(4, 8, actions)
        self.assertEqual([3, 12, 9, 10], layers(model.snapshot()))
        model.update_board_status(4, 2, {101: 2}, {}, [])
        model.set_shops([dict(seat=2, round=4, raw_bonds=[])])
        self.assertEqual(12, layers(model.snapshot())[1])
        model.update_board_status(4, 2, {}, {}, [])
        model.set_phase(5, 'prep')
        model.record_stack_steps(4, [(12, (3, 13, 1, 9, 11))])
        model.record_stack_steps(5, [(12, (3, 13, 0, 2, 20))])
        end = model.snapshot()
        self.assertEqual([], end['lineups'][2]['active_bonds'])
        # The serialized seat remains a dated R4 observation; consumers expire temporary layers at R5.
        self.assertEqual(4, end['lineups'][3]['round'])
        self.assertEqual(9, end['lineups'][3]['active_bonds'][0]['stacks'])
        self.assertEqual(9, end['round_lineups']['4']['3']['active_bonds'][0]['stacks'])

    def test_current_bond_people_and_stacks_are_separate_snapshots(self):
        model = MatchStats()
        model.set_shops([dict(seat=1, round=2, raw_bonds=[
            '01001e00000603', '00000400020601', '00000400001201', '00000800000100'])])
        rows = model.snapshot()['lineups'][1]['active_bonds']
        self.assertEqual([(b['bond_id'], b['count'], b['stacks'], b['active']) for b in rows],
                         [('siracusaShip', 1, 6, False), ('investShip', 1, 4, False), ('yanShip', 0, 8, False)])
        model.update_board_status(2, 1, {}, {}, [])
        model.set_scene_bonds(1, {1: ['01001e00000603']})
        self.assertEqual(model.snapshot()['lineups'][1]['active_bonds'], [])
        model.update_board_status(2, 1, {}, {}, ['00000400001201', '00000000001200'])
        self.assertEqual(model.snapshot()['lineups'][1]['active_bonds'], [])

    def test_prep_trace_normalization_dedup_and_relative_time(self):
        model = MatchStats()
        shop = dict(seat=2, round=5, shop_level=4, coin=12, free_refresh_cnt=1, refresh_seq=3,
                    skill_id='', skill_status=dict(is_active=True, cost=0, used_count=0,
                                                   limited_count=1, available_round=2),
                    shop=[dict(slot=1, price=2, chess_id=102, frozen=1),
                          dict(slot=0, price=3, chess_id=1042, frozen=0)],
                    pieces={101: 2005}, piece_equips={101: [301]}, positions={101: 65537},
                    pos_meta={101: (1, 0)}, equips={305: 4012}, traps={300: 4000},
                    raw_bonds=['01000c00020600', '00000000000302'])
        model.set_shops([shop])
        self.assertFalse(model.record_prep_trace(1, 0))
        self.assertTrue(model.record_prep_trace(2, 0))
        self.assertEqual(dict(s=1, r=5, t=0, lv=4, c=12, fr=1, rq=3, gt=0, sr=0,
                              sk=[1, 0, 0, 1, 2], sh=[[0, 3, 1042, 0], [1, 2, 102, 1]],
                              p=[[101, 2005, 65537, 1, 0, [301]]], eq=[[300, 4000], [305, 4012]],
                              bd=[[6, 12, 2]]), model.prep_trace[0])
        self.assertFalse(model.record_prep_trace(2, 1))
        model.set_shops([dict(shop, equips=shop['traps'], traps=shop['equips'])])
        self.assertTrue(model.record_prep_trace(2, 1.5))
        model.update_board_status(5, 2, {}, {}, [])
        self.assertTrue(model.record_prep_trace(2, 1))
        self.assertEqual([0, 1500, 1500], [frame['t'] for frame in model.prep_trace])
        self.assertNotIn('prep_trace', model.snapshot(include_prep_trace=False))
        self.assertEqual(model.prep_trace, model.snapshot()['prep_trace'])

    def test_prep_trace_reconnect_capacity(self):
        model, incoming = MatchStats(), MatchStats()
        for i in range(799):
            model.set_shops([dict(seat=1, round=1, refresh_seq=i)])
            model.record_prep_trace(1, i)
        for i in range(2):
            incoming.set_shops([dict(seat=1, round=2, refresh_seq=i)])
            incoming.record_prep_trace(1, 799 + i)
        model.merge_reconnect(incoming)
        self.assertEqual((800, 799000), (model.prep_trace[-1]['s'], model.prep_trace[-1]['t']))
        self.assertEqual(800, len(model.prep_trace))
        self.assertTrue(model.snapshot()['prep_trace_truncated'])

    def test_prep_trace_purchase_and_board_require_local_preparation(self):
        from electron.prts_battle_core.analyzer import Connection
        analyzer, conn = Analyzer(), Connection(1)
        shop = dict(seat=2, round=4, refresh_seq=2)
        purchase = dict(kind='shop_purchase_result', preparation=(2, 24, 4), shops=[shop])
        analyzer._apply(conn, purchase, 0)
        self.assertEqual(1, len(conn.model.prep_trace))
        board = dict(kind='board_position', seat=1, positions={101: 2}, pos_meta={}, raw_bonds=[])
        analyzer._apply(conn, board, 1)
        self.assertEqual(1, len(conn.model.prep_trace))
        analyzer._apply(conn, dict(board, seat=2), 2)
        self.assertEqual(2, len(conn.model.prep_trace))
        conn.last_phase, conn.provisional_phase = (4, 'self'), None
        analyzer._apply(conn, dict(purchase, shops=[dict(shop, refresh_seq=3)]), 3)
        self.assertEqual(2, len(conn.model.prep_trace))

    def test_zero_refresh_does_not_erase_positive_hp_cost_across_updates_or_reconnects(self):
        report = MatchStats()
        report.set_hp_costs(7, {1: 10})
        report.set_help_skipped(7, {1: 10})
        report.set_hp_costs(7, {1: 0, 2: 0})
        self.assertEqual(report.snapshot()['rounds'][7]['hp_costs'], {1: 10, 2: 0})

        rejoined = MatchStats()
        rejoined.set_hp_costs(7, {1: 0, 2: 4})
        report.merge_reconnect(rejoined)
        self.assertEqual(report.snapshot()['rounds'][7]['hp_costs'], {1: 10, 2: 4})

        earlier = MatchStats()
        earlier.set_hp_costs(7, {1: 15})
        refreshed = MatchStats()
        refreshed.set_hp_costs(7, {1: 0})
        refreshed.merge_reconnect(earlier)
        self.assertEqual(refreshed.snapshot()['rounds'][7]['hp_costs'], {1: 15})

    def test_boss_round_basis_survives_reconnect_and_promotes_to_confirmed(self):
        inferred = MatchStats()
        inferred.set_boss_totals(14, {1: 500}, inferred=True)
        confirmed = MatchStats()
        confirmed.set_boss_totals(14, {1: 500})

        inferred.merge_reconnect(confirmed)
        self.assertEqual(inferred.snapshot()['rounds'][14]['boss_round_basis'], 'confirmed')
        stale = MatchStats()
        stale.set_boss_totals(14, {1: 500}, inferred=True)
        confirmed.merge_reconnect(stale)
        self.assertEqual(confirmed.snapshot()['rounds'][14]['boss_round_basis'], 'confirmed')

    def test_merge_reconnect_upgrades_boss_official_ratios_and_replays_uplink_without_double_count(self):
        primary = MatchStats()
        primary.set_players({1: 'Alpha', 2: 'Bravo', 3: 'Charlie', 4: 'Delta'})
        primary.set_phase(14, 'boss')
        primary.set_boss_ratio(14, 1, 0.2)
        primary.add_step(14, 1, ((20, (1, 4, 1_000_000)),), uplink=False)
        primary.add_step(14, 1, ((3, (500_000, 10, 1, 2)),), uplink=True, uid=2)
        primary.add_step(14, 2, ((3, (600_000, 10, 1, 2)),), uplink=True, uid=2)

        reconnected = MatchStats()
        reconnected.set_players({1: 'Alpha', 2: 'Bravo', 3: 'Charlie', 4: 'Delta'})
        reconnected.set_phase(14, 'boss')
        reconnected.set_boss_ratio(14, 1, 0.5)
        reconnected.set_boss_ratio(14, 2, 0.2)
        reconnected.add_step(14, 3, ((20, (1, 4, 2_800_000, 4, 266, 4_100_000)),), uplink=False)
        # Replays seq=2 (duplicate) + adds new seq=3 & seq=4
        reconnected.add_step(14, 2, ((3, (600_000, 10, 1, 2)),), uplink=True, uid=2)
        reconnected.add_step(14, 3, ((3, (900_000, 10, 1, 2)),), uplink=True, uid=2)
        reconnected.add_step(14, 4, ((3, (750_000, 20, 0, 3)),), uplink=True, uid=3)

        primary.merge_reconnect(reconnected)
        snap = primary.snapshot()['rounds'][14]
        self.assertEqual(snap['boss_ratios'], {1: 0.5, 2: 0.2})
        self.assertEqual([(r['player'], r['damage']) for r in snap['boss_official']], [(1, 2_800_000), (4, 4_100_000)])
        self.assertEqual(snap['boss_uplink'], {2: 2_000_000, 3: 750_000})

        # Merging a stale reconnect must NOT downgrade ratios/official or double-count uplink
        stale = MatchStats()
        stale.set_phase(14, 'boss')
        stale.set_boss_ratio(14, 1, 0.2)
        stale.add_step(14, 1, ((20, (1, 4, 500_000)),), uplink=False)
        stale.add_step(14, 3, ((3, (900_000, 10, 1, 2)),), uplink=True, uid=2)
        primary.merge_reconnect(stale)
        snap_after_stale = primary.snapshot()['rounds'][14]
        self.assertEqual(snap_after_stale['boss_ratios'], {1: 0.5, 2: 0.2})
        self.assertEqual([(r['player'], r['damage']) for r in snap_after_stale['boss_official']], [(1, 2_800_000), (4, 4_100_000)])
        self.assertEqual(snap_after_stale['boss_uplink'], {2: 2_000_000, 3: 750_000})

        # Reconnect with reset sequence number (seq=1) but higher total damage upgrades boss_official
        higher_reset = MatchStats()
        higher_reset.set_phase(14, 'boss')
        higher_reset.add_step(14, 1, ((20, (1, 4, 4_000_000, 4, 266, 5_000_000)),), uplink=False)
        primary.merge_reconnect(higher_reset)
        snap_higher = primary.snapshot()['rounds'][14]
        self.assertEqual([(r['player'], r['damage']) for r in snap_higher['boss_official']], [(1, 4_000_000), (4, 5_000_000)])

        # Merging into a round with empty boss_uplink copies incoming uplink and seen keys cleanly
        empty_uplink = MatchStats()
        empty_uplink.set_phase(14, 'boss')
        empty_uplink.merge_reconnect(reconnected)
        empty_uplink.merge_reconnect(reconnected)
        self.assertEqual(empty_uplink.snapshot()['rounds'][14]['boss_uplink'], {2: 1_500_000, 3: 750_000})

    def test_resolve_boss_attacker_env_trap_and_round_scoped_loadout(self):
        stats = MatchStats()
        stats.set_players({1: 'Alpha', 2: 'Bravo', 3: 'Charlie'})
        # R14 board: seat 2 inst 501 is 黑键 (#4), trap inst 801 is 维式重锤 (#313)
        stats.set_shops([
            {'seat': 2, 'round': 14, 'shop_level': 6, 'pieces': {501: 4}, 'traps': {801: 313}, 'positions': {501: 1}},
        ])
        # R15 board overwrites seat 2 inst 501 with 车尔尼 (#2)
        stats.set_shops([
            {'seat': 2, 'round': 15, 'shop_level': 6, 'pieces': {501: 2}, 'traps': {}, 'positions': {501: 1}},
        ])
        stats.set_phase(14, 'boss')
        stats.add_step(14, 1, (
            (3, (180_000, -1, 3, 2)),
            (3, (420_000, 801, 2, 2)),
            (3, (310_000, 313, 2, 3)),
            (3, (950_000, 501, 1, 2)),
        ), uplink=True, uid=2)
        stats.set_phase(15, 'boss')
        stats.add_step(15, 1, (
            (3, (640_000, 501, 1, 2)),
        ), uplink=True, uid=2)

        snap = stats.snapshot()
        r14_rows = {(r['player'], r['attacker'], r['source']): r for r in snap['rounds'][14]['boss_uplink_rows']}
        self.assertEqual(r14_rows[(2, -1, 3)]['char_id'], '__env__')
        self.assertEqual(r14_rows[(2, -1, 3)]['operator_name'], '非单卡/同步伤害')
        self.assertEqual(r14_rows[(2, 801, 2)]['operator_name'], '维式重锤')
        self.assertTrue(r14_rows[(2, 801, 2)]['char_id'])
        self.assertEqual(r14_rows[(3, 313, 2)]['operator_name'], '维式重锤')
        self.assertEqual(r14_rows[(2, 501, 1)]['char_id'], 'char_4046_ebnhlz')
        self.assertEqual(r14_rows[(2, 501, 1)]['operator_name'], '黑键')

        r15_rows = {(r['player'], r['attacker'], r['source']): r for r in snap['rounds'][15]['boss_uplink_rows']}
        self.assertEqual(r15_rows[(2, 501, 1)]['char_id'], 'char_4047_pianst')
        self.assertEqual(r15_rows[(2, 501, 1)]['operator_name'], '车尔尼')

class AnalyzerTests(unittest.TestCase):
    def setUp(self):
        self.analyzer = Analyzer()
        self.analyzer.accept(segment(OLD, 1, syn=True), 'up')
        self.analyzer.accept(segment(NEW, 1, syn=True), 'up')

    def event(self, key, event, message_id):
        self.analyzer._record_event(self.analyzer.connections[key], key, message_id, event)

    def test_banned_bonds_locked_within_same_match_and_reset_on_new_match(self):
        cases = (
            (20, 1, ('bond_flame', 'bond_precise', 'bond_flame'), ['bond_flame', 'bond_precise']),
            (20, 2, ('bond_precise', 'bond_sargon'), ['bond_flame', 'bond_precise']),
            (21, 1, ('bond_victoria',), ['bond_victoria']),
        )
        for seed, number, bonds, expected in cases:
            with self.subTest(seed=seed, round=number):
                self.event(OLD, {**phase(number, seed=seed), 'banned_bonds': bonds}, 300)
                self.assertEqual(self.analyzer.snapshot()['battle_config']['banned_bonds'], expected)

    def test_new_match_promotes_buffered_result_after_old_socket_disappears(self):
        self.event(OLD, phase(4, seed=20), 300)
        self.event(OLD, settle(3, 2), 311)
        self.event(NEW, settle(1, 0), 311)
        before = self.analyzer.snapshot()
        self.assertEqual(self.analyzer.current[0], OLD)
        self.assertEqual(before['rounds'][3]['self_leaks'], 2)

        self.analyzer.retire_connections([OLD])
        after = self.analyzer.snapshot()
        self.assertEqual(self.analyzer.current[0], NEW)
        self.assertNotEqual(after['capture']['match'], before['capture']['match'])
        self.assertEqual(after['capture']['round'], 0)
        self.assertEqual(set(after['rounds']), {1})
        self.assertEqual(after['rounds'][1]['unassigned_self_leaks'], 0)

    def test_explicit_loading_on_same_connection_clears_old_rounds(self):
        self.event(OLD, phase(4, seed=20), 300)
        self.event(OLD, settle(4, 3), 311)
        first = self.analyzer.snapshot()['capture']['match']
        self.event(OLD, phase(0, 'loading'), 302)
        blank = self.analyzer.snapshot()
        self.assertEqual(blank['rounds'], {})
        self.assertIsNone(blank['capture']['self'])
        self.event(OLD, settle(1, 1), 311)
        second = self.analyzer.snapshot()
        self.assertNotEqual(second['capture']['match'], first)
        self.assertEqual(set(second['rounds']), {1})
        self.assertEqual(second['rounds'][1]['self_leaks'], 1)

    def test_different_full_scene_fingerprint_resets_same_connection(self):
        self.event(OLD, phase(4, seed=20), 300)
        self.event(OLD, settle(4, 3), 311)
        first = self.analyzer.snapshot()['capture']['match']
        self.event(OLD, phase(0, 'loading', seed=21), 300)
        second = self.analyzer.snapshot()
        self.assertNotEqual(second['capture']['match'], first)
        self.assertEqual(second['rounds'], {})
        self.assertEqual(second['capture']['round'], 0)

    def test_same_fingerprint_reconnect_keeps_history_and_new_local_result(self):
        self.event(OLD, phase(4, seed=20), 300)
        self.event(OLD, settle(4, 3), 311)
        first = self.analyzer.snapshot()['capture']['match']
        self.analyzer.retire_connections([OLD])
        self.event(NEW, settle(5, 0), 311)
        self.event(NEW, phase(5, seed=20), 300)
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['match'], first)
        self.assertEqual(set(report['rounds']), {4, 5})
        self.assertEqual([report['rounds'][n]['self_leaks'] for n in (4, 5)], [3, 0])

    def test_known_match_keeps_upcoming_forecast_when_the_next_scene_is_missing(self):
        self.event(OLD, phase(3, seed=20), 300)
        self.analyzer.accept(segment(OLD, 2, preview_frame('round_four_preview', number=4)), 'up')
        plan = self.analyzer.snapshot()['spawn_plan']
        self.assertEqual([(row['round'], row['enemy_id'], row['seen_round']) for row in plan],
                         [(4, 'round_four_preview', 3)])
        self.assertEqual(self.analyzer.snapshot()['capture']['round'], 3)

    def test_forecast_after_loading_is_kept_without_confirming_round(self):
        self.event(OLD, phase(3, seed=20), 300)
        self.event(OLD, phase(0, 'loading'), 302)
        self.analyzer.accept(segment(OLD, 2, preview_frame('round_four_preview', number=4)), 'up')
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['round'], 0)
        self.assertEqual([(row['round'], row['enemy_id']) for row in report['spawn_plan']],
                         [(4, 'round_four_preview')])

    def test_new_fingerprint_discards_provisional_rounds_after_its_confirmed_round(self):
        self.event(OLD, phase(4, seed=20), 300)
        self.event(NEW, settle(4, 2, rejoin=True), 311)
        self.event(NEW, phase(1, seed=21), 300)
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['round'], 1)
        self.assertEqual(set(report['rounds']), {1})

    def test_old_round_or_rejoin_without_boundary_does_not_start_a_match(self):
        self.event(OLD, settle(3, 1), 311)
        first = self.analyzer.snapshot()['capture']['match']
        self.event(OLD, settle(1, 4, rejoin=True), 311)
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['match'], first)
        self.assertEqual(set(report['rounds']), {3})

    def test_forward_rejoin_settlement_keeps_missing_mid_match_round(self):
        self.event(OLD, settle(3, 0), 311)
        self.event(OLD, settle(4, 2, rejoin=True), 311)
        self.event(OLD, settle(2, 5, rejoin=True), 311)
        self.event(OLD, settle(5, 3), 311)
        report = self.analyzer.snapshot()
        self.assertEqual(set(report['rounds']), {3, 4, 5})
        self.assertEqual([report['rounds'][n]['self_leaks'] for n in (3, 4, 5)], [0, 2, 3])

    def test_preparation_confirms_round_but_does_not_fabricate_phase(self):
        self.event(OLD, phase(1, seed=20), 300)
        self.event(OLD, dict(kind='preparation', preparation=(1, 22, 3, (), ())), 306)
        self.event(OLD, dict(kind='preparation', preparation=(1, 16, 2, (), ())), 306)
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['round'], 3)
        self.assertEqual(report['rounds'][3]['phase'], 'other')
        self.assertNotIn(2, report['rounds'])
        self.assertEqual(report['hp'][1], 22)

    def test_confirmed_boss_end_during_reconnect_preserves_the_same_match(self):
        self.event(OLD, phase(14, 'boss', seed=1), 300)
        active = self.analyzer.snapshot()['capture']['match']
        self.analyzer.retire_connections({OLD})
        self.event(NEW, {**phase(14, 'end'), 'runtime': {1: 12000}, 'boss_record_rounds': (14,)}, 302)
        self.event(NEW, phase(15, 'prep', seed=1), 300)
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['match'], active)
        self.assertEqual(report['rounds'][14]['phase'], 'end')
        self.assertEqual(report['rounds'][14]['boss_damage'], {1: 12000})
        self.assertEqual(report['rounds'][15]['boss_damage'], {})
        self.event(NEW, phase(1, 'prep', seed=2), 300)
        self.assertNotIn(14, self.analyzer.snapshot()['rounds'])

    def test_round_zero_end_phase_keeps_capture_phase_end(self):
        self.event(OLD, phase(14, 'boss'), 302)
        self.event(OLD, phase(0, 'end'), 302)
        snap = self.analyzer.snapshot()
        self.assertEqual(snap['capture']['phase'], 'end')

    def test_local_result_and_cooperative_result_keep_distinct_counts(self):
        self.event(OLD, phase(2, 'settle', seed=20, escaped=()), 300)
        self.event(OLD, settle(2, 3), 311)
        row = self.analyzer.snapshot()['rounds'][2]
        self.assertEqual(row['leaks'][1], 0)
        self.assertEqual(row['self_leaks'], 3)

    def test_token_resolves_on_both_sides_of_a_mixed_assist_settlement(self):
        local = settle_frame(6, 1, tokens=(TOKEN,))
        support = help_frame(6, [(4, 2, 1, False), (4, 2, TOKEN, True, '')])
        sparse = help_frame(6, [(4, 2, 1, False, '')])
        self.analyzer.accept(segment(OLD, 2, local + support + sparse * 2), 'up')
        report = self.analyzer.snapshot()
        row = report['rounds'][6]
        self.assertEqual(self.analyzer.parse_errors, 0)
        self.assertEqual(report['capture']['self'], 2)
        self.assertEqual(row['self_leaks'], 2)
        self.assertEqual(row['assist_pairs'], [{'killer': 4, 'owner': 2, 'count': 2}])
        expected = {TOKEN_TYPE: 1, 'synthetic_enemy': 1}
        self.assertEqual({enemy['id']: enemy['count'] for enemy in row['self_leak_enemies']}, expected)
        self.assertEqual({enemy['id']: enemy['count'] for enemy in row['assist_enemies']}, expected)
        self.assertEqual(row['self_leak_enemies'][0]['name'], '\u7578\u53d8\u8d58\u751f\u7269')

    def test_token_catalog_works_without_a_seat_and_only_for_flagged_tokens(self):
        unknown = (655 << 16) | 7
        self.analyzer.accept(segment(OLD, 2, settle_frame(4, 1, instances=(TOKEN,), tokens=(TOKEN, unknown))), 'up')
        report = self.analyzer.snapshot()
        row = report['rounds'][4]
        self.assertIsNone(report['capture']['self'])
        self.assertEqual(row['self_leaks'], 3)
        self.assertEqual(row['assists_status'], 'unknown')
        self.assertEqual([(enemy['id'], enemy['count']) for enemy in row['self_leak_enemies']], [(TOKEN_TYPE, 1)])

    def test_all_eight_leaks_get_types_from_late_actual_spawns_without_help(self):
        self.analyzer.accept(segment(OLD, 2, settle_frame(8, 8)), 'up')
        self.assertEqual(self.analyzer.snapshot()['rounds'][8]['self_leak_enemies'], [])
        first = boss_scene_frame(8, 4, groups={2: [(0, 'synthetic_a', range(1, 5))]})
        sparse = boss_scene_frame(8, 7, groups={2: [(1, 'synthetic_b', range(5, 9))]}, costs={2: 8})
        self.analyzer.accept(segment(OLD[::-1], 42, first + sparse), 'down')
        report = self.analyzer.snapshot()
        row = report['rounds'][8]
        self.assertEqual(self.analyzer.parse_errors, 0)
        self.assertEqual(report['capture']['self'], 2)
        self.assertEqual(row['self_leaks'], 8)
        self.assertEqual(row['assists_status'], 'skipped')
        self.assertEqual(row['assist_pairs'], [])
        expected = {'synthetic_a': 4, 'synthetic_b': 4}
        self.assertEqual({enemy['id']: enemy['count'] for enemy in row['self_leak_enemies']}, expected)
        self.assertEqual({enemy['id']: enemy['leaked'] for wave in row['wave_power']['rows']
                          for enemy in wave['enemies'] if enemy['leaked']}, expected)

    def test_late_same_round_escape_detail_names_a_blank_assist_and_wave(self):
        self.event(OLD, phase(6, seed=20), 300)
        packets = settle_frame(6, 1) + help_frame(6, [(4, 1, 1, False, '')])
        blank = boss_scene_frame(6, 5, cooperative=[(1, 1, False, '')])
        self.analyzer.accept(segment(OLD[::-1], 42, blank), 'down')
        self.analyzer.accept(segment(OLD, 2, packets), 'up')
        self.assertEqual(self.analyzer.snapshot()['rounds'][6]['assist_enemies'], [])
        typed = boss_scene_frame(6, 5, cooperative=[(1, 1, False, 'synthetic_late')])
        self.analyzer.accept(segment(OLD[::-1], 42 + len(blank), typed + blank), 'down')
        self.analyzer.accept(segment(OLD, 2 + len(packets), settle_frame(7, 1)), 'up')
        row = self.analyzer.snapshot()['rounds'][6]
        self.assertEqual(row['self_leak_enemies'][0]['id'], 'synthetic_late')
        self.assertEqual(row['assist_enemies'][0]['id'], 'synthetic_late')
        self.assertEqual(row['wave_power']['rows'][0]['enemies'][0]['id'], 'synthetic_late')
        self.assertEqual(self.analyzer.snapshot()['rounds'][7]['self_leak_enemies'], [])

    def test_conflicting_types_retain_count_and_do_not_use_the_token_default(self):
        local = settle_frame(6, 0, tokens=(TOKEN,))
        first = help_frame(6, [(4, 2, TOKEN, True, 'synthetic_first')])
        changed = help_frame(6, [(4, 2, TOKEN, True, 'synthetic_other')])
        self.analyzer.accept(segment(OLD, 2, local + first), 'up')
        self.assertEqual(self.analyzer.snapshot()['rounds'][6]['self_leak_enemies'][0]['id'], 'synthetic_first')
        self.analyzer.accept(segment(OLD, 2 + len(local + first), changed), 'up')
        row = self.analyzer.snapshot()['rounds'][6]
        self.assertEqual(row['self_leaks'], 1)
        self.assertEqual(row['assist_pairs'], [{'killer': 4, 'owner': 2, 'count': 1}])
        self.assertEqual(row['self_leak_enemies'], [])
        self.assertEqual(row['assist_enemies'], [])


    def test_help_settlement_assigns_both_sides_without_a_scene(self):
        local = settle_frame(2, 2)
        support = help_frame(2, [(3, 2, 1, False)], remaining=[(2, 2, False)])
        self.analyzer.accept(segment(OLD, 2, local + support), 'up')
        report = self.analyzer.snapshot()
        row = report['rounds'][2]
        self.assertEqual(self.analyzer.parse_errors, 0)
        self.assertEqual(report['capture']['self'], 2)
        self.assertEqual(report['capture']['self_basis'], 'help')
        self.assertEqual(report['capture']['round'], 0)
        self.assertEqual(report['players'], {2: '', 3: ''})
        self.assertEqual(row['self_leaks'], 2)
        self.assertNotIn('unassigned_self_leaks', row)
        self.assertEqual(row['assist_pairs'], [{'killer': 3, 'owner': 2, 'count': 1}])
        self.assertEqual([(item['killer'], item['owner'], item['id'], item['count']) for item in row['assist_enemies']],
                         [(3, 2, 'synthetic_enemy', 1)])
        self.assertEqual([(item['id'], item['count']) for item in row['self_leak_enemies']], [('synthetic_enemy', 2)])
        self.assertEqual(row['assists_others'][3], 1)
        self.assertEqual(row['unattributed_assists'], 0)
        self.assertEqual(row['leaks_status'], 'reported')
        self.assertEqual(row['leaks'], {1: 0, 2: 2, 3: 0, 4: 0})

    def test_hp_cost_from_next_round_prep_stays_with_the_previous_round(self):
        self.event(OLD, phase(5, 'self', seed=20), 300)
        self.event(OLD, settle(5, 10), 311)
        self.event(OLD, phase(6, 'prep', costs={1: 10}), 302)
        row = self.analyzer.snapshot()['rounds'][5]
        self.assertEqual(row['self_leaks'], 10)
        self.assertEqual(row['hp_costs'][1], 10)

    def test_ambiguous_or_different_round_instances_do_not_assign_own_seat(self):
        local = settle_frame(2, 2)
        support = help_frame(2, [(3, 2, 1, False), (1, 4, 1, False)], remaining=[(2, 2, False)])
        different_round = help_frame(3, [(3, 2, 1, False), (3, 2, 2, False)])
        self.analyzer.accept(segment(OLD, 2, local + support + different_round), 'up')
        report = self.analyzer.snapshot()
        self.assertIsNone(report['capture']['self'])
        self.assertEqual(report['rounds'][2]['unassigned_self_leaks'], 2)
        self.assertEqual(len(report['rounds'][2]['assist_pairs']), 2)
        self.assertEqual(report['rounds'][2]['self_leak_enemies'], [])

    def test_partial_rejoin_and_missing_owner_do_not_claim_a_seat(self):
        local = settle_frame(2, 1)
        partial = help_frame(2, [(3, 2, 1, False), (3, 0, 2, False)], rejoin=True)
        self.analyzer.accept(segment(OLD, 2, local + partial), 'up')
        report = self.analyzer.snapshot()
        row = report['rounds'][2]
        self.assertIsNone(report['capture']['self'])
        self.assertEqual(row['assists_status'], 'observed')
        self.assertEqual(row['assist_pairs'], [{'killer': 3, 'owner': 2, 'count': 1}])
        self.assertEqual(row['unattributed_assists'], 1)

    def test_older_help_pairs_survive_a_round_change_and_narrower_settlement(self):
        first = settle_frame(4, 1) + help_frame(4, [(1, 3, 1, False), (1, 4, 2, False)])
        self.analyzer.accept(segment(OLD, 2, first), 'up')
        before = self.analyzer.snapshot()
        pair = {'killer': 1, 'owner': 3, 'count': 1}
        self.assertIn(pair, before['rounds'][4]['assist_pairs'])

        after_round = settle_frame(5, 0)
        partial = help_frame(4, [(1, 4, 2, False)], rejoin=True)
        self.analyzer.accept(segment(OLD, 2 + len(first), after_round + partial), 'up')
        resumed = self.analyzer.snapshot()
        self.assertEqual(resumed['rounds'][4], before['rounds'][4])

        narrower = help_frame(4, [(1, 4, 2, False)])
        self.analyzer.accept(segment(OLD, 2 + len(first + after_round + partial), narrower * 2), 'up')
        after = self.analyzer.snapshot()
        self.assertEqual(after['capture']['self'], 3)
        self.assertEqual(after['rounds'][4]['assists_status'], 'observed')
        self.assertEqual(after['rounds'][4]['assist_pairs'], before['rounds'][4]['assist_pairs'])
        self.assertEqual(after['rounds'][4]['assist_enemies'], before['rounds'][4]['assist_enemies'])
        self.assertEqual(after['rounds'][4]['self_leak_enemies'], before['rounds'][4]['self_leak_enemies'])
        self.assertEqual(after['rounds'][4]['assists_others'], {1: 2})
        self.assertEqual(after['rounds'][4]['leaks_status'], 'observed')
        self.assertEqual(after['rounds'][4]['leak_minimums'], {3: 1, 4: 1})
        self.assertEqual(after['rounds'][5]['self_leaks'], 0)

    def test_later_settlement_can_reassign_or_uncount_an_explicit_instance(self):
        local = settle_frame(4, 1)
        first = help_frame(4, [(1, 3, 1, False)])
        corrected = help_frame(4, [(2, 3, 1, False), (2, 3, 1, False)])
        packets = local + first + corrected * 2
        self.analyzer.accept(segment(OLD, 2, packets), 'up')
        row = self.analyzer.snapshot()['rounds'][4]
        self.assertEqual(row['assist_pairs'], [{'killer': 2, 'owner': 3, 'count': 1}])
        self.assertEqual(row['assists_status'], 'reported')

        remaining = help_frame(4, [], remaining=[(3, 1, False)])
        self.analyzer.accept(segment(OLD, 2 + len(packets), remaining), 'up')
        after = self.analyzer.snapshot()
        self.assertEqual(after['capture']['self'], 3)
        self.assertEqual(after['rounds'][4]['assist_pairs'], [])
        self.assertEqual(after['rounds'][4]['assist_enemies'], [])
        self.assertEqual(after['rounds'][4]['self_leaks'], 1)
        self.assertEqual(after['rounds'][4]['self_leak_enemies'][0]['id'], 'synthetic_enemy')

    def test_known_reconnect_merges_help_facts_without_leaking_into_new_match(self):
        self.event(OLD, phase(4, seed=20), 300)
        first = help_frame(4, [(2, 1, 1, False), (2, 4, 2, False)])
        self.analyzer.accept(segment(OLD, 2, first), 'up')
        before = self.analyzer.snapshot()
        self.analyzer.retire_connections([OLD])
        next_packet = help_frame(4, [(3, 4, 2, False, '')])
        self.analyzer.accept(segment(NEW, 2, next_packet), 'up')
        self.event(NEW, phase(5, seed=20), 300)
        after = self.analyzer.snapshot()
        self.assertEqual(after['capture']['match'], before['capture']['match'])
        self.assertEqual(after['rounds'][4]['assist_pairs'], [
            {'killer': 2, 'owner': 1, 'count': 1}, {'killer': 3, 'owner': 4, 'count': 1},
        ])
        self.assertEqual(after['rounds'][4]['assists_status'], 'observed')
        self.assertIn((3, 4, 'synthetic_enemy'), [(enemy['killer'], enemy['owner'], enemy['id'])
                                                for enemy in after['rounds'][4]['assist_enemies']])

        self.event(NEW, phase(1, seed=21), 300)
        new = self.analyzer.snapshot()
        self.assertNotEqual(new['capture']['match'], before['capture']['match'])
        self.assertEqual(set(new['rounds']), {1})
        self.assertEqual(new['rounds'][1]['assist_pairs'], [])

    def test_eliminated_player_spectating_keeps_self_seat_across_300_341_311_and_reconnect(self):
        players = {1: 'P1', 2: 'P2', 3: 'P3', 4: 'P4'}
        alive_status = {s: {'hp': 25, 'finished': True} for s in range(1, 5)}
        self.event(OLD, {**phase(1, 'prep', seed=88), 'self_uid': 4, 'players': players, 'player_status': alive_status}, 300)
        first_match = self.analyzer.snapshot()['capture']['match']
        self.assertEqual(self.analyzer.snapshot()['capture']['self'], 4)

        # R8: seat 4 loses HP -> 0 (eliminated at R8) and emits own R8 self_finish
        dead_status = {1: {'hp': 12, 'finished': True}, 2: {'hp': 10, 'finished': True},
                       3: {'hp': 8, 'finished': True}, 4: {'hp': 0, 'finished': True}}
        self.event(OLD, {**phase(8, 'settle'), 'player_status': dead_status}, 302)
        self.event(OLD, settle(8, 2), 311)

        # R9-R14: spectating surviving seat 3; 300 switches self_uid=3, 341 sends uid=3, 311 sends spectator self_finish
        self.event(OLD, {**phase(9, 'prep', seed=88), 'self_uid': 3, 'players': players, 'player_status': dead_status}, 300)
        self.event(OLD, settle(9, 5), 311)
        self.event(OLD, {**phase(10, 'settle', escaped=(3,)), 'player_status': dead_status}, 302)
        self.event(OLD, settle(10, 1), 311)
        self.event(OLD, {**phase(14, 'boss'), 'boss_hp': 200000, 'player_status': dead_status}, 302)
        self.event(OLD, {'kind': 'step', 'uplink': True, 'uid': 3, 'steps': ((1, ((3, (15000, 10, 1, 3)),)),)}, 341)
        self.event(OLD, settle(14, 3), 311)

        # Reconnect on NEW: spectator 311 arrives before reconnect 300 with self_uid=3
        self.analyzer.retire_connections([OLD])
        self.event(NEW, settle(11, 4), 311)
        self.event(NEW, {**phase(14, 'boss', seed=88), 'self_uid': 3, 'players': players, 'player_status': dead_status}, 300)

        snap = self.analyzer.snapshot()
        self.assertEqual(snap['capture']['match'], first_match)
        self.assertEqual(len(self.analyzer.matches), 1)
        self.assertEqual(snap['capture']['self'], 4)
        self.assertEqual(snap['rounds'][8]['self_leaks'], 2)
        for spectator_round in (9, 10, 11, 14):
            if spectator_round in snap['rounds']:
                self.assertNotIn('self_leaks', snap['rounds'][spectator_round])
                self.assertNotIn(4, snap['rounds'][spectator_round]['leaks'])
        self.assertEqual(snap['rounds'][14]['boss_uplink'], {3: 15000})

    def test_missing_opening_300_locks_self_seat_from_354_shop_purchase_result(self):
        # Buffer R2 self_finish before seat is known, align downlink with 302 (no self_uid), then receive wire 354 for seat 4
        self.analyzer.accept(segment(OLD, 2, settle_frame(2, 3)), 'up')
        scene302 = boss_scene_frame(3, 3)
        self.analyzer.accept(segment(OLD[::-1], 100, scene302), 'down')
        prep_body = bytearray()
        prep_body += struct.pack('!BhB', 4, 24, 3)  # seat=4, hp=24, round=3
        prep_body += struct.pack('!7B', 3, 0, 0, 0, 0, 0, 0)
        prep_body += struct.pack('!HB', 0, 1)  # goods=0, seq=1
        prep_body += struct.pack('!5H', 0, 0, 0, 0, 0)  # pieces, equips, traps, positions, bonds
        prep_body += struct.pack('!HBH', 0, 0, 0)  # sp_prepare_after + enemies
        prep_body += struct.pack('!HBH', 0, 0, 0)  # after_enemies
        prep_body += struct.pack('!H', 0) + wire_text('') + bytes(13)
        f354 = frame(354, b'\x00\x00\x00\x00\x00\x00\x01' + bytes(prep_body))
        self.analyzer.accept(segment(OLD[::-1], 100 + len(scene302), f354), 'down')

        snap = self.analyzer.snapshot()
        self.assertEqual(self.analyzer.parse_errors, 0)
        self.assertEqual(snap['capture']['self'], 4)
        self.assertEqual(snap['rounds'][2]['self_leaks'], 3)

    def test_missing_300_354_spectator_311_after_elimination_does_not_misidentify_survivor(self):
        from electron.prts_battle_core.wire import SpawnGroup

        # Case 1: No 300/354 at all; seat 4 eliminated at R8, then R9 spectator 311 matches survivor seat 3
        dead_status = {3: {'hp': 10, 'finished': True}, 4: {'hp': 0, 'finished': True}}
        self.event(OLD, {**phase(8, 'settle'), 'player_status': dead_status}, 302)
        self.analyzer.accept(segment(OLD, 2, settle_frame(9, 2, instances=(101, 102))), 'up')
        self.event(OLD, {
            **phase(9, 'self'),
            'spawn_groups': (SpawnGroup(3, 'synthetic_a', 0, 0, (101, 102)),),
        }, 302)
        self.analyzer.accept(segment(OLD, 2 + len(settle_frame(9, 2, instances=(101, 102))),
                                     help_frame(9, [(1, 3, 101, False)], remaining=[(3, 102, False)])), 'up')
        # Also R14 uplink step from spectating seat 3 after elimination must not lock self=3
        self.event(OLD, {**phase(14, 'boss'), 'boss_hp': 200000, 'player_status': dead_status}, 302)
        self.event(OLD, {'kind': 'step', 'uplink': True, 'uid': 3, 'steps': ((1, ((3, (9000, 10, 1, 3)),)),)}, 341)
        snap = self.analyzer.snapshot()
        self.assertIsNone(snap['capture']['self'])
        self.assertEqual(snap['rounds'][14]['boss_uplink'], {3: 9000})

        # Case 2: R4 help settlement identified seat 4 (self_basis='help'), then R8 seat 4 eliminated,
        # R9 spectator 311 + 313 for seat 3 must keep player=4 and not leak R9 spectator count to R9
        analyzer2 = Analyzer()
        analyzer2.accept(segment(OLD, 1, syn=True), 'up')
        conn2 = analyzer2.connections[OLD]
        r4_packets = settle_frame(4, 1, instances=(50,)) + help_frame(4, [(1, 4, 50, False)])
        analyzer2.accept(segment(OLD, 2, r4_packets), 'up')
        analyzer2._record_event(conn2, OLD, 302, {**phase(8, 'settle'), 'player_status': dead_status})
        r9_packets = settle_frame(9, 2, instances=(60, 61)) + help_frame(9, [(1, 3, 60, False)], remaining=[(3, 61, False)])
        analyzer2.accept(segment(OLD, 2 + len(r4_packets), r9_packets), 'up')
        snap2 = analyzer2.snapshot()
        self.assertEqual(snap2['capture']['self'], 4)
        self.assertEqual(snap2['rounds'][4]['self_leaks'], 1)
        self.assertNotIn('self_leaks', snap2['rounds'][9])


class RealtimeFrameTests(unittest.TestCase):
    def setUp(self):
        self.analyzer = Analyzer()
        self.offset = {'up': 2, 'down': 100}
        self.analyzer.accept(segment(OLD, 1, syn=True), 'up')

    def feed(self, direction, packet):
        self.analyzer.accept(segment(OLD if direction == 'up' else OLD[::-1], self.offset[direction], packet), direction)
        self.offset[direction] += len(packet)

    def test_board_deltas_keep_only_current_seat_round_and_live_components(self):
        def bond(ident, base, temp=0, people=2, active=True):
            return struct.pack('!BHHBB', active, base, temp, ident, people)

        def prep_body(seat, number, *rows):
            header = struct.pack('!BhB7B', seat, 24, number, 3, 7, 0, 0, 0, 4, 0) + bytes(11)
            return header + struct.pack('!H', len(rows)) + b''.join(rows) + bytes(27)

        def prep(seat, number, *rows):
            self.feed('down', frame(306, prep_body(seat, number, *rows)))

        def board(seat, *rows, occupied=True):
            positions = struct.pack('!HiiBB', 1, 701, 2, 0, 0) if occupied else bytes(2)
            self.feed('down', frame(328, bytes([seat]) + positions + struct.pack('!H', len(rows)) + b''.join(rows)))

        def current(seat=1):
            return {b['bond_id']: (b['stacks'], b['count'], b['active'])
                    for b in self.analyzer.snapshot()['lineups'][seat]['active_bonds']}

        self.feed('down', boss_scene_frame(4, 3))
        prep(1, 4, bond(14, 131, 6), bond(13, 52), bond(15, 42), bond(3, 15, people=3))
        prep(2, 4, bond(14, 18))
        board(1, bond(15, 42), bond(3, 15, people=3))
        self.assertEqual(current(), {'steadShip': (137, 2, True), 'skillfulShip': (52, 2, True),
                                     'deputShip': (42, 2, True), 'victoriaShip': (15, 3, True)})
        step = frame(341, struct.pack('!iBHB', 8, 1, 1, 12) + wire_ints([1, 14, 1, 3, 9]))
        self.feed('up', step)
        board(1, bond(15, 31), bond(13, 52, active=False), bond(3, 0, people=0, active=False))
        board(1)
        self.assertEqual(current(), {'steadShip': (140, 2, True), 'skillfulShip': (52, 2, False),
                                     'deputShip': (31, 2, True)})
        self.assertEqual(current(2), {'steadShip': (18, 2, True)})
        board(1, bond(14, 5), bond(14, 4))
        self.feed('up', step)
        self.feed('up', frame(339, struct.pack('!iHHBBHH', 799, 1, 1, 0, 14, 1, 72)))
        self.assertEqual(current()['steadShip'], (4, 2, True))
        self.assertEqual(self.analyzer.snapshot()['capture']['self'], 1)
        prep(1, 4, bond(6, 111, 18, 3), bond(12, 111, 6))
        self.feed('down', boss_scene_frame(4, 4))
        prep(1, 4, bond(6, 111, 0, 3))
        self.assertEqual(current(), {'siracusaShip': (129, 3, True), 'swiftShip': (117, 2, True)})
        scene = boss_scene_frame(5, 3)[8:]
        nested = prep_body(3, 4, bond(12, 10, 7)) + prep_body(2, 5, bond(14, 18))
        self.feed('down', frame(302, scene[:17] + bytes([0, 2]) + nested + scene[19:]))
        lineup = self.analyzer.snapshot()['lineups']
        self.assertEqual((lineup[2]['round'], lineup[3]['round']), (5, 4))
        board(3, bond(15, 42))
        self.assertEqual(current(3), {'deputShip': (42, 2, True)})
        board(1, bond(15, 10))
        self.assertEqual(current(), {'deputShip': (10, 2, True)})
        prep(1, 5, bond(14, 2))
        board(1, bond(14, 0, people=0, active=False))
        self.assertEqual(current(), {})
        prep(1, 5, bond(13, 3))
        board(1, occupied=False)
        self.assertEqual(current(), {})
        archived = self.analyzer.snapshot()['round_lineups']['4']['1']['active_bonds']
        self.assertEqual([129, 117], [b['stacks'] for b in archived])
        self.feed('down', boss_scene_frame(1, 3))
        board(2, bond(13, 8))
        self.assertEqual(current(2), {'skillfulShip': (8, 2, True)})

    def test_fixed_uplink_anchors_skip_false_length_before_fragment(self):
        from electron.prts_battle_core.wire import WireDecoder
        for message_id in (335, 337, 369):
            with self.subTest(message_id=message_id):
                stream = WireDecoder()
                body = struct.pack('!iiB', 100, 200, 0) if message_id == 335 else struct.pack('!iB', 100, 0)
                valid = frame(message_id, body)
                self.assertEqual(stream.feed('up', struct.pack('!II', 4096, message_id) + valid[:-1]), [])
                self.assertEqual([msg.message_id for msg in stream.feed('up', valid[-1:])], [message_id])

    def test_reconnect_coverage_and_ordered_health(self):
        match, reconnect = MatchStats(), MatchStats()
        for model in (match, reconnect):
            model.set_phase(14, 'boss')
        match.set_boss_plan(14, {'group_sizes': [{'group': 1, 'seats': [1, 3]}, {'group': 2, 'seats': [2, 4]}]})
        match.add_step(14, 3, [(3, (100, 42, 0, 1))], uplink=True)
        match.add_step(14, 40, [(8, (500, 1, 3)), (8, (500, 2, 3))])
        self.assertEqual(match.snapshot()['rounds'][14]['boss_group_coverage'], {'1': 0.025, '2': 0.0})
        reconnect.add_step(14, 100, [(8, (750, 1, 3))])
        match.merge_reconnect(reconnect)
        match.add_step(14, 39, [(8, (0, 1))])
        result = match.snapshot(self_seat=1)['rounds'][14]
        self.assertEqual((result['boss_live_hp'], result['boss_duration']), (750, 10))
        self.assertEqual(result['boss_group_coverage'], {'1': 0.41, '2': 0.0})
        self.assertEqual(match.snapshot(self_seat=2)['rounds'][14]['boss_group_coverage'], {'1': 0.0, '2': 0.41})
        match.add_step(14, 101, [(8, (0, 1)), (8, (900, 1))])
        match.merge_reconnect(reconnect)
        self.assertEqual(match.snapshot()['rounds'][14]['boss_live_hp'], 0)

    def test_instant_dps_uses_one_step_minimum(self):
        from electron.prts_battle_core.combat_meter import build_protocol_telemetry
        telemetry = build_protocol_telemetry({'rounds': {14: {'boss_hp': 1000, 'boss_timeline': [[1, 100], [1.01, 110]]}}})
        self.assertEqual(telemetry['timeline'][-1]['dps'], 100)

    def test_live_shop_upgrade_and_board_without_piece_ids(self):
        match = MatchStats()
        match.update_board_status(4, 1, {100: 0, 101: 2, 102: -1}, {}, ())
        before = match.loadout_revision
        for level in (2, 4, 4):
            match.set_player_status(4, {1: {'hp': 10, 'shop_lv': level}})
        lineup = match.snapshot()['lineups'][1]
        self.assertEqual((lineup['deployed_count'], lineup['shop_level'], match.loadout_revision - before), (2, 4, 2))

    def test_scene_prefers_current_group_seats_and_keeps_them_on_partial_replay(self):
        scene = boss_scene_frame(14, 6, hp=1000)[8:]
        def feed_plan(hidden, seats):
            groups = struct.pack('!HBH', 1, 1, len(seats)) + bytes(seats)
            plan = bytes([hidden]) + wire_text('fixture') + bytes(2) + groups
            self.feed('down', frame(302, scene[:19] + bytes([0, 1]) + plan + scene[21:]))
            return self.analyzer.snapshot()['rounds'][14]['boss_plan']['group_sizes'][0]['seats']
        self.assertEqual(feed_plan(0, [1, 3]), [1, 3])
        self.assertEqual(feed_plan(0, [2, 4]), [2, 4])
        self.assertEqual(feed_plan(0, []), [2, 4])
        self.assertEqual(feed_plan(1, [1, 3]), [2, 4])

    def test_boss_health_ack_countdown_and_round_boundary(self):
        from electron.prts_battle_core.combat_meter import ArenaTelemetryCoordinator, build_protocol_telemetry
        from electron.prts_battle_core.wire import decode_message, Message

        # Insert both plans into an otherwise empty synthetic scene.
        scene = boss_scene_frame(14, 6, hp=1000)[8:]
        groups = struct.pack('!HBH2BBH2B', 2, 1, 2, 4, 1, 2, 2, 3, 2)
        plans = b''.join(bytes([hidden]) + wire_text('fixture') + bytes(2) + groups for hidden in (0, 1))
        self.feed('down', frame(302, scene[:19] + bytes([0, 2]) + plans + scene[21:]))
        self.assertNotIn(15, self.analyzer.snapshot()['rounds'])
        self.feed('up', frame(341, struct.pack('!iBH', 7, 2, 0)))
        def step(seq, remain, seconds, cleared):
            return (struct.pack('!iiHB', seq, 100, 2, 8) + wire_ints((remain, 2, 7, 8))
                    + bytes([9]) + wire_ints((seconds, cleared)))
        body = step(9, 600, 12, 7)
        decoded = decode_message(Message(348, body, 'down'))
        self.assertEqual(decoded['step_durations'], {9: 100})
        self.assertEqual(decoded['steps'][0][0], 9)
        self.feed('down', frame(348, body))
        self.feed('down', frame(344, struct.pack('!H', 2) + step(8, 700, 15, 2) + step(7, 1001, 20, 1)))
        snap = self.analyzer.snapshot()
        r = snap['rounds'][14]
        self.assertEqual((r['boss_live_hp'], r['boss_dealt_hp'], r['boss_countdown_sec'], r['boss_cleared_enemies']), (600, 400, 12, 7))
        self.assertEqual(r['boss_group_coverage'], {'2': 0.5})
        self.assertEqual([g['seats'] for g in r['boss_plan']['group_sizes']], [[4, 1], [3, 2]])
        telemetry = build_protocol_telemetry(snap)
        for pool in (telemetry['enemy_pool'], telemetry['rounds']['14']['enemy_pool']):
            self.assertEqual(pool['boss']['hp'], 600)
        self.assertEqual(r['boss_timeline'][-1][1], 400)
        self.assertEqual(telemetry['team_total_damage'], 400)
        coordinator = ArenaTelemetryCoordinator()
        coordinator._round_archives[14] = {'operators': [{'char_id': 'fixture'}], 'enemy_pool': {'boss': {'hp': 999}}}
        from unittest.mock import Mock
        coordinator._active_meter = Mock()
        coordinator._active_meter.snapshot.return_value = dict(coordinator._round_archives[14])
        enriched = coordinator.enrich_report(snap)['telemetry']
        self.assertEqual(enriched['enemy_pool']['boss']['hp'], 600)
        self.assertEqual(enriched['rounds']['14']['enemy_pool']['boss']['hp'], 600)
        self.assertEqual(enriched['operators'], [{'char_id': 'fixture'}])
        self.feed('down', frame(348, step(10, 0, 0, 8)))
        self.assertIn(14, self.analyzer.snapshot()['defeated_boss_rounds'])
        self.feed('down', boss_scene_frame(15, 3))
        self.feed('up', uplink_boss_hit_frame(80, seat=3, seq=861))
        r15 = self.analyzer.snapshot()['rounds'][15]
        self.assertTrue(r15['boss_plan']['hidden'])
        self.assertEqual(r15['boss_uplink'], {})

    def test_board_runtime_self_assist_and_settlements(self):
        from electron.prts_battle_core.wire import decode_message, Message
        self.feed('down', roster_frame(1, {1: 'fixture'}))
        self.feed('down', boss_scene_frame(4, 4))
        model = self.analyzer.current[1].model
        model.set_shops([{'round': 4, 'seat': 1, 'pieces': {801: 266, 802: 4}}])
        runtime = struct.pack('!HBBBBhBBBBi', 1, 1, 0, 1, 5, 20, 4, 3, 2, 1, 0)
        self.feed('down', frame(310, runtime))
        self.assertEqual(decode_message(Message(310, runtime, 'down'))['player_status'][1]['hp_changed_streak'], 1)
        board = struct.pack('!BHiiBBH', 1, 1, 801, 9, 2, 3, 1) + bytes.fromhex('01000200000503')
        self.feed('down', frame(328, board))
        info = struct.pack('!BHiBBB Hiii', 4, 1, 801, 90, 55, 0, 1, 801, 623, 140)
        self.feed('up', frame(371, info))
        kill = struct.pack('!iiB', 88, 801, 0)
        self.feed('up', frame(335, kill) * 2 + frame(337, struct.pack('!iB', 77, 0)) * 2)
        snap = self.analyzer.snapshot()
        self.assertEqual((snap['streaks'], snap['shop_levels']), ({1: 3}, {1: 5}))
        lineup = snap['lineups'][1]
        op = lineup['deployed'][0]
        self.assertEqual((lineup['deployed_count'], lineup['shop_level'], lineup['active_bonds'][0]['bond_id']), (1, 5, 'egirShip'))
        self.assertEqual((op['position'], op['pos_meta'], op['hp_pct'], op['sp_pct'], op['respawn_pct'], op['final_atk'], op['final_atk_speed']),
                         (9, [2, 3], 90, 55, 0, 623, 140))
        self.assertEqual(snap['rounds'][4]['self_leaks'], 1)
        self.assertEqual(snap['rounds'][4]['self_kills_by_operator'][0]['kills'], 1)
        finish = bytes([4, 0]) + wire_ints([77, 78]) + wire_ints([]) + struct.pack('!H', 2) + kill + struct.pack('!iiB', 89, 801, 0)
        self.feed('up', frame(311, finish + struct.pack('!HiBBB', 1, 801, 80, 60, 0)))
        self.feed('up', frame(337, struct.pack('!iB', 99, 0)))
        snap = self.analyzer.snapshot()
        self.assertEqual((snap['rounds'][4]['self_leaks'], snap['rounds'][4]['self_kills_by_operator'][0]['kills']), (2, 2))
        self.assertEqual(snap['lineups'][1]['deployed'][0]['hp_pct'], 80)
        self.feed('down', boss_scene_frame(4, 5, cooperative=[(1, 77), (1, 78)]))
        self.feed('up', frame(369, struct.pack('!iB', 77, 0)) * 2)
        self.assertEqual(self.analyzer.snapshot()['rounds'][4]['uncovered_leaks'], {1: 1})
        finished = help_frame(4, [(2, 1, 78)], remaining=[(1, 77)])
        self.assertEqual(decode_message(Message(313, finished[8:], 'up'))['kill_attackers'], ((78, False, 2, 0, 0),))
        self.feed('up', finished)
        self.assertEqual(self.analyzer.snapshot()['rounds'][4]['uncovered_leaks'], {1: 1})
        self.assertEqual(self.analyzer.parse_errors, 0)

    def test_invalid_anchors_reject_and_resynchronize(self):
        from electron.prts_battle_core.wire import decode_message, WireDecoder, WireError, Message
        for mid, body in ((328, bytes(5)), (335, struct.pack('!iiB', 1, 7, 33)),
                          (337, struct.pack('!iB', 3, 2)), (369, struct.pack('!iB', 0, 1)), (371, bytes(5))):
            direction = 'down' if mid == 328 else 'up'
            with self.subTest(mid=mid), self.assertRaises(WireError):
                decode_message(Message(mid, body, direction))
            good = frame(310, runtime_body({1: 0})) if direction == 'down' else settle_frame(4, 0)
            self.assertEqual(len(WireDecoder().feed(direction, frame(mid, body) + good)), 1)


class BossCaptureTests(unittest.TestCase):
    def setUp(self):
        self.analyzer = Analyzer()
        self.analyzer.accept(segment(OLD, 1, syn=True), 'up')
        self.seq = 100

    def down(self, payload):
        self.analyzer.accept(segment(OLD[::-1], self.seq, payload), 'down')
        self.seq += len(payload)

    def test_end_scene_only_records_boss_totals_and_survives_reset_summary(self):
        # The previous known round is R8; the first R14 event is a final scene.
        self.analyzer.accept(segment(OLD, 2, settle_frame(8, 1)), 'up')
        terminal = boss_scene_frame(14, 8, totals={1: 35000, 2: 0}, records=(14,), hp=100000)
        self.down(terminal[:24])
        self.down(terminal[24:])
        self.down(boss_scene_frame(14, 8, totals={1: 0, 2: 0}))
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['round'], 14)
        self.assertEqual(report['rounds'][8]['self_leaks'], 1)
        row = report['rounds'][14]
        self.assertEqual(row['boss_status'], 'settlement')
        self.assertTrue(row['boss_ended'])
        self.assertEqual(row['boss_damage'], {1: 35000, 2: 0})
        self.assertEqual(row['boss_percent'], {1: 35, 2: 0})
        self.assertEqual(self.analyzer.boss_events['terminal'], 2)

    def test_same_round_boss_payload_in_terminal_scene_is_sufficient(self):
        self.down(boss_scene_frame(15, 8, totals={2: 2000}, hp=10000))
        row = self.analyzer.snapshot()['rounds'][15]
        self.assertTrue(row['boss_ended'])
        self.assertEqual(row['boss_damage'], {2: 2000})

    def test_broadcast_milestones_and_boss_ratios_share_down_366(self):
        self.down(boss_scene_frame(14, 6, hp=10000))
        for code in (1, 1, 2):
            self.down(frame(366, struct.pack('!BhH', 2, code, 2) + b'\x00\x01x\x00\x01y' + struct.pack('!Hi', 1, 12)))
        for seat, code in enumerate((7, 8, 9), 1):
            self.down(boss_ratio_frame(seat=seat, tier=code))
        report = self.analyzer.snapshot()
        self.assertEqual(report['broadcast_milestones'], [
            {'seat': 2, 'round': 14, 'code': code, 'args': ['x', 'y']} for code in (1, 2)])
        self.assertEqual(report['rounds'][14]['boss_ratios'], {1: 0.2, 2: 0.5, 3: 0.8})

    def test_runtime_after_confirmed_boss_end_is_kept_in_that_round(self):
        self.down(boss_scene_frame(14, 6, hp=10000))
        self.down(boss_scene_frame(14, 8, records=(14,), hp=10000))
        self.down(frame(310, runtime_body({1: 7000})))
        row = self.analyzer.snapshot()['rounds'][14]
        self.assertTrue(row['boss_ended'])
        self.assertEqual(row['boss_damage'], {1: 7000})
        self.assertEqual(row['boss_round_basis'], 'confirmed')

    def test_boss_only_updates_after_r13_can_fill_missing_r14_stage(self):
        self.down(boss_scene_frame(13, 4))
        self.down(frame(310, runtime_body({1: 6000})))
        self.down(boss_ratio_frame(seat=1, tier=7) + boss_rank_frame(6000))
        report = self.analyzer.snapshot()
        row = report['rounds'][14]
        self.assertEqual(row['boss_damage'], {1: 6000})
        self.assertEqual(row['boss_percent'], {1: 20})
        self.assertEqual(row['boss_official'][0]['damage'], 6000)
        self.assertEqual(row['boss_round_basis'], 'inferred')
        self.assertEqual(self.analyzer.boss_events['inferred'], 3)

    def test_boss_stage_confirms_inferred_damage_without_another_damage_update(self):
        self.down(boss_scene_frame(13, 4))
        self.down(frame(310, runtime_body({1: 6000})))
        self.down(boss_scene_frame(14, 4))
        self.assertEqual(self.analyzer.snapshot()['rounds'][14]['boss_round_basis'], 'inferred')
        self.down(boss_scene_frame(14, 6))
        row = self.analyzer.snapshot()['rounds'][14]
        self.assertEqual(row['boss_round_basis'], 'confirmed')
        self.assertEqual(row['boss_damage'], {1: 6000})
        self.assertEqual(row['boss_status'], 'reported')
        self.assertNotIn(15, self.analyzer.snapshot()['rounds'])

    def test_boss_runtime_without_nearby_round_confirmation_is_not_guessed(self):
        self.down(boss_scene_frame(12, 4, totals={1: 0}))
        self.down(frame(310, runtime_body({1: 6000})))
        report = self.analyzer.snapshot()
        self.assertNotIn(14, report['rounds'])
        self.assertEqual(self.analyzer.boss_events['unassigned'], 0)

    def test_late_boss_specific_results_stay_with_the_verified_round(self):
        self.down(boss_scene_frame(14, 6, hp=10000))
        self.down(boss_scene_frame(14, 8))
        self.down(boss_rank_frame(2000) + boss_ratio_frame())
        # A terminal R15 scene which only mentions a historical R14 result does not
        # authorize copying its unlabelled runtime totals to R15.
        self.down(boss_scene_frame(15, 8, records=(14,), totals={1: 2000}))
        self.down(boss_rank_frame(9999, seq=2) + boss_ratio_frame(tier=9))
        rows = self.analyzer.snapshot()['rounds']
        self.assertEqual(rows[14]['boss_percent'], {1: 20})
        self.assertEqual(rows[14]['boss_official'][0]['damage'], 2000)
        self.assertEqual(rows[15]['boss_damage'], {})
        self.assertEqual(rows[15]['boss_official'], [])
        self.assertEqual(self.analyzer.boss_events['unassigned'], 2)

    def test_runtime_and_quota_without_round_are_not_a_boss_record(self):
        # A valid quota can re-align a midstream decoder without proving a round.
        self.down(b'\xff\xff' + boss_ratio_frame(seat=0) + boss_ratio_frame())
        self.down(frame(310, runtime_body({1: 5000})))
        self.assertEqual(self.analyzer.boss_events['ratio'], 1)
        self.assertEqual(self.analyzer.boss_events['unassigned'], 1)
        self.assertEqual(self.analyzer.boss_events['runtime'], 1)
        self.assertEqual(self.analyzer.snapshot()['rounds'], {})

    def test_broken_phase_clears_boss_context_but_not_recorded_damage(self):
        self.down(boss_scene_frame(14, 6, totals={1: 2000}))
        self.down(frame(302, b'\x00'))  # Aligned frame, truncated body.
        self.down(frame(310, runtime_body({1: 6000})) + boss_ratio_frame(tier=8))
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['round'], 0)
        self.assertEqual(report['rounds'][14]['boss_damage'], {1: 2000})
        self.assertEqual(report['rounds'][14]['boss_percent'], {})
        self.assertEqual(self.analyzer.boss_events['unassigned'], 1)

    def test_uplink_boss_hits_after_r13_infer_r14_without_downlink(self):
        early = settle_frame(12, 1) + uplink_boss_hit_frame(1000, seat=4, seq=1)
        self.analyzer.accept(segment(OLD, 2, early), 'up')
        self.assertNotIn(14, self.analyzer.snapshot()['rounds'])
        late = settle_frame(13, 3) + uplink_boss_hit_frame(1200, seat=4, seq=2) + uplink_boss_hit_frame(1300, seat=4, seq=3)
        self.analyzer.accept(segment(OLD, 2 + len(early), late), 'up')
        report = self.analyzer.snapshot()
        self.assertEqual(report['capture']['self'], 4)
        row = report['rounds'][14]
        self.assertEqual(row['boss_round_basis'], 'inferred')
        self.assertEqual(row['boss_uplink'], {4: 2500})
        self.assertEqual(row['boss_uplink_rows'], [{'player': 4, 'attacker': 42, 'source': 1, 'damage': 2500}])
        self.assertEqual(self.analyzer.boss_events['inferred'], 2)

    def test_full_state_extracts_banned_bonds_and_defeated_boss_rounds(self):
        opening = roster_frame(2, {1: 'A', 2: 'B'}, banned_bonds=('yanShip', 'preciShip'))
        self.down(opening)
        self.down(boss_scene_frame(14, 8, totals={2: 9000}, records=(14,), hp=10000))
        report = self.analyzer.snapshot()
        self.assertEqual(self.analyzer.parse_errors, 0)
        self.assertEqual(report['battle_config']['banned_bonds'], ['yanShip', 'preciShip'])
        self.assertEqual(report['defeated_boss_rounds'], [14])

    def test_roster_distinguishes_explicit_zero_from_missing_and_other_seat_bans(self):
        self.down(roster_frame(1, {1: 'A', 2: 'B'}, banned_units={2: [('yanShip', (254,))]}))
        config = self.analyzer.snapshot()['battle_config']
        self.assertIs(config.get('bans_confirmed'), True)
        for field in ('banned_bonds', 'banned_operators', 'raw_banned_units', 'banned_char_ids'):
            self.assertEqual([], config[field], field)
        from electron.prts_battle_core.stats import MatchStats
        stats = MatchStats()
        stats.set_roster_squads({}, {2: [{'bond_id': 'yanShip', 'chess_identifiers': [254]}]})
        unknown = stats.snapshot(self_seat=1)['battle_config']
        self.assertIs(unknown.get('bans_confirmed'), False)
        self.assertNotIn('banned_operators', unknown)
        self.assertNotIn('raw_banned_units', unknown)
        self.assertTrue(stats.snapshot(self_seat=2)['battle_config']['bans_confirmed'])

    def test_partial_opening_300_with_banned_units_aligns_and_keeps_bans(self):
        partial = roster_frame(
            1, {1: 'Self'}, banned_bonds=('sargonShip', 'arcaneShip'),
            banned_units={1: [('sargonShip', (101, 102))]}, scene_round=1, truncate_scene=True,
        )
        self.down(partial)
        report = self.analyzer.snapshot()
        self.assertEqual(self.analyzer.parse_errors, 0)
        self.assertEqual(report['players'], {1: 'Self'})
        self.assertEqual(report['battle_config']['banned_bonds'], ['sargonShip', 'arcaneShip'])
        self.assertTrue(report['battle_config']['bans_confirmed'])

    def test_partial_opening_300_with_only_banned_bonds_aligns(self):
        from electron.prts_battle_core.wire import WireDecoder
        partial = roster_frame(1, {}, banned_bonds=('sargonShip',), scene_round=1, truncate_scene=True)
        decoder = WireDecoder()
        messages = decoder.feed('down', partial)
        self.assertEqual([message.message_id for message in messages], [300])

    def test_downlink_gap_recovers_via_phase_anchor_without_ack(self):
        self.down(boss_scene_frame(3, 3))
        # Simulate a dropped downlink segment followed by a buffered R6 scene without peer ACK.
        r6 = b'\xde\xad\xbe\xef' + boss_scene_frame(6, 4)
        self.analyzer.accept(Segment(1.0, *OLD[::-1], r6, self.seq + 50, False, True, False, False), 'down')
        self.assertEqual(self.analyzer.snapshot()['capture']['round'], 3)
        self.analyzer.resume_acknowledged_gaps(2.0)
        self.assertEqual(self.analyzer.snapshot()['capture']['round'], 6)
        self.assertEqual(self.analyzer.snapshot()['rounds'][6]['phase'], 'self')

    def test_zero_runtime_heartbeat_does_not_wipe_boss_ratios(self):
        self.down(boss_scene_frame(14, 6, hp=16200400))
        self.down(boss_ratio_frame(seat=3, tier=7))
        # Zero-damage runtime heartbeats during active boss combat must not erase 20%/50%/80% milestone signals.
        self.down(frame(310, runtime_body({1: 0, 2: 0, 3: 0, 4: 0})))
        row = self.analyzer.snapshot()['rounds'][14]
        self.assertEqual(row['boss_percent'].get(3), 20)

    def test_r14_to_r15_prep_transition_captures_r14_settlement_and_late_runtime(self):
        # Case 1: direct (14, boss) -> (15, prep) carrying R14's non-zero runtime totals
        self.down(boss_scene_frame(14, 6, hp=16200400))
        self.down(boss_scene_frame(15, 3, totals={1: 4200000, 2: 4800000, 3: 3300000, 4: 3900400}, records=(14,)))
        rows = self.analyzer.snapshot()['rounds']
        self.assertEqual(rows[14]['boss_status'], 'settlement')
        self.assertEqual(rows[14]['boss_damage'], {1: 4200000, 2: 4800000, 3: 3300000, 4: 3900400})
        self.assertEqual(rows[15]['boss_damage'], {})

        # Case 2: direct (14, boss) -> (15, prep) with zero totals, followed by a late non-zero 310 before R15 boss starts
        late_analyzer = Analyzer()
        late_analyzer.accept(segment(OLD, 1, syn=True), 'up')
        seq = 100
        for pkt in (
            boss_scene_frame(14, 6, hp=16200400),
            boss_scene_frame(15, 3, totals={1: 0, 2: 0, 3: 0, 4: 0}, records=(14,)),
            frame(310, runtime_body({1: 4000000, 2: 4500000, 3: 3200000, 4: 4500400})),
        ):
            late_analyzer.accept(segment(OLD[::-1], seq, pkt), 'down')
            seq += len(pkt)
        late_rows = late_analyzer.snapshot()['rounds']
        self.assertEqual(late_rows[14]['boss_status'], 'settlement')
        self.assertEqual(late_rows[14]['boss_damage'][3], 3200000)
        self.assertEqual(late_rows[15]['boss_damage'], {})

    def test_protocol_telemetry_boss_hp_drops_to_zero_when_defeated_and_isolates_r15_from_r14(self):
        from electron.prts_battle_core.combat_meter import build_protocol_telemetry
        snap = {
            'battle_config': {'mode_id': 'mode_multi_abyss', 'boss_id': 'boss_r14', 'hidden_boss_id': 'boss_r15'},
            'boss_rounds': [14, 15],
            'defeated_boss_rounds': [14],
            'rounds': {
                14: {
                    'phase': 'boss',
                    'boss_ended': True,
                    'boss_hp': 15799000,
                    'boss_official': [
                        {'player': 2, 'identifier': 101, 'damage': 2704000, 'char_id': 'char_eyja', 'operator_name': '艾雅法拉'},
                        {'player': 4, 'identifier': 102, 'damage': 3309000, 'char_id': 'char_ho', 'operator_name': '霍尔海雅'},
                    ],
                },
                15: {
                    'phase': 'boss',
                    'boss_hp': 24000000,
                    'boss_official': [
                        {'player': 4, 'identifier': 102, 'damage': 278000, 'char_id': 'char_ho', 'operator_name': '霍尔海雅'},
                    ],
                },
            },
        }
        tele = build_protocol_telemetry(snap)
        self.assertIsNotNone(tele)
        # R14 defeated -> per-round pool hp must be 0
        self.assertEqual(tele['rounds']['14']['enemy_pool']['boss']['hp'], 0.0)
        # R15 just started with 278k dmg -> root enemy_pool must NOT subtract R14's 6.01M from R15's 24M!
        self.assertEqual(tele['enemy_pool']['boss']['max_hp'], 24000000.0)
        self.assertEqual(tele['enemy_pool']['boss']['hp'], 24000000.0 - 278000.0)

    def test_scene_boss_deployment_extracts_7b_bonds_including_b3_b4_temp_stacks(self):
        # Build a 302 boss scene (state=6, round=14) containing 1 boss entry with 1 _DEPLOYMENT carrying a 7B bond:
        # b0=0x01 (active), b1..b2=0x00ca (202 base), b3..b4=0x015e (350 temp), b5=0x08 (ursusShip), b6=0x06 (6 ops)
        bond_7b = bytes.fromhex('0100ca015e0806')
        dep = struct.pack('!BHHHHH', 1, 0, 0, 0, 0, 1) + bond_7b
        boss_entry = struct.pack('!BihHH', 0, 16200000, 0, 0, 1) + dep
        body = (
            struct.pack('!bBBq', 0, 6, 14, 0)
            + runtime_body({})
            + struct.pack('!HHHHHH', 0, 0, 0, 0, 0, 0)  # preview, sp_prep, prep, boss_rounds, spawn_groups, escaped
            + struct.pack('!H', 1) + boss_entry         # boss_hp + boss_spawns + deployments
            + struct.pack('!HHH', 0, 0, 0)              # last_hp_cost, boss_records, global_effects
        )
        self.down(frame(302, body))
        self.assertEqual(self.analyzer.parse_errors, 0)
        snap = self.analyzer.snapshot()
        bonds = snap['lineups'][1]['active_bonds']
        self.assertEqual(len(bonds), 1)
        self.assertEqual(bonds[0]['bond_id'], 'ursusShip')
        self.assertEqual(bonds[0]['stacks'], 552)
        self.assertEqual(bonds[0]['temp_stacks'], 350)
        self.assertEqual(bonds[0]['count'], 6)
        self.assertTrue(bonds[0]['active'])

    def test_uplink_high_burst_hit_preserved_and_corrupt_int32_spike_rejected(self):
        self.down(boss_scene_frame(14, 6, hp=13_890_000))
        burst = (
            uplink_boss_hit_frame(850_000, seat=4, attacker=42, source=1, seq=1)
            + uplink_boss_hit_frame(4_500_000, seat=4, attacker=42, source=1, seq=2)
            + uplink_boss_hit_frame(20_000_000, seat=4, attacker=42, source=1, seq=3)
            + uplink_boss_hit_frame(2_147_483_647, seat=4, attacker=42, source=1, seq=4)
        )
        self.analyzer.accept(segment(OLD, 2, burst), 'up')
        row = self.analyzer.snapshot()['rounds'][14]
        self.assertEqual(row['boss_uplink'], {4: 5_350_000})
        self.assertEqual(row['boss_uplink_rows'], [{'player': 4, 'attacker': 42, 'source': 1, 'damage': 5_350_000}])

        # Uplink-only inference after R13 accepts >300k burst and rejects >=20M corrupt spike
        inferred_analyzer = Analyzer()
        inferred_analyzer.accept(segment(OLD, 1, syn=True), 'up')
        up_seq = 2
        spike_only = settle_frame(13, 0) + uplink_boss_hit_frame(25_000_000, seat=2, attacker=11, source=1, seq=1)
        inferred_analyzer.accept(segment(OLD, up_seq, spike_only), 'up')
        up_seq += len(spike_only)
        self.assertNotIn(14, inferred_analyzer.snapshot()['rounds'])
        valid_burst = uplink_boss_hit_frame(1_250_000, seat=2, attacker=11, source=1, seq=2)
        inferred_analyzer.accept(segment(OLD, up_seq, valid_burst), 'up')
        self.assertEqual(inferred_analyzer.snapshot()['rounds'][14]['boss_uplink'], {2: 1_250_000})

    def test_downlink_gap_mid_boss_preserves_official_ratio_runtime_and_infers_r15(self):
        # 1. Mid-R14 Boss downlink TCP gap invalidates last_phase; subsequent op=20, 366, and non-zero 310 must still update R14
        self.down(boss_scene_frame(14, 6, hp=13_890_000, totals={1: 100_000}))
        non_boss_step = frame(348, struct.pack('!iiHBHiii', 1, 0, 1, 5, 3, 1, 2, 3))
        after_gap = (
            non_boss_step
            + boss_rank_frame(2_400_000, seq=2)
            + boss_ratio_frame(seat=1, tier=8)
            + frame(310, runtime_body({1: 2_600_000}))
        )
        gap_end = self.seq + 40 + len(after_gap)
        self.analyzer.accept(Segment(1.0, *OLD[::-1], after_gap, self.seq + 40, False, True, False, False), 'down')
        self.analyzer.accept(Segment(1.0, *OLD, b'', 2, False, True, False, False, ack_sequence=gap_end), 'up')
        self.analyzer.resume_acknowledged_gaps(2.0)

        conn = self.analyzer.connections[OLD]
        self.assertIsNone(conn.last_phase)
        snap = self.analyzer.snapshot()
        r14 = snap['rounds'][14]
        self.assertEqual(r14['boss_official'][0]['damage'], 2_400_000)
        self.assertEqual(r14['boss_damage'], {1: 2_600_000})
        self.assertEqual(r14['boss_round_basis'], 'confirmed')
        self.assertEqual(self.analyzer.boss_events['unassigned'], 0)
        self.assertGreaterEqual(self.analyzer.boss_events['inferred'], 3)

        # 2. R15 (second_boss) mid-Boss gap keeps routing op=20 / 366 / 341 to R15 without touching R14
        r15_analyzer = Analyzer()
        r15_analyzer.accept(segment(OLD, 1, syn=True), 'up')
        dseq = 100
        for pkt in (
            boss_scene_frame(14, 6, hp=13_890_000, totals={1: 5_000_000}),
            boss_scene_frame(14, 8, records=(14,), hp=13_890_000, totals={1: 13_890_000}),
            boss_scene_frame(15, 6, hp=42_680_000),
        ):
            r15_analyzer.accept(segment(OLD[::-1], dseq, pkt), 'down')
            dseq += len(pkt)
        r15_after_gap = boss_rank_frame(3_200_000, seq=1) + boss_ratio_frame(seat=2, tier=7)
        r15_gap_end = dseq + 32 + len(r15_after_gap)
        r15_analyzer.accept(Segment(1.0, *OLD[::-1], r15_after_gap, dseq + 32, False, True, False, False), 'down')
        r15_analyzer.accept(Segment(1.0, *OLD, b'', 2, False, True, False, False, ack_sequence=r15_gap_end), 'up')
        r15_analyzer.resume_acknowledged_gaps(2.0)
        r15_analyzer.accept(segment(OLD, 2, uplink_boss_hit_frame(900_000, seat=3, attacker=77, source=1, seq=1)), 'up')

        r15_snap = r15_analyzer.snapshot()['rounds']
        self.assertEqual(r15_snap[14]['boss_damage'], {1: 13_890_000})
        self.assertEqual(r15_snap[14]['boss_official'], [])
        self.assertEqual(r15_snap[15]['boss_official'][0]['damage'], 3_200_000)
        self.assertEqual(r15_snap[15]['boss_ratios'], {2: 0.2})
        self.assertEqual(r15_snap[15]['boss_uplink'], {3: 900_000})
        self.assertEqual(r15_snap[15]['boss_round_basis'], 'confirmed')

        # 3. Gap right after R15 prep (missing R15 boss 302) infers R15 for op=20, 366, and 341
        r15_prep_analyzer = Analyzer()
        r15_prep_analyzer.accept(segment(OLD, 1, syn=True), 'up')
        pseq = 100
        for pkt in (
            boss_scene_frame(14, 6, hp=13_890_000),
            boss_scene_frame(15, 3, records=(14,), totals={1: 13_890_000}),
        ):
            r15_prep_analyzer.accept(segment(OLD[::-1], pseq, pkt), 'down')
            pseq += len(pkt)
        prep_gap_pkt = boss_rank_frame(1_500_000, seq=1) + boss_ratio_frame(seat=1, tier=7)
        prep_gap_end = pseq + 32 + len(prep_gap_pkt)
        r15_prep_analyzer.accept(Segment(1.0, *OLD[::-1], prep_gap_pkt, pseq + 32, False, True, False, False), 'down')
        r15_prep_analyzer.accept(Segment(1.0, *OLD, b'', 2, False, True, False, False, ack_sequence=prep_gap_end), 'up')
        r15_prep_analyzer.resume_acknowledged_gaps(2.0)
        r15_prep_analyzer.accept(segment(OLD, 2, uplink_boss_hit_frame(700_000, seat=2, attacker=55, source=1, seq=1)), 'up')
        prep_rows = r15_prep_analyzer.snapshot()['rounds']
        self.assertEqual(prep_rows[15]['boss_official'][0]['damage'], 1_500_000)
        self.assertEqual(prep_rows[15]['boss_ratios'], {1: 0.2})
        self.assertEqual(prep_rows[15]['boss_uplink'], {2: 700_000})
        self.assertEqual(prep_rows[15]['boss_round_basis'], 'inferred')


class LiveCaptureTests(unittest.TestCase):
    def test_live_ipc_omits_trace_until_terminal_report(self):
        body = struct.pack('!BhB7B', 2, 24, 4, 2, 5, 0, 0, 0, 0, 0)
        body += struct.pack('!HB5H', 0, 1, 0, 0, 0, 0, 0)
        body += struct.pack('!HBHHBHH', 0, 0, 0, 0, 0, 0, 0) + wire_text('') + bytes(13)
        purchase = frame(354, bytes(6) + b'\x01' + body)
        results = [(segment(OLD[::-1], 1, purchase), 'down'), RetiredConnections((OLD,))]
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(io.StringIO()):
            collect_reports(iter(results), Event(), lambda status: self.fail(status))
        active, terminal, cleared = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertNotIn('prep_trace', active)
        self.assertEqual([1], [frame['s'] for frame in terminal['prep_trace']])
        self.assertIsNone(cleared)

    def test_worker_reports_top_unknown_message_ids_without_payload_data(self):
        payload = frame(310, runtime_body({})) + frame(399, bytes(8))
        results = [(segment(OLD[::-1], 100, payload), 'down')]
        out, diagnostics = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), lambda status: self.fail(status))
        self.assertIn('PRTS_REPORT_UNKNOWN 0 399 1', diagnostics.getvalue())
        self.assertNotIn('synthetic', diagnostics.getvalue().lower())

    def test_worker_emits_first_final_boss_snapshot_before_disconnect(self):
        payload = boss_scene_frame(14, 8, totals={1: 4321}, records=(14,))
        closed = Segment(0.0, *OLD[::-1], payload, 100, False, True, True, False)
        results = [(closed, 'down'), None, None]
        out, diagnostics = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), lambda status: self.fail(status))
        values = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertEqual(len(values), 2)
        self.assertEqual(values[0]['rounds']['14']['boss_damage'], {'1': 4321})
        self.assertIsNone(values[1])
        self.assertIn('PRTS_REPORT_BOSS 0 1 0 0 0 0', diagnostics.getvalue())

    def test_worker_clears_old_report_on_new_loading_frame_on_same_socket(self):
        first = settle_frame(5, 3)
        loading_body = struct.pack('!bBBq', 0, 1, 0, 0) + bytes(22)
        loading = struct.pack('!II', len(loading_body), 302) + loading_body
        results = [(segment(OLD, 1, first), 'up'),
                   (segment(OLD[::-1], 1, loading), 'down'),
                   (segment(OLD, 1 + len(first), settle_frame(1, 0)), 'up')]
        out, diagnostics = io.StringIO(), io.StringIO()
        status = []
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), status.append)
        first_report, cleared, new_report = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertFalse(status)
        self.assertEqual(set(first_report['rounds']), {'5'})
        self.assertIsNone(cleared)
        self.assertEqual(set(new_report['rounds']), {'1'})
        self.assertNotEqual(first_report['capture']['match'], new_report['capture']['match'])

    def test_worker_immediately_reports_settlement_only_and_then_clears_on_close(self):
        first = settle_frame(1, 0)
        second = settle_frame(2, 5)
        results = [(segment(OLD, 1, first), 'up'), (segment(OLD, 1 + len(first), second), 'up'),
                   RetiredConnections(frozenset({OLD})), None, (segment(NEW, 1, settle_frame(1, 2)), 'up')]
        out, diagnostics = io.StringIO(), io.StringIO()
        status = []
        with redirect_stdout(out), redirect_stderr(diagnostics), patch('electron.prts_battle_core.live.monotonic', return_value=1.0):
            collect_reports(iter(results), Event(), status.append)
        reports = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertFalse(status)
        self.assertEqual(len(reports), 4)
        first_report, second_report, cleared, new_report = reports
        self.assertEqual(first_report['rounds']['1']['self_leaks'], 0)
        self.assertEqual(second_report['rounds']['2']['self_leaks'], 5)
        self.assertEqual(second_report['capture']['round'], 0)  # No downlink scene was received.
        self.assertEqual(set(second_report['capture']), {'match', 'round', 'phase', 'state', 'self'})
        self.assertEqual(second_report['capture']['phase'], '')
        self.assertIsNone(second_report['capture']['state'])
        self.assertIsNone(cleared)
        self.assertEqual(set(new_report['rounds']), {'1'})
        self.assertEqual(new_report['rounds']['1']['self_leaks'], 2)
        self.assertNotEqual(second_report['capture']['match'], new_report['capture']['match'])

    def test_worker_switches_on_new_socket_r1_without_downlink_or_old_socket_retirement(self):
        old = preview_frame('old_preview') + settle_frame(9, 3)
        new = preview_frame('new_preview')
        rejoin = settle_frame(1, 5, rejoin=True)
        results = [(segment(OLD, 1, old), 'up'),
                   (segment(NEW, 1, syn=True), 'up'),
                   (segment(NEW, 2, new + rejoin), 'up'),
                   (segment(NEW, 2 + len(new + rejoin), settle_frame(1, 2)), 'up')]
        out, diagnostics = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), self.fail)
        before, after = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertEqual(set(before['rounds']), {'9'})
        self.assertNotEqual(before['capture']['match'], after['capture']['match'])
        self.assertEqual(after['capture']['round'], 0)  # A settlement does not certify the live phase.
        self.assertEqual(set(after['rounds']), {'1'})
        self.assertEqual(after['rounds']['1']['self_leaks'], 2)
        self.assertEqual([item['enemy_id'] for item in after['spawn_plan']], ['new_preview'])

    def test_worker_switches_on_reused_socket_at_r1_preview_then_updates_its_result(self):
        old = preview_frame('old_preview') + settle_frame(9, 3)
        new = preview_frame('new_preview')
        rejoin = settle_frame(1, 5, rejoin=True)
        results = [(segment(OLD, 1, old), 'up'),
                   (segment(OLD, 1 + len(old), new + rejoin), 'up'),
                   (segment(OLD, 1 + len(old + new + rejoin), settle_frame(1, 0)), 'up')]
        out, diagnostics = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), self.fail)
        reports = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        before, after = reports[0], reports[-1]
        self.assertNotEqual(before['capture']['match'], after['capture']['match'])
        self.assertEqual([item['enemy_id'] for item in before['spawn_plan']], ['old_preview'])
        self.assertEqual([item['enemy_id'] for item in after['spawn_plan']], ['new_preview'])
        self.assertEqual(set(after['rounds']), {'1'})

    def test_worker_promotes_opening_preview_after_old_client_fin_without_server_fin(self):
        old = settle_frame(9, 3)
        new = preview_frame('new_preview')
        fin = Segment(0.0, *OLD, b'', 1 + len(old), False, True, True, False)
        results = [(segment(OLD, 1, old), 'up'), (segment(NEW, 1, new), 'up'), (fin, 'up'), None]
        out, diagnostics = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), self.fail)
        before, after = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertNotEqual(before['capture']['match'], after['capture']['match'])
        self.assertEqual(after['rounds'], {})
        self.assertEqual([item['enemy_id'] for item in after['spawn_plan']], ['new_preview'])

    def test_worker_switches_on_a_verified_r1_scene_even_without_a_full_scene(self):
        old = settle_frame(9, 3)
        new = boss_scene_frame(1, 3)
        results = [(segment(OLD, 1, old), 'up'), (segment(OLD[::-1], 42, new), 'down')]
        out, diagnostics = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), self.fail)
        before, after = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertNotEqual(before['capture']['match'], after['capture']['match'])
        self.assertEqual(after['capture']['round'], 1)
        self.assertEqual(set(after['rounds']), {'1'})

    def test_roster_labels_stay_in_local_feed_and_clear_at_match_boundary(self):
        before = roster_frame(2, {2: 'SyntheticSelf#1001', 3: 'SyntheticTeammate#1002'})
        after = roster_frame(1, {1: 'DifferentSyntheticSelf#1003'})
        results = [(segment(OLD[::-1], 1, before), 'down'),
                   (segment(OLD, 1, settle_frame(1, 1)), 'up'),
                   (segment(OLD[::-1], 1 + len(before), after), 'down')]
        out, diagnostics = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(diagnostics):
            collect_reports(iter(results), Event(), lambda _: None)
        reports = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertEqual(reports[0]['players']['3'], 'SyntheticTeammate#1002')
        self.assertEqual(reports[0]['capture']['self'], 2)
        self.assertEqual(reports[-1]['players'], {'1': 'DifferentSyntheticSelf#1003'})
        self.assertNotEqual(reports[0]['capture']['match'], reports[-1]['capture']['match'])
        self.assertNotIn('Synthetic', diagnostics.getvalue())

    def test_same_seed_keeps_opaque_continuity_across_worker_restart(self):
        tokens = []
        for number in (2, 8):
            payload = roster_frame(1, {1: 'example', 2: 'synthetic'}, scene_round=number)
            out = io.StringIO()
            with redirect_stdout(out), redirect_stderr(io.StringIO()):
                collect_reports([(segment(OLD[::-1], 1, payload), 'down')], Event(), lambda _: None)
            capture = json.loads(out.getvalue().splitlines()[0])['report']['capture']
            self.assertRegex(capture['continuity'], r'^[a-f0-9]{32}$')
            tokens.append(capture['continuity'])
        self.assertEqual(tokens[0], tokens[1])

    def test_focus_gap_does_not_retire_match_but_long_absence_does(self):
        stopped = Event()
        with patch('electron.prts_battle_core.windows_capture.list_process_map', return_value={1: ('arknights.exe', 0)}), \
             patch('electron.prts_battle_core.windows_capture.game_connections', side_effect=[{OLD}, set(), {OLD}, set(), set()]), \
             patch('electron.prts_battle_core.windows_capture.monotonic', side_effect=[0, 0.3, 2, 3, 12]), \
             patch('electron.prts_battle_core.windows_capture.open_receiver'), \
             patch('electron.prts_battle_core.windows_capture.select', return_value=([], [], [])), redirect_stderr(io.StringIO()):
            stream = segments(stopped, lambda _: None)
            try:
                self.assertEqual([next(stream) for _ in range(4)], [None] * 4)
                self.assertEqual(next(stream), RetiredConnections(frozenset({OLD})))
            finally:
                stream.close()

    def test_capture_emits_retirement_without_fin_or_reset(self):
        stopped = Event()
        with patch('electron.prts_battle_core.windows_capture.list_process_map', return_value={1: ('arknights.exe', 0)}), \
             patch('electron.prts_battle_core.windows_capture.game_connections', side_effect=[{OLD}, {NEW}]), \
             patch('electron.prts_battle_core.windows_capture.monotonic', side_effect=[0.0, 0.3]), \
             patch('electron.prts_battle_core.windows_capture.open_receiver'), \
             patch('electron.prts_battle_core.windows_capture.select', return_value=([], [], [])), \
             redirect_stderr(io.StringIO()):
            stream = segments(stopped, lambda _: None)
            try:
                self.assertIsNone(next(stream))
                self.assertEqual(next(stream), RetiredConnections(frozenset({OLD})))
            finally:
                stream.close()


class _SyntheticMemory:
    def __init__(self, base: int = 0x180000000):
        self.base = base
        self.mem: dict[int, bytes] = {}
        self.write(base, b'MZ')
        self.hook_on_address: dict[int, callable] = {}

    def write(self, addr: int, raw: bytes) -> None:
        for i, b in enumerate(raw):
            self.mem[addr + i] = bytes((b,))

    def write_il2cpp_str(self, addr: int, text: str) -> int:
        encoded = text.encode('utf-16-le')
        self.write(addr + 0x10, struct.pack('<i', len(text)) + encoded)
        return addr

    def module_base(self, module_name: str) -> int | None:
        return self.base if module_name.lower() == 'gameassembly.dll' else None

    def read_bytes(self, address: int, size: int) -> bytes | None:
        hook = self.hook_on_address.get(address)
        if hook:
            hook()
        out = bytearray()
        for off in range(size):
            chunk = self.mem.get(address + off)
            if chunk is None:
                return None
            out.extend(chunk)
        return bytes(out)

    def close(self) -> None:
        pass


class CombatMeterAndInspectorTests(unittest.TestCase):
    def test_boss_telemetry_scope_uses_catalog_mode(self):
        from electron.prts_battle_core.combat_meter import ArenaTelemetryCoordinator, build_protocol_telemetry

        for mode_id, expected in [('mode_training_2', 'solo_stronghold'), ('mode_multi_hard', 'coop_boss')]:
            with self.subTest(mode_id=mode_id):
                telemetry = build_protocol_telemetry({
                    'battle_config': {'mode_id': mode_id},
                    'rounds': {14: {'boss_hp': 1000, 'boss_timeline': [[1, 100], [2, 110]]}},
                })
                self.assertEqual(expected, telemetry['scope'])
                scope = ArenaTelemetryCoordinator._resolve_scope(
                    in_stronghold=True, mode_id=mode_id, phase='boss', round_number=14)
                self.assertEqual(expected, scope)

    def test_three_rate_calibers_summon_rollup_trap_isolation_and_pause_invariance(self):
        from electron.prts_battle_core.combat_meter import (
             ArenaTelemetryCoordinator, BattleFrameSample, CombatMeter, EnemySample, UnitSample,
        )

        meter = CombatMeter(battle_id='b1', stage_id='act38_ex08', stage_name='熔炉边界')
        # Tick 0 (0.0s): Wis'adel deployed, no damage yet
        meter.observe_frame(BattleFrameSample(
            battle_id='b1',
            logic_tick=0,
            units=(UnitSample(instance_id=10, unit_id='char_1035_wisdel', owner_seat=1, on_field=True),),
            enemies=(EnemySample(instance_id=900, enemy_id='enemy_boss', name='首领', hp=50000, max_hp=50000, is_boss=True),),
        ))
        # Tick 90 (3.0s): Idle waiting for enemies -> presence=3.0s, active=0
        meter.observe_frame(BattleFrameSample(
            battle_id='b1',
            logic_tick=90,
            units=(UnitSample(instance_id=10, unit_id='char_1035_wisdel', owner_seat=1, on_field=True),),
            enemies=(EnemySample(instance_id=900, enemy_id='enemy_boss', name='首领', hp=50000, max_hp=50000, is_boss=True),),
        ))
        # Tick 120 (4.0s): Deals 6000 physical + summon deals 3000 arts; stage trap deals 99999 true
        meter.observe_frame(BattleFrameSample(
            battle_id='b1',
            logic_tick=120,
            units=(
                UnitSample(instance_id=10, unit_id='char_1035_wisdel', owner_seat=1, on_field=True, physical=6000),
                UnitSample(instance_id=11, unit_id='token_10042_wisdel_soul', owner_seat=1, host_instance_id=10, is_summon=True, on_field=True, arts=3000),
                UnitSample(instance_id=88, unit_id='trap_042_altar', name='源石祭坛', is_device=True, true=99999),
            ),
            enemies=(EnemySample(instance_id=900, enemy_id='enemy_boss', name='首领', hp=5000, max_hp=50000, is_boss=True),),
        ))
        # Pause test: repeated identical logic_tick=120 must NOT advance presence or alter DPS
        snap_before_pause = meter.snapshot()
        meter.observe_frame(BattleFrameSample(
            battle_id='b1',
            logic_tick=120,
            units=(
                UnitSample(instance_id=10, unit_id='char_1035_wisdel', owner_seat=1, on_field=True, physical=6000),
                UnitSample(instance_id=11, unit_id='token_10042_wisdel_soul', owner_seat=1, host_instance_id=10, is_summon=True, on_field=True, arts=3000),
                UnitSample(instance_id=88, unit_id='trap_042_altar', name='源石祭坛', is_device=True, true=99999),
            ),
            enemies=(EnemySample(instance_id=900, enemy_id='enemy_boss', name='首领', hp=5000, max_hp=50000, is_boss=True),),
        ))
        snap_after_pause = meter.snapshot()
        self.assertEqual(snap_before_pause['operators'][0]['active_dps'], snap_after_pause['operators'][0]['active_dps'])
        self.assertEqual(snap_before_pause['operators'][0]['presence_seconds'], 4.0)

        # Trap isolated from team_total_damage and share_ratio
        self.assertEqual(snap_after_pause['team_total_damage'], 9000.0)
        self.assertEqual(len(snap_after_pause['stage_devices']), 1)
        self.assertEqual(snap_after_pause['stage_devices'][0]['total_damage'], 99999.0)
        op = snap_after_pause['operators'][0]
        self.assertEqual(op['name'], '维什戴尔')
        self.assertEqual(op['summon_damage'], 3000.0)
        self.assertEqual(op['share_ratio'], 1.0)
        # Future tail clipped at now=4.0s -> active window [3.0, 4.0] = 1.0s (NOT 2.5s!) -> 9000 / 1.0 = 9000 DPS
        self.assertEqual(op['active_seconds'], 1.0)
        self.assertEqual(op['active_dps'], 9000.0)
        # Unhooked fields stay honest None
        self.assertIsNone(op['shield_guarded'])
        self.assertIsNone(op['overkill_trimmed'])
        self.assertIsNone(op['mitigation_ratio'])

        # Tick 180 (6.0s): Host retreats (on_field=False), summon deals +1000 arts; boss respawns HP pool to 50000
        meter.observe_frame(BattleFrameSample(
            battle_id='b1',
            logic_tick=180,
            units=(
                UnitSample(instance_id=10, unit_id='char_1035_wisdel', owner_seat=1, on_field=False, physical=6000),
                UnitSample(instance_id=11, unit_id='token_10042_wisdel_soul', owner_seat=1, host_instance_id=10, is_summon=True, on_field=True, arts=4000),
            ),
            enemies=(EnemySample(instance_id=900, enemy_id='enemy_boss', name='首领', hp=50000, max_hp=50000, is_boss=True),),
        ))
        snap_retreated = meter.snapshot()
        self.assertEqual(snap_retreated['operators'][0]['total_damage'], 10000.0)
        self.assertEqual(snap_retreated['operators'][0]['presence_seconds'], 4.0)
        self.assertEqual(snap_retreated['enemy_pool']['respawn_resets'], 1)

        # Prep-phase defense telemetry retention in ArenaTelemetryCoordinator
        coord = ArenaTelemetryCoordinator()
        coord.accept_battle_frame(
            BattleFrameSample(
                battle_id='r3_def',
                logic_tick=60,
                units=(UnitSample(instance_id=1, unit_id='char_4133_logos', owner_seat=2, arts=12000),),
            ),
            in_stronghold=True,
            mode_id='mode_multi_hard',
            round_number=3,
            phase='self',
        )
        coord.accept_battle_frame(None, in_stronghold=True)
        report = {
            'capture': {'match': 1, 'round': 4, 'self': 2},
            'rounds': {4: {'phase': 'prep'}},
            'battle_config': {'mode_id': 'mode_multi_hard'},
        }
        # Clear active meter to simulate entering R4 shop where battle controller is destroyed
        coord._active_meter = None
        enriched = coord.enrich_report(report)
        self.assertEqual(enriched['telemetry']['retained_round'], 3)
        self.assertEqual(enriched['telemetry']['operators'][0]['name'], '逻各斯')

    def test_protocol_squad_lineups_and_boss_attacker_operator_mapping(self):
        stats = MatchStats()
        stats.set_players({1: 'Alpha', 2: 'Bravo'})
        stats.set_roster_squads({
            2: [
                {'chess_id': 'chess_char_6_24_a', 'char_id': 'char_1035_wisdel', 'bonds': ('sargonShip',), 'is_banned': False},
                {'chess_id': 'chess_char_6_08_a', 'char_id': 'char_4133_logos', 'bonds': ('arcaneShip',), 'is_banned': True},
            ]
        })
        stats.set_shops([
            {'seat': 2, 'round': 14, 'shop_level': 6, 'skill_id': 'band_kalts', 'pieces': {501: 1035}, 'positions': {501: 12}}
        ])
        stats.set_phase(14, 'boss')
        stats.add_step(14, 1, ((3, (48000, 501, 1, 2)),), uplink=True, uid=2)
        snap = stats.snapshot()
        self.assertEqual(snap['lineups'][2]['shop_level'], 6)
        self.assertEqual(snap['lineups'][2]['strategist'], '凯尔希')
        self.assertEqual(snap['lineups'][2]['squad'][0]['name'], '维什戴尔')
        hit = snap['rounds'][14]['boss_uplink_rows'][0]
        self.assertEqual(hit['char_id'], 'char_1035_wisdel')
        self.assertEqual(hit['operator_name'], '维什戴尔')

    def test_guarded_pc_inspector_reads_clean_frame_and_discards_torn_frame(self):
        from electron.prts_battle_core.pc_inspector import FieldLayout, PcBattleInspector

        mem = _SyntheticMemory()
        layout = FieldLayout(build_tag='*', controller_rva=0x1000)
        ctrl = 0x20000000
        mem.write(mem.base + layout.controller_rva, struct.pack('<Q', ctrl))
        mem.write(ctrl + layout.logic_tick_offset, struct.pack('<i', 150))
        stage_str = mem.write_il2cpp_str(0x20001000, 'main_14-21')
        mem.write(ctrl + layout.stage_id_offset, struct.pack('<Q', stage_str))

        # 1 unit in list
        ulist = 0x20002000
        uarr = 0x20002100
        u0 = 0x20003000
        stats_ptr = 0x20003200
        cid_str = mem.write_il2cpp_str(0x20003400, 'char_4116_blkkgt')
        name_str = mem.write_il2cpp_str(0x20003600, '锏')
        mem.write(ctrl + layout.unit_list_offset, struct.pack('<Q', ulist))
        mem.write(ctrl + layout.enemy_list_offset, struct.pack('<Q', 0))
        mem.write(ulist + layout.list_items_offset, struct.pack('<Q', uarr))
        mem.write(ulist + layout.list_size_offset, struct.pack('<i', 1))
        mem.write(uarr + layout.array_first_offset, struct.pack('<Q', u0))
        mem.write(u0 + layout.unit_instance_id_offset, struct.pack('<i', 7))
        mem.write(u0 + layout.unit_char_id_offset, struct.pack('<Q', cid_str))
        mem.write(u0 + layout.unit_name_offset, struct.pack('<Q', name_str))
        mem.write(u0 + layout.unit_seat_offset, struct.pack('<i', 1))
        mem.write(u0 + layout.unit_flags_offset, struct.pack('<I', 1))
        mem.write(u0 + layout.unit_host_inst_offset, struct.pack('<i', 0))
        mem.write(u0 + layout.unit_stats_offset, struct.pack('<Q', stats_ptr))
        mem.write(stats_ptr + layout.stats_channels_offset, struct.pack('<5d', 45000.0, 0.0, 0.0, 0.0, 0.0))

        inspector = PcBattleInspector(layout_registry={'*': layout}, source_factory=lambda: mem)
        frame = inspector.poll()
        self.assertIsNotNone(frame)
        self.assertEqual(inspector.status, 'active')
        self.assertEqual(frame.stage_id, 'main_14-21')
        self.assertEqual(frame.units[0].name, '锏')
        self.assertEqual(frame.units[0].physical, 45000.0)

        # Simulate mid-read frame mutation (tick jumps by +10 while reading stats) -> must be discarded as torn!
        def mutate_mid_poll():
            mem.write(ctrl + layout.logic_tick_offset, struct.pack('<i', 160))

        mem.hook_on_address[stats_ptr + layout.stats_channels_offset] = mutate_mid_poll
        torn = inspector.poll()
        self.assertIsNone(torn)
        self.assertEqual(inspector.torn_reads, 1)

    def test_quick_mode_r9_boss_capture_and_protocol_telemetry(self):
        from electron.prts_battle_core.combat_meter import ArenaTelemetryCoordinator

        analyzer = Analyzer()
        analyzer.accept(segment(OLD, 1, syn=True), 'up')
        # Mode: mode_single_funny (极速模拟, R9 Boss)
        opening_event = {
            **phase(8, 'self', seed=99),
            'mode_id': 'mode_single_funny',
            'players': {1: '单人玩家'},
            'boss_id': 'boss_3',
        }
        analyzer._record_event(analyzer.connections[OLD], OLD, 300, opening_event)
        # R9 boss phase + official rank (op=20, chess_id=4 -> 黑键 char_4046_ebnhlz) + ratio + terminal
        analyzer._record_event(analyzer.connections[OLD], OLD, 302, {
            **phase(9, 'boss'),
            'boss_hp': 4200000,
        })
        analyzer._record_event(analyzer.connections[OLD], OLD, 348, {
            'kind': 'step',
            'steps': ((1, ((20, (1, 4, 180000, 1, 2, 95000)),)),),
        })
        analyzer._record_event(analyzer.connections[OLD], OLD, 366, {
            'kind': 'boss_ratio', 'uid': 1, 'ratio': 0.2,
        })
        analyzer._record_event(analyzer.connections[OLD], OLD, 302, {
            **phase(9, 'end'),
            'runtime': {1: 275000},
            'boss_hp': 4200000,
            'boss_records_raw': ((False, True),),
        })
        snap = analyzer.snapshot()
        self.assertEqual(snap['boss_rounds'], [9])
        self.assertEqual(snap['defeated_boss_rounds'], [9])
        self.assertEqual(snap['battle_config']['mode_name'], '极速模拟')
        r9 = snap['rounds'][9]
        self.assertEqual(r9['boss_damage'], {1: 275000})
        self.assertEqual(r9['boss_official'][0]['operator_name'], '黑键')
        self.assertEqual(r9['boss_official'][1]['operator_name'], '车尔尼')
        self.assertEqual(analyzer.boss_events['unassigned'], 0)

        coord = ArenaTelemetryCoordinator()
        enriched = coord.enrich_report(snap)
        ops = enriched['telemetry']['operators']
        self.assertEqual(ops[0]['name'], '黑键')
        self.assertEqual(ops[0]['total_damage'], 180000.0)
        self.assertEqual(ops[1]['name'], '车尔尼')

    def test_eliminated_seat_returns_cards_to_deck_pool_and_blocks_spectator_leaks(self):
        analyzer = Analyzer()
        analyzer.accept(segment(OLD, 1, syn=True), 'up')
        conn = analyzer.connections[OLD]
        analyzer._record_event(conn, OLD, 300, {
            **phase(5, 'prep', seed=55),
            'players': {1: '我', 2: '队友2', 3: '队友3', 4: '队友4'},
            'squads': {
                1: [
                    {'chess_id': 'chess_char_4_01_a', 'char_id': 'char_4046_ebnhlz', 'bonds': ('leithanienShip',), 'is_banned': False},
                    {'chess_id': 'chess_char_1_09_a', 'char_id': 'char_4166_varkis', 'bonds': ('minosShip',), 'is_banned': False},
                ],
            },
            'shops': [
                {'seat': 1, 'round': 5, 'shop_level': 4, 'skill_id': 'aceffect_band_22', 'pieces': {10: 4}, 'positions': {10: 3, 20: 5, 999: 8}, 'equips': {20: 313}, 'traps': {}, 'shop': [{'slot': 0, 'price': 2, 'chess_id': 4, 'frozen': 0}]},
                {'seat': 2, 'round': 5, 'shop_level': 4, 'skill_id': 'aceffect_band_22', 'pieces': {11: 5}, 'positions': {11: 3}, 'equips': {}, 'traps': {}, 'shop': []},
            ],
            'player_status': {1: {'hp': 10, 'finished': True}, 2: {'hp': 5, 'finished': True}, 3: {'hp': 15, 'finished': True}, 4: {'hp': 20, 'finished': True}},
        })
        snap_alive = analyzer.snapshot()
        self.assertEqual(snap_alive['lineups'][1]['strategist'], '阿米娅·众志合一')
        self.assertEqual(snap_alive['lineups'][1]['piece_count'], 1)
        self.assertEqual(snap_alive['lineups'][1]['deployed_count'], 1)
        self.assertEqual(len(snap_alive['lineups'][1]['deployed']), 1)
        self.assertEqual(snap_alive['lineups'][1]['deployed'][0]['name'], '黑键')
        self.assertEqual(snap_alive['lineups'][1]['equips'][0]['name'], '维式重锤')
        ebn_alive = next(o for o in snap_alive['deck_pool']['operators'] if o['char_id'] == 'char_4046_ebnhlz')
        # One normal and one elite remove four copies from the multiplayer tier-4 pool.
        self.assertEqual(ebn_alive['taken_total'], 4)
        self.assertEqual(ebn_alive['remaining'], 28)

        # Round 6 prep: Seat 2 is eliminated (hp=0 -> eliminated at R5); Seat 2's golden copy returns to pool!
        analyzer._record_event(conn, OLD, 302, {
            **phase(6, 'prep'),
            'player_status': {1: {'hp': 3, 'finished': True}, 2: {'hp': 0, 'finished': True}, 3: {'hp': 8, 'finished': True}, 4: {'hp': 13, 'finished': True}},
        })
        analyzer._record_event(conn, OLD, 302, {
            **phase(6, 'settle', escaped=(1,)),
            'player_status': {1: {'hp': 0, 'finished': True}, 2: {'hp': 0, 'finished': True}, 3: {'hp': 8, 'finished': True}, 4: {'hp': 13, 'finished': True}},
        })
        # Round 7 spectator self_finish must be ignored since self (seat 1) died at R6
        analyzer._record_event(conn, OLD, 311, settle(7, 12))
        snap_after = analyzer.snapshot()
        self.assertEqual(snap_after['eliminated'][2], 5)
        self.assertEqual(snap_after['eliminated'][1], 6)
        self.assertNotIn(2, snap_after['rounds'][6]['leaks'])
        self.assertNotIn(7, snap_after['rounds'])
        ebn_after = next(o for o in snap_after['deck_pool']['operators'] if o['char_id'] == 'char_4046_ebnhlz')
        self.assertEqual(ebn_after['taken_total'], 0)
        self.assertEqual(ebn_after['remaining'], 32)

    def test_cross_seat_diy_chess_resolution_and_official_collision_guard(self):
        stats = MatchStats()
        stats.set_players({1: 'Alpha', 2: 'Bravo', 4: 'Delta'})
        # Seat 4 brought 赤刃明霄陈 in chess_char_5_diy1_a (#286 normal / #298 golden);
        # Seat 2 bought it from the shared 4-player pool without having it in Seat 2's own squad.
        stats.set_roster_squads({
            2: [
                {'chess_id': 'chess_char_5_21_a', 'char_id': 'char_4228_closur', 'bonds': ('rhodes',), 'is_banned': False},
            ],
            4: [
                {'chess_id': 'chess_char_5_diy1_a', 'char_id': 'char_1050_chen3', 'bonds': ('yan',), 'is_banned': False},
            ],
        })
        # Even if seat 2 happens to have a board inst_id == 300 colliding with chess_id 300,
        # official=True must resolve chess identifier 300 directly instead of looking up pieces[300].
        stats.set_shops([
            {
                'seat': 2,
                'round': 14,
                'shop_level': 5,
                'pieces': {300: 216, 701: 288, 702: 300},
                'positions': {300: 1, 701: 2, 702: 3},
                'equips': {},
                'traps': {},
                'shop': [{'slot': 0, 'price': 5, 'chess_id': 288, 'frozen': 0}],
            },
        ])
        stats.set_phase(14, 'boss')
        stats.add_step(14, 1, [(20, (2, 300, 7528000, 2, 288, 1047000))], uplink=False)
        snap = stats.snapshot()
        official = snap['rounds'][14]['boss_official']
        self.assertEqual(official[0]['char_id'], 'char_1050_chen3')
        self.assertEqual(official[0]['operator_name'], '赤刃明霄陈')
        self.assertEqual(official[1]['char_id'], 'char_1050_chen3')
        self.assertEqual(official[1]['operator_name'], '赤刃明霄陈')
        dep_names = [u['name'] for u in snap['lineups'][2]['deployed']]
        self.assertIn('赤刃明霄陈', dep_names)
        self.assertEqual(snap['lineups'][2]['shop_goods'][0]['name'], '赤刃明霄陈')

    def test_protocol_telemetry_merges_official_and_uplink_without_dropping_seats_or_double_counting(self):
        from electron.prts_battle_core.combat_meter import build_protocol_telemetry

        snap = {
            'battle_config': {'mode_id': 'mode_multi_abyss', 'boss_id': 'boss_r14', 'hidden_boss_id': 'boss_r15'},
            'boss_rounds': [14, 15],
            'defeated_boss_rounds': [],
            'rounds': {
                14: {
                    'phase': 'boss',
                    'boss_hp': 13_890_000,
                    'boss_official': [
                        {'player': 1, 'identifier': 266, 'damage': 4_500_000, 'char_id': 'char_1035_wisdel', 'operator_name': '维什戴尔'},
                        {'player': 4, 'identifier': 300, 'damage': 6_200_000, 'char_id': 'char_1050_chen3', 'operator_name': '赤刃明霄陈'},
                        {'player': 4, 'identifier': 288, 'damage': 800_000, 'char_id': 'char_1050_chen3', 'operator_name': '赤刃明霄陈'},
                    ],
                    'boss_uplink_rows': [
                        {'player': 1, 'attacker': 101, 'source': 1, 'damage': 4_100_000, 'char_id': 'char_1035_wisdel', 'operator_name': '维什戴尔'},
                        {'player': 4, 'attacker': 401, 'source': 1, 'damage': 7_600_000, 'char_id': 'char_1050_chen3', 'operator_name': '赤刃明霄陈'},
                        {'player': 2, 'attacker': 201, 'source': 0, 'damage': 2_100_000, 'char_id': 'char_1050_chen3', 'operator_name': '赤刃明霄陈'},
                        {'player': 2, 'attacker': 201, 'source': 1, 'damage': 1_400_000, 'char_id': 'char_1050_chen3', 'operator_name': '赤刃明霄陈'},
                        {'player': 3, 'attacker': 301, 'source': 1, 'damage': 2_900_000, 'char_id': 'char_4133_logos', 'operator_name': '逻各斯'},
                        {'player': 3, 'attacker': -1, 'source': 3, 'damage': 450_000, 'char_id': '__env__', 'operator_name': '非单卡/同步伤害'},
                        {'player': 2, 'attacker': -1, 'source': 3, 'damage': 1_992_000, 'char_id': '__env__', 'operator_name': '灼燃/策略效果'},
                    ],
                },
            },
        }
        tele = build_protocol_telemetry(snap)
        self.assertIsNotNone(tele)
        r14 = tele['rounds']['14']
        by_seat_cid = {(op['seat'], op['char_id']): op for op in r14['operators']}
        self.assertEqual(len(by_seat_cid), 4)
        self.assertEqual(by_seat_cid[(4, 'char_1050_chen3')]['total_damage'], 7_600_000.0)
        self.assertEqual(by_seat_cid[(1, 'char_1035_wisdel')]['total_damage'], 4_500_000.0)
        self.assertEqual(by_seat_cid[(2, 'char_1050_chen3')]['total_damage'], 3_500_000.0)
        self.assertEqual(by_seat_cid[(3, 'char_4133_logos')]['total_damage'], 2_900_000.0)
        self.assertNotIn((3, '__env__'), by_seat_cid)
        self.assertNotIn((2, '__env__'), by_seat_cid)
        self.assertEqual(r14['team_total_damage'], 18_500_000.0)
        self.assertEqual(tele['team_total_damage'], 18_500_000.0)


def process_map(names):
    return {pid: (exe, 0) for pid, exe in names.items()}


class MumuCaptureDetectionTests(unittest.TestCase):
    def test_ldplayer_14_nat_owns_tcp_but_parallel_virtualbox_does_not(self):
        import ctypes as ct
        import socket
        from electron.prts_battle_core import windows_capture as capture

        processes = {
            301: ('dnplayer.exe', 1), 302: ('Ld9BoxSVC.exe', 1), 303: ('Ld9BoxHeadless.exe', 302),
            304: ('VBoxNetNAT.exe', 302), 401: ('VBoxSVC.exe', 1), 402: ('VBoxNetNAT.exe', 401),
        }
        # TCP_TABLE_OWNER_PID_CONNECTIONS: same remote server, different local ports / owners.
        def row(local_port, pid):
            return (struct.pack('<I4s', 5, socket.inet_aton(OLD[0][0])) + struct.pack('!H2x', local_port)
                    + socket.inet_aton(OLD[1][0]) + struct.pack('!H2x', OLD[1][1]) + struct.pack('<I', pid))

        table = struct.pack('<I', 3) + row(40001, 304) + row(40002, 402) + row(5555, 304)

        def read_table(buf, size, *_):
            if buf is None:
                size._obj.value = len(table)
                return 122
            ct.memmove(buf, table, len(table))
            return 0

        with patch.object(ct, 'windll', create=True) as dll, patch.object(capture, '_process_image_path') as path:
            dll.iphlpapi.GetExtendedTcpTable.side_effect = read_table
            client, pids, _ = capture.resolve_capture_target(processes, None)
            self.assertEqual(('ldplayer', {301, 302, 303, 304}), (client, pids))
            self.assertEqual({OLD}, capture.game_connections(pids, exclude_mumu_control=True))
            path.assert_not_called()

    def test_ld14_and_mumu_nat_require_the_selected_family_and_an_active_instance(self):
        from electron.prts_battle_core import windows_capture as capture

        ld = {
            1: ('Ld14BoxHeadless.exe', 2), 2: ('Ld14BoxSVC.exe', 0), 3: ('Ld14BoxNetDHCP.exe', 2),
            4: ('helper.exe', 2), 5: ('VBoxNetNAT.exe', 4), 6: ('Ld14BoxNetNAT.exe', 2),
        }
        mumu = {
            11: ('MuMuNxDevice.exe', 12), 12: ('MuMuNxService.exe', 0), 13: ('NemuSvc.exe', 0),
            14: ('MuMuVMMNetNAT.exe', 12), 15: ('VBoxNetNAT.exe', 13), 16: ('NemuNetNAT.exe', 13),
        }
        noise = {pid: (exe, 2) for pid, exe in enumerate((
            'dnmultiplayer.exe', 'ldnews.exe', 'ld14boxsvc.exe.bak', 'ld14boxupdater.exe', 'ldconsole.exe',
            'MuMuManager.exe', 'MuMuNxMainUpdater.exe', 'MuMuCLI.exe', 'adb.exe', 'vmcompute.exe',
            'VBoxNetNATUpdater.exe', 'MuMuNetNATNews.exe',
        ), 100)}
        with patch.object(capture, '_process_image_path') as path:
            self.assertEqual(('ldplayer', {1, 2, 3, 5, 6}, None), capture.resolve_capture_target(ld | noise, None))
            self.assertEqual(('mumu', set(mumu), None), capture.resolve_capture_target(ld | mumu | noise, None))
            self.assertEqual(('pc', {20}, None), capture.resolve_capture_target(ld | mumu | {20: ('arknights.exe', 0)}, None))
            services = {pid: mumu[pid] for pid in (12, 13, 14, 15)}
            self.assertEqual(('none', set(), None), capture.resolve_capture_target(services, None))
            path.assert_not_called()

    def test_orphan_nat_path_requires_exact_family_directory_and_image(self):
        from electron.prts_battle_core import windows_capture as capture

        paths = {
            2: r'C:\Program Files\ldplayer9box\VBoxNetNAT.exe',
            3: r'D:\LDPlayer\LDPlayer14\bin\VBoxNetNAT.exe',
            4: r'C:\Program Files\Netease\MuMuPlayer-12.0\vmm\VBoxNetNAT.exe',
            5: r'C:\Program Files\Oracle\VirtualBox\VBoxNetNAT.exe',
            6: r'D:\notldplayer9box\VBoxNetNAT.exe',
            7: r'D:\ldplayer9box-backup\VBoxNetNAT.exe',
            8: r'D:\ldplayer9box\unrelated.exe',
            9: '',
            10: r'ldplayer9box\VBoxNetNAT.exe',
        }
        orphans = {pid: ('vboxnetnat.exe', 999) for pid in paths}
        orphans[9] = ('vboxnetnat.exe', 9)  # PID reuse can form a cycle.
        with patch.object(capture, '_process_image_path', side_effect=paths.__getitem__):
            for player, expected in [('dnplayer.exe', {1, 2, 3}), ('mumuplayer.exe', {1, 4})]:
                _, pids, _ = capture.resolve_capture_target({1: (player, 0)} | orphans, None)
                self.assertEqual(expected, pids)

    def test_nat_image_access_denied_does_not_admit_pid_or_leak_handle(self):
        import ctypes as ct
        from electron.prts_battle_core import windows_capture as capture

        processes = {1: ('dnplayer.exe', 0), 2: ('vboxnetnat.exe', 42)}
        with patch.object(ct, 'windll', create=True) as dll:
            kernel = dll.kernel32
            kernel.OpenProcess.side_effect = [0, 123]
            kernel.QueryFullProcessImageNameW.return_value = 0
            for _ in range(2):
                self.assertEqual(('ldplayer', {1}, None), capture.resolve_capture_target(processes, None))
            kernel.CloseHandle.assert_called_once_with(123)

    def test_capture_diagnostic_tracks_filtered_connections_without_window_or_process_details(self):
        from electron.prts_battle_core import windows_capture as capture

        processes = {1: ('dnplayer.exe', 0), 2: ('vboxnetnat.exe', 1)}
        win = {'title': 'Private window', 'x': 10, 'y': 20, 'width': 800, 'height': 600}
        diagnostics = io.StringIO()
        with patch.object(capture, 'list_process_map', return_value=processes), \
             patch.object(capture, 'find_ldplayer_arknights_window', return_value=win), \
             patch.object(capture, 'game_connections', side_effect=[set(), set(), {OLD}, OSError(), set()]) as lookup, \
             patch.object(capture, 'local_ipv4', return_value={OLD[0][0]}), \
             patch.object(capture, 'monotonic', side_effect=[0, 0.3, 0.6, 0.9, 1.2]), \
             patch.object(capture, 'open_receiver'), patch.object(capture, 'select', return_value=([], [], [])), \
             redirect_stderr(diagnostics):
            stream = segments(Event(), lambda _: None)
            try:
                self.assertEqual([None] * 5, [next(stream) for _ in range(5)])
            finally:
                stream.close()
            lookup.assert_called_with({1, 2}, exclude_mumu_control=True)
        self.assertEqual([
            'PRTS_CAPTURE_CONNECTIONS ldplayer 0', 'PRTS_CAPTURE_SOURCE winsock',
            'PRTS_CAPTURE_CONNECTIONS ldplayer 1', 'PRTS_CAPTURE_CONNECTIONS none 0',
            'PRTS_CAPTURE_CONNECTIONS ldplayer 0',
        ], diagnostics.getvalue().splitlines())

    def test_resolve_capture_target_prioritizes_pc_and_detects_mumu_instance_launch(self):
        from electron.prts_battle_core.windows_capture import resolve_capture_target

        win = {'title': 'MuMu安卓设备-1', 'x': 100, 'y': 60, 'width': 1280, 'height': 720}
        # 1. PC Arknights.exe + MuMu running simultaneously -> must pick PC
        both_map = process_map({101: 'arknights.exe', 202: 'mumunxdevice.exe', 203: 'mumuvmmheadless.exe'})
        self.assertEqual(resolve_capture_target(both_map, win), ('pc', {101}, None))

        # 2. MuMu 12 v5 device running with instance-name title -> picks MuMu PIDs + window bounds
        mumu_running = process_map({202: 'MuMuNxDevice.exe', 203: 'MuMuNxMain.exe', 205: 'MuMuNxSVC.exe', 204: 'explorer.exe'})
        self.assertEqual(resolve_capture_target(mumu_running, win), ('mumu', {202, 203, 205}, win))

        # 3. MuMu emulator instance minimized (window=None) -> keeps MuMu capture alive without dropping
        self.assertEqual(resolve_capture_target(mumu_running, None), ('mumu', {202, 203, 205}, None))

        # 4. Only MuMu launcher / background services running without any emulator instance -> does NOT misdetect
        launcher_only = process_map({203: 'MuMuNxMain.exe', 205: 'MuMuNxSVC.exe', 204: 'explorer.exe'})
        self.assertEqual(resolve_capture_target(launcher_only, None), ('none', set(), None))

        # 5. Legacy launcher process with active Stronghold traffic -> keeps MuMu capture alive
        self.assertEqual(
            resolve_capture_target(launcher_only, None, has_mumu_traffic=True),
            ('mumu', {203, 205}, None),
        )

    def test_select_best_mumu_window_prefers_arknights_title_and_falls_back_to_instance_window(self):
        from electron.prts_battle_core.windows_capture import _select_best_mumu_window

        candidates = [
            ('mumuplayer.exe', '明日方舟', 0, 0, 1600, 900, 20, 400),
            ('mumuplayer.exe', '明日方舟', 0, 0, 1280, 720, 22, 440),
        ]
        self.assertEqual(_select_best_mumu_window(candidates, 440)['target'], {'pid': 22, 'hwnd': 440})
        self.assertEqual(_select_best_mumu_window(candidates, 404)['target'], {'pid': 20, 'hwnd': 400})

        # 1. MuMu 12 v5 tab-bar UI keeps Win32 title as `MuMu安卓设备-1` -> must match device window, not launcher hub
        picked = _select_best_mumu_window([
            ('mumunxmain.exe', 'MuMu模拟器12', 0, 0, 1440, 900),
            ('mumunxdevice.exe', 'MuMu多开器', 0, 0, 1600, 900),
            ('mumunxdevice.exe', 'MuMu安卓设备-1', 40, 80, 1280, 720),
            ('mumunxdevice.exe', '', 0, 0, 1920, 1080),
        ])
        self.assertEqual(picked, {'title': 'MuMu安卓设备-1', 'x': 40, 'y': 80, 'width': 1280, 'height': 720})

        # 2. Explicit Arknights / 明日方舟 title still wins over a larger generic instance window
        preferred = _select_best_mumu_window([
            ('mumunxdevice.exe', 'MuMu安卓设备-2', 0, 0, 1600, 900),
            ('mumuplayer.exe', '明日方舟 - MuMu模拟器12', 80, 60, 1280, 720),
        ])
        self.assertEqual(preferred, {'title': '明日方舟 - MuMu模拟器12', 'x': 80, 'y': 60, 'width': 1280, 'height': 720})

        # 3. Launcher-only window without Arknights title is ignored
        self.assertIsNone(_select_best_mumu_window([
            ('mumunxmain.exe', 'MuMu游戏中心', 0, 0, 1280, 720),
            ('mumunxdevice.exe', 'Mini', 0, 0, 200, 120),
        ]))

    def test_parse_tcp_table_filters_mumu_control_ports_and_keeps_stronghold_ports(self):
        import socket
        from electron.prts_battle_core.windows_capture import _parse_tcp_table

        def row(state: int, lip: str, lport: int, rip: str, rport: int, pid: int) -> bytes:
            return (
                struct.pack('<I4s', state, socket.inet_aton(lip))
                + struct.pack('!H2x', lport)
                + socket.inet_aton(rip)
                + struct.pack('!H2x', rport)
                + struct.pack('<I', pid)
            )

        rows = [
            row(5, '127.0.0.1', 50100, '127.0.0.1', 8443, 203),      # loopback
            row(5, '192.168.1.10', 50101, '192.168.1.10', 5037, 203), # ADB 5037
            row(5, '192.168.1.10', 50102, '192.168.1.10', 5555, 203), # ADB 5555
            row(5, '192.168.1.10', 50104, '192.168.1.10', 5557, 203), # Multi-instance ADB 5557
            row(5, '192.168.1.10', 50103, '192.168.1.10', 7555, 203), # MuMu control 7555
            row(5, '192.168.1.10', 16416, '192.168.1.10', 16384, 203), # MuMu range 16384-16500
            row(5, '10.0.2.15', 43210, '203.0.113.8', 8443, 203),    # Stronghold 8443
            row(5, '198.18.0.1', 49801, '106.14.87.204', 6101, 203), # MuMu Stronghold 6101
        ]
        buf = struct.pack('<I', len(rows)) + b''.join(rows)

        all_conns = _parse_tcp_table(buf, {203}, exclude_mumu_control=False)
        self.assertEqual(len(all_conns), 8)

        filtered = _parse_tcp_table(buf, {203}, exclude_mumu_control=True)
        self.assertEqual(filtered, {
            (('10.0.2.15', 43210), ('203.0.113.8', 8443)),
            (('198.18.0.1', 49801), ('106.14.87.204', 6101)),
        })

    def test_looks_like_stronghold_segment_defers_6101_frames_and_syn_without_https_noise(self):
        from electron.prts_battle_core.windows_capture import _looks_like_stronghold_segment

        # Port 6101 & 8443 are deferred
        self.assertTrue(_looks_like_stronghold_segment(
            Segment(0.0, ('198.18.0.1', 49801), ('106.14.87.204', 6101), b'', 1, False, True, False, False)
        ))
        self.assertTrue(_looks_like_stronghold_segment(
            Segment(0.0, ('192.0.2.1', 40001), ('192.0.2.2', 8443), b'', 1, False, True, False, False)
        ))
        # Stronghold V3_1 heartbeat / scene frame on any non-standard port is deferred
        heartbeat = struct.pack('!II', 12, 1) + bytes(12)
        self.assertTrue(_looks_like_stronghold_segment(
            Segment(0.0, ('198.18.0.1', 50000), ('198.51.100.9', 19001), heartbeat, 1, False, True, False, False)
        ))
        # Initial outbound SYN to non-web game port is deferred; HTTPS 443 SYN / TLS data is NOT deferred
        self.assertTrue(_looks_like_stronghold_segment(
            Segment(0.0, ('198.18.0.1', 50001), ('198.51.100.9', 19001), b'', 1, True, False, False, False)
        ))
        self.assertFalse(_looks_like_stronghold_segment(
            Segment(0.0, ('198.18.0.1', 50002), ('198.51.100.9', 443), b'\x16\x03\x03\x00\x20' + bytes(16), 1, False, True, False, False)
        ))
        self.assertFalse(_looks_like_stronghold_segment(
            Segment(0.0, ('198.18.0.1', 50003), ('198.51.100.9', 443), b'', 1, True, False, False, False)
        ))

    def test_segments_emits_mumu_source_callback(self):
        stopped = Event()
        sources = []
        win = {'title': 'MuMu安卓设备-1', 'x': 80, 'y': 40, 'width': 1280, 'height': 720}
        with patch('electron.prts_battle_core.windows_capture.list_process_map', return_value={202: ('mumunxdevice.exe', 0)}), \
             patch('electron.prts_battle_core.windows_capture.find_mumu_arknights_window', return_value=win), \
             patch('electron.prts_battle_core.windows_capture.game_connections', return_value={OLD}), \
             patch('electron.prts_battle_core.windows_capture.monotonic', return_value=0.0), \
             patch('electron.prts_battle_core.windows_capture.open_receiver'), \
             patch('electron.prts_battle_core.windows_capture.select', return_value=([], [], [])), \
             redirect_stderr(io.StringIO()):
            stream = segments(stopped, lambda _: None, on_source=sources.append)
            try:
                self.assertIsNone(next(stream))
            finally:
                stream.close()
        self.assertEqual(sources, [{'client': 'mumu', 'mumuWindow': win}])

    def test_ldplayer_9_5_4_detection_priority_hub_exclusion_and_port_5554_filter(self):
        import socket
        from electron.prts_battle_core.windows_capture import (
            _is_mumu_control_port,
            _parse_tcp_table,
            _select_best_ldplayer_window,
            resolve_capture_target,
        )

        ld_win = {'title': '雷电模拟器', 'x': 120, 'y': 60, 'width': 1280, 'height': 720}
        mumu_win = {'title': 'MuMu安卓设备-1', 'x': 40, 'y': 40, 'width': 1280, 'height': 720}

        # 1. LDPlayer 9 / 5 / 4 process recognition (strictly excludes dnmultiplayer(ex).exe and ldnews.exe)
        ld9_map = process_map({301: 'dnplayer.exe', 302: 'Ld9BoxHeadless.exe', 303: 'Ld9BoxSVC.exe', 304: 'Ld9BoxNetDHCP.exe', 305: 'dnmultiplayerex.exe', 306: 'ldnews.exe'})
        self.assertEqual(resolve_capture_target(ld9_map, None, ldplayer_window=ld_win), ('ldplayer', {301, 302, 303, 304}, ld_win))

        ld5_map = process_map({311: 'dnplayer.exe', 312: 'LdVBoxHeadless.exe', 313: 'LdVBoxSVC.exe', 314: 'dnmultiplayer.exe'})
        self.assertEqual(resolve_capture_target(ld5_map, None, ldplayer_window=None), ('ldplayer', {311, 312, 313}, None))

        ld4_map = process_map({321: 'dnplayer.exe', 322: 'LdBoxHeadless.exe', 323: 'LdBoxSVC.exe'})
        self.assertEqual(resolve_capture_target(ld4_map, None, ldplayer_window=ld_win), ('ldplayer', {321, 322, 323}, ld_win))

        # 2. Multi-instance launcher / news / service-only without active instance must NOT misdetect
        launcher_only = process_map({305: 'dnmultiplayerex.exe', 306: 'ldnews.exe', 303: 'Ld9BoxSVC.exe'})
        self.assertEqual(resolve_capture_target(launcher_only, None, ldplayer_window=None), ('none', set(), None))
        self.assertEqual(
            resolve_capture_target({303: ('Ld9BoxSVC.exe', 0)}, None, has_ldplayer_traffic=True),
            ('ldplayer', {303}, None),
        )

        # 3. Priority strictly PC > MuMu > LDPlayer > none
        all_map = process_map({101: 'Arknights.exe', 202: 'MuMuNxDevice.exe', 301: 'dnplayer.exe', 302: 'Ld9BoxHeadless.exe'})
        self.assertEqual(resolve_capture_target(all_map, mumu_win, ldplayer_window=ld_win), ('pc', {101}, None))
        mumu_and_ld = process_map({202: 'MuMuNxDevice.exe', 301: 'dnplayer.exe', 302: 'Ld9BoxHeadless.exe'})
        self.assertEqual(resolve_capture_target(mumu_and_ld, mumu_win, ldplayer_window=ld_win), ('mumu', {202}, mumu_win))

        # 4. _select_best_ldplayer_window excludes hubs & non-dnplayer processes, prefers Arknights title
        self.assertEqual(
            _select_best_ldplayer_window([
                ('dnmultiplayerex.exe', '雷电多开器 - 明日方舟', 0, 0, 1600, 900),
                ('ldnews.exe', '明日方舟攻略', 0, 0, 1280, 720),
                ('dnplayer.exe', '雷电多开器', 0, 0, 1400, 800),
                ('dnplayer.exe', '雷电游戏中心', 0, 0, 1400, 800),
                ('dnplayer.exe', '雷电圈', 0, 0, 1400, 800),
                ('dnplayer.exe', 'LDMultiPlayer', 0, 0, 1400, 800),
                ('dnplayer.exe', 'LDStore', 0, 0, 1400, 800),
                ('dnplayer.exe', '雷电模拟器', 120, 60, 1280, 720),
            ]),
            ld_win,
        )
        self.assertEqual(
            _select_best_ldplayer_window([
                ('dnplayer.exe', '雷电模拟器-1', 0, 0, 1600, 900),
                ('dnplayer.exe', 'LDPlayer - Arknights', 100, 50, 1280, 720),
            ]),
            {'title': 'LDPlayer - Arknights', 'x': 100, 'y': 50, 'width': 1280, 'height': 720},
        )
        self.assertIsNone(_select_best_ldplayer_window([
            ('dnmultiplayer.exe', '雷电多开器', 0, 0, 1280, 720),
            ('dnplayer.exe', '雷电游戏中心', 0, 0, 1280, 720),
            ('dnplayer.exe', 'Mini', 0, 0, 200, 150),
        ]))

        # 5. Control port 5554 (LDPlayer Console) & 5555 (ADB) filtered; game ports preserved
        self.assertTrue(_is_mumu_control_port(5554))
        self.assertTrue(_is_mumu_control_port(5555))
        self.assertTrue(_is_mumu_control_port(5556))

        def row(state: int, lip: str, lport: int, rip: str, rport: int, pid: int) -> bytes:
            return (
                struct.pack('<I4s', state, socket.inet_aton(lip))
                + struct.pack('!H2x', lport)
                + socket.inet_aton(rip)
                + struct.pack('!H2x', rport)
                + struct.pack('<I', pid)
            )

        rows = [
            row(5, '192.168.1.10', 50100, '192.168.1.10', 5554, 302), # LDPlayer console 5554
            row(5, '192.168.1.10', 50101, '192.168.1.10', 5555, 302), # LDPlayer ADB 5555
            row(5, '10.0.2.15', 43211, '203.0.113.8', 6101, 302),    # Stronghold 6101
        ]
        buf = struct.pack('<I', len(rows)) + b''.join(rows)
        self.assertEqual(
            _parse_tcp_table(buf, {302}, exclude_mumu_control=True),
            {(('10.0.2.15', 43211), ('203.0.113.8', 6101))},
        )

        # 6. segments emits ldplayer source callback with mumuWindow key
        stopped = Event()
        sources = []
        with patch('electron.prts_battle_core.windows_capture.list_process_map', return_value={301: ('dnplayer.exe', 0)}), \
             patch('electron.prts_battle_core.windows_capture.find_ldplayer_arknights_window', return_value=ld_win), \
             patch('electron.prts_battle_core.windows_capture.game_connections', return_value={OLD}) as mock_conns, \
             patch('electron.prts_battle_core.windows_capture.monotonic', return_value=0.0), \
             patch('electron.prts_battle_core.windows_capture.open_receiver'), \
             patch('electron.prts_battle_core.windows_capture.select', return_value=([], [], [])), \
             redirect_stderr(io.StringIO()):
            stream = segments(stopped, lambda _: None, on_source=sources.append)
            try:
                self.assertIsNone(next(stream))
            finally:
                stream.close()
        self.assertEqual(sources, [{'client': 'ldplayer', 'mumuWindow': ld_win}])
        mock_conns.assert_called_with({301}, exclude_mumu_control=True)

    def test_set_shops_treats_negative_position_as_bench_not_deployed(self):
        stats = MatchStats()
        stats.set_shops([{
            'seat': 1,
            'round': 6,
            'shop_level': 4,
            'skill_id': '',
            'pieces': {1: 101, 2: 102, 3: 103},
            'positions': {1: 4, 2: -1},
            'equips': {},
            'traps': {},
            'shop': [],
        }])
        snap = stats.snapshot()
        lineup = snap['lineups'][1]
        self.assertEqual(lineup['piece_count'], 3)
        self.assertEqual(lineup['deployed_count'], 1)
        self.assertEqual([u['inst_id'] for u in lineup['deployed']], [1])
        self.assertEqual(sorted(u['inst_id'] for u in lineup['bench']), [2, 3])
        self.assertEqual(lineup['deployed'][0]['equip_ids'], [])
        self.assertEqual(lineup['bench'][0]['equip_ids'], [])

    def test_preparation_wire_extracts_piece_equips_and_emits_sanitized_bond_hex_diagnostics(self):
        from electron.prts_battle_core.wire import Message, decode_message

        def prep_frame_body(*, attached_on_gravel=(), bonds=()):
            body = bytearray()
            body += struct.pack('!BhB', 1, 25, 4)  # seat=1, hp=25, round=4
            body += struct.pack('!7B', 3, 0, 0, 0, 0, 0, 0)  # level=3 + 6 bytes
            body += struct.pack('!HB', 0, 1)  # goods=0, seq=1
            # 5 pieces: 4 deployed (砾=88, 承曦格雷伊=180, 云迹=154, 摆渡人=168) + 1 bench (180)
            pieces_data = [
                (1001, attached_on_gravel, 88),
                (1002, (), 180),
                (1003, (), 154),
                (1004, (), 168),
                (1005, (), 180),
            ]
            body += struct.pack('!H', len(pieces_data))
            for inst, eqs, cid in pieces_data:
                body += struct.pack('!i', inst) + wire_ints(eqs) + struct.pack('!HBBB', cid, 0, 0, 0)
            # equips: 1x 精准狙击镜 (inst=8001, ident=327)
            body += struct.pack('!HiH', 1, 8001, 327)
            body += struct.pack('!H', 0)  # traps
            # positions: 1001..1004 deployed (pos>=0), 1005 bench (pos=-1)
            body += struct.pack('!H', 5)
            for idx, inst in enumerate((1001, 1002, 1003, 1004)):
                body += struct.pack('!iiBB', inst, idx, 0, 0)
            body += struct.pack('!iiBB', 1005, -1, 0, 0)
            # bonds (7B each)
            body += struct.pack('!H', len(bonds))
            for b in bonds:
                body += b
            body += struct.pack('!HBH', 0, 0, 0)  # sp_prepare_after + enemies
            body += struct.pack('!HBH', 0, 0, 0)  # after_enemies
            body += struct.pack('!H', 0) + wire_text('') + bytes(13)
            return bytes(body)

        sample_bonds = (
            bytes.fromhex('00000000001100'),
            bytes.fromhex('01000000000c02'),
        )
        # 1) Unattached equip (attached_on_gravel=()) -> deployed/bench equip_ids are all []
        ev_loose = decode_message(Message(306, prep_frame_body(attached_on_gravel=(), bonds=sample_bonds), 'down'))
        shop_loose = ev_loose['shops'][0]
        self.assertEqual(shop_loose['piece_equips'], {})
        self.assertEqual(shop_loose['raw_bonds'], ['00000000001100', '01000000000c02'])

        # 2) Attached equip (8001 on 砾 1001) -> piece_equips[1001] == [8001]
        ev_equipped = decode_message(Message(306, prep_frame_body(attached_on_gravel=(8001,), bonds=sample_bonds), 'down'))
        shop_eq = ev_equipped['shops'][0]
        self.assertEqual(shop_eq['piece_equips'], {1001: [8001]})

        stats = MatchStats()
        stats.set_shops([shop_eq])
        snap = stats.snapshot()
        lineup = snap['lineups'][1]
        self.assertNotIn('raw_bonds', lineup)
        gravel = next(u for u in lineup['deployed'] if u['inst_id'] == 1001)
        greyy = next(u for u in lineup['deployed'] if u['inst_id'] == 1002)
        bench_u = lineup['bench'][0]
        self.assertEqual(gravel['equip_ids'], [8001])
        self.assertEqual(greyy['equip_ids'], [])
        self.assertEqual(bench_u['equip_ids'], [])

        # 3) collect_reports diagnostics emits PRTS_REPORT_BONDS without player names/IPs
        raw_f306 = frame(306, prep_frame_body(attached_on_gravel=(8001,), bonds=sample_bonds))
        raw_f300 = roster_frame(1, {1: 'SecretDoctorName'}, scene_round=4)
        stderr_buf = io.StringIO()
        stdout_buf = io.StringIO()
        with redirect_stderr(stderr_buf), redirect_stdout(stdout_buf):
            collect_reports([(Segment(0.0, *OLD[::-1], raw_f300 + raw_f306, 1, True, True, False, False), 'down')], Event(), lambda _: None)
        diag_text = stderr_buf.getvalue()
        self.assertIn('PRTS_REPORT_BONDS 1:00000000001100,01000000000c02', diag_text)
        self.assertNotIn('SecretDoctorName', diag_text)
        self.assertNotIn('192.0.2', diag_text)

    def test_multiseat_stack_and_extra_covenant_corrections(self):
        from electron.prts_battle_core.stats import MatchStats, _loadout_bonds
        state = MatchStats()
        state.set_scene_bonds(6, {1: ['01000000000b02'], 3: ['01000000001802'],
            4: ['01000f000f0603', '01000000000b02', '01000000001701']})
        def active(seat):
            return {b['name']: b['stacks'] or b['count'] for b in _loadout_bonds(state.seat_loadouts[seat]) if b['active']}
        self.assertEqual(active(4), {'叙拉古': 30, '精准': 2, '独行': 1})
        state.set_shops([{'seat': 4, 'round': 6, 'shop_level': 4}])
        self.assertEqual(active(4), {'叙拉古': 30, '精准': 2, '独行': 1})
        self.assertEqual(active(1), {'精准': 2})
        self.assertEqual(active(3), {'绝技': 2})
        state.update_board_status(6, 4, {}, {}, ['01000f00000603'])
        state.set_scene_bonds(5, {4: ['01000f000f0603']})
        self.assertEqual(active(4), {'叙拉古': 15})
        state.update_board_status(7, 4, {}, {}, [])
        self.assertEqual(active(4), {})

    def test_decode_raw_bonds_extracts_server_stacks_and_active_state(self):
        from electron.prts_battle_core.stats import decode_raw_bonds

        seat1_raw = [
            '0100fc00001403',  # 不屈 active, 252 stacks, 3 ops
            '01009f00001102',  # 奇迹 active, 159 stacks, 2 ops
            '01008a00000d02',  # 灵巧 active, 138 stacks, 2 ops
            '01000000001806',  # 绝技 active, 0 stacks, 6 ops
            '00000000000b01',  # 精准 inactive, 0 stacks, 1 op
            '00000000000100',  # 炎 inactive, 0 stacks, 0 ops (omitted)
        ]
        decoded = decode_raw_bonds(seat1_raw)
        by_id = {row['bond_id']: row for row in decoded}
        self.assertEqual(by_id['indomShip'], {'bond_id': 'indomShip', 'stacks': 252, 'count': 3, 'active': True})
        self.assertEqual(by_id['miraShip'], {'bond_id': 'miraShip', 'stacks': 159, 'count': 2, 'active': True})
        self.assertEqual(by_id['skillfulShip'], {'bond_id': 'skillfulShip', 'stacks': 138, 'count': 2, 'active': True})
        self.assertEqual(by_id['suntShip'], {'bond_id': 'suntShip', 'stacks': 0, 'count': 6, 'active': True})
        self.assertEqual(by_id['preciShip'], {'bond_id': 'preciShip', 'stacks': 0, 'count': 1, 'active': False})
        self.assertNotIn('yanShip', by_id)

        seat3_raw = ['01008a00000806', '01000e00001a02', '01000a00001102', '01000000001804']
        by_id3 = {row['bond_id']: row for row in decode_raw_bonds(seat3_raw)}
        self.assertEqual(by_id3['ursusShip'], {'bond_id': 'ursusShip', 'stacks': 138, 'count': 6, 'active': True})
        self.assertEqual(by_id3['arcaneShip'], {'bond_id': 'arcaneShip', 'stacks': 14, 'count': 2, 'active': True})
        self.assertEqual(by_id3['miraShip'], {'bond_id': 'miraShip', 'stacks': 10, 'count': 2, 'active': True})
        self.assertEqual(by_id3['suntShip'], {'bond_id': 'suntShip', 'stacks': 0, 'count': 4, 'active': True})

    def test_v311_shifted_identifiers_and_no_char_number_collision_on_diy(self):
        from electron.prts_battle_core.combat_meter import build_protocol_telemetry

        stats = MatchStats()
        stats.battle_config = {'mode_id': 'mode_multi_abyss'}
        stats.set_players({1: 'Alpha', 2: 'Bravo', 3: 'Charlie', 4: 'Delta'})
        # Without 300 squad slots, DIY #301/#306/#311 must NOT misresolve as 刻刀/惊蛰/泥岩!
        stats.set_phase(14, 'boss')
        stats.add_step(14, 1, [(20, (2, 266, 4885000, 1, 226, 3140000, 3, 301, 6456000))], uplink=False)
        # Also verify #218 -> 暴躁铁皮, #286 -> 镜匠, #306/#311 do not collide
        stats.set_phase(15, 'boss')
        stats.add_step(15, 1, [(20, (3, 218, 2369000, 4, 286, 900000, 2, 306, 800000))], uplink=False)
        snap = stats.snapshot()
        self.assertEqual(snap['battle_config'].get('catalog_version'), 'V3_1_1')

        r14 = snap['rounds'][14]['boss_official']
        self.assertEqual(r14[0]['char_id'], 'char_4193_lemuen')
        self.assertEqual(r14[0]['operator_name'], '蕾缪安')
        self.assertEqual(r14[1]['char_id'], 'char_4055_bgsnow')
        self.assertEqual(r14[1]['operator_name'], '鸿雪')
        self.assertEqual(r14[2].get('char_id', ''), '')
        self.assertEqual(r14[2].get('operator_name', ''), '')

        r15 = snap['rounds'][15]['boss_official']
        self.assertEqual(r15[0]['char_id'], 'char_618_acrbot')
        self.assertEqual(r15[0]['operator_name'], '“暴躁铁皮”')
        self.assertEqual(r15[1]['char_id'], 'char_4169_caledo')
        self.assertEqual(r15[1]['operator_name'], '镜匠')
        self.assertEqual(r15[2].get('char_id', ''), '')
        self.assertEqual(r15[2].get('operator_name', ''), '')

        # Telemetry should show friendly DIY placeholder instead of 刻刀
        tele = build_protocol_telemetry(snap)
        self.assertIsNotNone(tele)
        names_by_cid = {op['char_id']: op['name'] for op in tele['operators']}
        self.assertEqual(names_by_cid.get('slot_301'), '自选外援（5本#2）')
        self.assertEqual(names_by_cid.get('slot_306'), '自选外援（6本#1）')

    def test_same_assist_operator_in_both_tier5_and_tier6_diy_slots(self):
        stats = MatchStats()
        stats.battle_config = {'mode_id': 'mode_multi_abyss'}
        stats.set_players({2: 'Bravo', 4: 'Delta'})
        # Same assist operator (望 char_2027_wang) placed in tier-5 DIY#1 on seat 2 and tier-6 DIY#4 on seat 4
        stats.set_roster_squads({
            2: [{'chess_id': 'chess_char_5_diy1_a', 'char_id': 'char_2027_wang', 'bonds': ('yanShip',), 'is_banned': False}],
            4: [{'chess_id': 'chess_char_6_diy4_a', 'char_id': 'char_2027_wang', 'bonds': ('yanShip',), 'is_banned': False}],
        })
        stats.set_shops([
            {
                'seat': 2,
                'round': 14,
                'shop_level': 5,
                'pieces': {901: 288},  # V3_1_1 288 = chess_char_5_diy1_a
                'positions': {901: 1},
                'equips': {},
                'traps': {},
                'shop': [{'slot': 0, 'price': 5, 'chess_id': 288, 'frozen': 0}],
            },
            {
                'seat': 4,
                'round': 14,
                'shop_level': 6,
                'pieces': {902: 309},  # V3_1_1 309 = chess_char_6_diy4_b (golden)
                'positions': {902: 2},
                'equips': {},
                'traps': {},
                'shop': [{'slot': 0, 'price': 6, 'chess_id': 297, 'frozen': 0}],
            },
        ])
        stats.set_phase(14, 'boss')
        # Seat 2 deploys golden chess_char_5_diy1_b (#300), Seat 4 deploys normal chess_char_6_diy4_a (#297)
        stats.add_step(14, 1, [(20, (2, 300, 7200000, 4, 297, 5100000))], uplink=False)
        snap = stats.snapshot()
        official = snap['rounds'][14]['boss_official']
        self.assertEqual(official[0]['char_id'], 'char_2027_wang')
        self.assertEqual(official[0]['operator_name'], '望')
        self.assertEqual(official[1]['char_id'], 'char_2027_wang')
        self.assertEqual(official[1]['operator_name'], '望')

        pool_wang = [op for op in snap['deck_pool']['operators'] if op['char_id'] == 'char_2027_wang']
        self.assertEqual(len(pool_wang), 2)
        t5 = next(op for op in pool_wang if op['tier'] == 5)
        t6 = next(op for op in pool_wang if op['tier'] == 6)
        self.assertEqual(t5['total_copies'], 8)
        self.assertEqual(t5['taken_by'], {'2': 1})
        self.assertEqual(t5['in_shop_seats'], [2])
        self.assertEqual(t6['total_copies'], 5)
        self.assertEqual(t6['taken_by'], {'4': 3})
        self.assertEqual(t6['in_shop_seats'], [4])

    def test_loadout_revision_zero_throttle_306_354_and_rich_shop_board_fields(self):
        from electron.prts_battle_core.live import _enable_dpi_awareness
        from electron.prts_battle_core.wire import Message, WireDecoder, decode_message
        from electron.prts_battle_core.windows_capture import _looks_like_stronghold_segment

        def build_prep_body(
            *,
            seat: int = 1,
            round_no: int = 4,
            refresh_seq: int = 1,
            goods_type: int = 2,
            special_refresh: int = 1,
            goods: tuple[tuple[int, int, int, int], ...] = (),
            pieces: tuple[tuple[int, int], ...] = (),
            equips: tuple[tuple[int, int], ...] = (),
            positions: tuple[tuple[int, int, int, int], ...] = (),
        ) -> bytes:
            body = bytearray()
            body += struct.pack('!BhB', seat, 25, round_no)
            body += struct.pack('!7B', 4, 0, 0, 0, goods_type, 0, special_refresh)
            body += struct.pack('!H', len(goods))
            for slot, price, cid, frozen in goods:
                body += struct.pack('!BBHB', slot, price, cid, frozen)
            body += struct.pack('!B', refresh_seq)
            body += struct.pack('!H', len(pieces))
            for inst, cid in pieces:
                body += struct.pack('!iHHBBB', inst, 0, cid, 0, 0, 0)
            body += struct.pack('!H', len(equips))
            for inst, cid in equips:
                body += struct.pack('!iH', inst, cid)
            body += struct.pack('!H', 0)  # traps
            body += struct.pack('!H', len(positions))
            for inst, pos, b0, b1 in positions:
                body += struct.pack('!iiBB', inst, pos, b0, b1)
            body += struct.pack('!H', 0)  # bonds
            body += struct.pack('!HBH', 0, 0, 0)  # sp_prepare + enemies
            body += struct.pack('!HBH', 0, 0, 0)  # after_enemies
            body += struct.pack('!H', 0) + wire_text('') + bytes(13)
            return bytes(body)

        prep1_body = build_prep_body(
            round_no=4,
            refresh_seq=1,
            goods_type=2,
            special_refresh=1,
            goods=(
                (0, 4, 4, 1),    # 黑键 (#4, frozen)
                (1, 3, 347, 0),  # 叙拉古正装 (#347, give_bond_id=siracusaShip)
            ),
            pieces=((1001, 4), (1002, 2), (1003, 4)),
            equips=((8001, 347),),
            positions=(
                (1001, 12, 2, 5),   # deployed
                (1002, -1, 0, 1),   # bench with negative position
                (8001, 7, 1, 0),    # equip position
            ),
        )
        prep2_body = build_prep_body(
            round_no=4,
            refresh_seq=2,
            goods_type=2,
            special_refresh=0,
            goods=((0, 4, 2, 0),),  # 车尔尼 (#2)
            pieces=((1001, 4), (1002, 2)),
            equips=((8001, 347),),
            positions=((1001, 14, 3, 6), (1002, -1, 0, 2), (8001, 9, 1, 1)),
        )
        prep3_body = build_prep_body(
            round_no=4,
            refresh_seq=3,
            goods_type=0,
            special_refresh=0,
            goods=(),
            pieces=((1001, 4), (1002, 2), (1004, 2)),
            equips=((8001, 347),),
            positions=((1001, 14, 3, 6), (1002, 5, 1, 2), (1004, -1, 0, 3), (8001, 9, 1, 1)),
        )

        # 1. Wire 354 midstream alignment, defer recognition, and pos_meta decode
        f354 = frame(354, b'\x00\x00\x00\x00\x00\x00\x01' + prep3_body)
        self.assertTrue(_looks_like_stronghold_segment(
            Segment(0.0, ('198.18.0.1', 50000), ('198.51.100.9', 19001), f354, 1, False, True, False, False)
        ))
        decoder = WireDecoder()
        msgs = decoder.feed('down', b'\xff\xaa' + f354)
        self.assertEqual([m.message_id for m in msgs], [354])
        decoded_354 = decode_message(msgs[0])
        self.assertEqual(decoded_354['kind'], 'shop_purchase_result')
        self.assertEqual(decoded_354['shops'][0]['pos_meta'][1001], (3, 6))
        self.assertEqual(decoded_354['shops'][0]['pos_meta'][1004], (0, 3))

        # 2. MatchStats loadout_revision increments on 300/306/354 and merge_reconnect
        decoded_306 = decode_message(Message(306, prep1_body, 'down'))
        stats = MatchStats()
        self.assertEqual(stats.loadout_revision, 0)
        stats.set_shops(decoded_306['shops'])
        self.assertEqual(stats.loadout_revision, 1)
        stats.set_shops(decoded_354['shops'])
        self.assertEqual(stats.loadout_revision, 2)
        other = MatchStats()
        other.set_shops(decoded_306['shops'])
        stats.merge_reconnect(other)
        self.assertEqual(stats.loadout_revision, 3)

        # 3. Verify PieceUnit position/pos_meta, equip position, shop_goods enrichment, and lineup seq/flags
        stats_rich = MatchStats()
        stats_rich.set_shops(decoded_306['shops'])
        snap = stats_rich.snapshot()
        lu = snap['lineups'][1]
        self.assertEqual(lu['refresh_seq'], 1)
        self.assertEqual(lu['goods_type'], 2)
        self.assertEqual(lu['special_refresh'], 1)
        dep = lu['deployed'][0]
        self.assertEqual(dep['inst_id'], 1001)
        self.assertEqual(dep['position'], 12)
        self.assertEqual(dep['pos_meta'], [2, 5])
        bench_by_id = {u['inst_id']: u for u in lu['bench']}
        self.assertEqual(bench_by_id[1002]['position'], -1)
        self.assertEqual(bench_by_id[1002]['pos_meta'], [0, 1])
        self.assertNotIn('position', bench_by_id[1003])
        self.assertNotIn('pos_meta', bench_by_id[1003])
        self.assertEqual(lu['equips'][0]['position'], 7)
        op_good = lu['shop_goods'][0]
        self.assertEqual(op_good['kind'], 'operator')
        self.assertEqual(op_good['identifier'], 4)
        self.assertEqual(op_good['chess_id'], 'chess_char_4_01_a')
        self.assertEqual(op_good['is_golden'], False)
        self.assertEqual(op_good['char_id'], 'char_4046_ebnhlz')
        self.assertEqual(op_good['frozen'], True)
        eq_good = lu['shop_goods'][1]
        self.assertEqual(eq_good['kind'], 'equip')
        self.assertEqual(eq_good['identifier'], 347)
        self.assertEqual(eq_good['is_golden'], False)
        self.assertEqual(eq_good['trap_id'], 'trap_1121_acarm121')
        self.assertEqual(eq_good['chess_id'], 'chess_item_3_01_e_a')
        self.assertEqual(eq_good['item_type'], 'EQUIP')
        self.assertEqual(eq_good['give_bond_id'], 'siracusaShip')

        # 4. Midstream 306 sets provisional_phase=(4, 'prep') without mutating last_phase; 302 clears provisional_phase and tracks raw state
        mid_analyzer = Analyzer()
        mid_analyzer.accept(segment(OLD, 1, syn=True), 'up')
        mid_analyzer.accept(segment(OLD[::-1], 10, frame(306, prep1_body)), 'down')
        mid_conn = mid_analyzer.current[1]
        self.assertIsNone(mid_conn.last_phase)
        self.assertEqual(mid_conn.provisional_phase, (4, 'prep'))
        mid_snap = mid_analyzer.snapshot()
        self.assertEqual(mid_snap['capture']['phase'], 'prep')
        self.assertEqual(mid_snap['capture']['round'], 4)
        self.assertIsNone(mid_snap['capture']['state'])
        scene_sp = boss_scene_frame(4, 2)
        mid_analyzer.accept(segment(OLD[::-1], 10 + len(frame(306, prep1_body)), scene_sp), 'down')
        self.assertEqual(mid_conn.last_phase, (4, 'special_prep'))
        self.assertIsNone(mid_conn.provisional_phase)
        sp_snap = mid_analyzer.snapshot()
        self.assertEqual(sp_snap['capture']['phase'], 'special_prep')
        self.assertEqual(sp_snap['capture']['state'], 2)

        # 4b. P1-3 regression: midstream 306 or 354 provisional_phase does NOT block replaces_partial when full 300 arrives on an older-generation connection
        for label, mid_pkt in (('306', frame(306, prep1_body)), ('354', f354)):
            with self.subTest(midstream_packet=label):
                rp_analyzer = Analyzer()
                # Connection A (gen 1) opens first, then Connection B (gen 2) receives midstream 306/354
                rp_analyzer.accept(segment(OLD, 1, syn=True), 'up')
                rp_analyzer.accept(segment(NEW, 1, syn=True), 'up')
                rp_analyzer.accept(segment(NEW[::-1], 10, mid_pkt), 'down')
                partial_conn = rp_analyzer.current[1]
                self.assertEqual(rp_analyzer.current[0], NEW)
                self.assertIsNone(partial_conn.last_phase)
                self.assertEqual(partial_conn.provisional_phase, (4, 'prep'))
                self.assertEqual(rp_analyzer.snapshot()['capture']['phase'], 'prep')
                self.assertEqual(rp_analyzer.snapshot()['capture']['round'], 4)
                # Older-generation Connection A now receives a full 300 -> replaces_partial MUST promote Connection A!
                full_300 = roster_frame(2, {1: 'P1', 2: 'P2'}, scene_round=4)
                rp_analyzer.accept(segment(OLD[::-1], 10, full_300), 'down')
                self.assertEqual(rp_analyzer.current[0], OLD)
                self.assertEqual(rp_analyzer.current[1].player, 2)
                self.assertIsNone(rp_analyzer.current[1].provisional_phase)

        # 5. live.collect_reports emits back-to-back 300/302/306/354 updates immediately under frozen clock (0.25s bypass)
        f300 = roster_frame(1, {1: 'Self'}, scene_round=4)
        f302_sp = boss_scene_frame(4, 2)
        f306_1 = frame(306, prep1_body)
        f306_2 = frame(306, prep2_body)
        seq = 1
        stream_items = []
        for pkt in (f300, f302_sp, f306_1, f306_2, f354):
            stream_items.append((segment(OLD[::-1], seq, pkt), 'down'))
            seq += len(pkt)
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err), patch('electron.prts_battle_core.live.monotonic', return_value=1.0):
            collect_reports(iter(stream_items), Event(), lambda s: self.fail(s))
        reports = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        # Every single shop mutation (f306_1, f306_2, f354) emitted immediately despite constant monotonic=1.0
        self.assertEqual(len(reports), 5)
        self.assertEqual(reports[1]['capture']['phase'], 'special_prep')
        self.assertEqual(reports[1]['capture']['state'], 2)
        self.assertEqual(reports[2]['lineups']['1']['refresh_seq'], 1)
        self.assertEqual(reports[2]['lineups']['1']['deployed'][0]['position'], 12)
        self.assertEqual(reports[2]['lineups']['1']['deployed'][0]['pos_meta'], [2, 5])
        self.assertEqual(reports[3]['lineups']['1']['refresh_seq'], 2)
        self.assertEqual(reports[3]['lineups']['1']['deployed'][0]['position'], 14)
        self.assertEqual(reports[3]['lineups']['1']['shop_goods'][0]['identifier'], 2)
        self.assertEqual(reports[4]['lineups']['1']['refresh_seq'], 3)
        self.assertEqual(reports[4]['lineups']['1']['deployed_count'], 2)

        # 6. Win32 DPI awareness helper never crashes even if APIs raise or return 0
        class _FakeWindll:
            def __init__(self):
                self.calls = []
                self.user32 = self
                self.shcore = self

            def SetProcessDpiAwarenessContext(self, ctx):
                self.calls.append(('ctx', ctx.value))
                return 0

            def SetProcessDpiAwareness(self, mode):
                self.calls.append(('shcore', mode))
                raise OSError('already set')

            def SetProcessDPIAware(self):
                self.calls.append(('legacy',))
                return 1

        fake_ct = type('_FakeCt', (), {'windll': _FakeWindll(), 'c_void_p': __import__('ctypes').c_void_p, 'c_int': __import__('ctypes').c_int, 'c_long': __import__('ctypes').c_long})
        with patch('electron.prts_battle_core.live.ct', fake_ct):
            _enable_dpi_awareness()
        self.assertEqual([c[0] for c in fake_ct.windll.calls], ['ctx', 'shcore', 'legacy'])

    def test_banned_operators_export_full_and_partial_300_dedup_diy_and_seat_isolation(self):
        # 1. Full 300 & partial/truncated opening 300: resolve _a/_b pairs, preserve order, skip DIY empty char_id
        for label, truncate in (('full_300', False), ('partial_opening_300', True)):
            with self.subTest(case=label):
                analyzer = Analyzer()
                analyzer.accept(segment(OLD, 1, syn=True), 'up')
                pkt = roster_frame(
                    1,
                    {1: 'Self', 2: 'Ally'},
                    banned_bonds=('yanShip', 'sargonShip'),
                    banned_units={
                        1: [
                            ('yanShip', (254, 255, 42, 43, 288)),   # 夕(_a/_b), 黍(_a/_b), DIY placeholder
                            ('sargonShip', (238, 239, 254)),        # 至简(_a/_b), duplicate 夕 in another bond
                        ],
                        2: [
                            ('yanShip', (254,)),
                        ],
                    },
                    scene_round=0,
                    truncate_scene=truncate,
                )
                analyzer.accept(segment(OLD[::-1], 10, pkt), 'down')
                snap = analyzer.snapshot()
                bc = snap['battle_config']
                self.assertEqual(snap['capture']['match'], 1)
                self.assertEqual(bc['banned_bonds'], ['yanShip', 'sargonShip'])
                self.assertEqual(bc['banned_operators'], ['夕', '黍', '至简'])
                self.assertEqual(bc['banned_char_ids'], ['char_2015_dusk', 'char_2025_shu', 'char_4054_malist'])
                self.assertEqual(bc['banned_operators_by_bond'], {
                    'yanShip': ['夕', '黍'],
                    'sargonShip': ['至简', '夕'],
                })

        # 2. Multiplayer self_seat isolation: Seat 2's banned personal DIY squad slot MUST NOT pollute Seat 1
        stats = MatchStats()
        stats.set_roster_squads(
            {
                1: [
                    {'chess_id': 'chess_char_6_17_a', 'char_id': 'char_2015_dusk', 'bonds': ('yanShip',), 'is_banned': True},
                    {'chess_id': 'chess_char_5_diy1_a', 'char_id': 'char_4133_logos', 'bonds': ('arcaneShip',), 'is_banned': False},
                ],
                2: [
                    {'chess_id': 'chess_char_5_diy1_a', 'char_id': 'char_1035_wisdel', 'bonds': ('swiftShip',), 'is_banned': True},
                ],
            },
            {
                1: [{'bond_id': 'yanShip', 'chess_identifiers': [254, 255, 288]}],
                2: [{'bond_id': 'yanShip', 'chess_identifiers': [254, 255, 288]}],
            },
        )
        snap_seat1 = stats.snapshot(self_seat=1)
        self.assertEqual(snap_seat1['battle_config']['banned_operators'], ['夕'])
        self.assertEqual(snap_seat1['battle_config']['banned_char_ids'], ['char_2015_dusk'])
        self.assertNotIn('维什戴尔', snap_seat1['battle_config']['banned_operators'])

        # Seat 2 sees its own banned DIY slot in addition to global banned_units
        snap_seat2 = stats.snapshot(self_seat=2)
        self.assertEqual(snap_seat2['battle_config']['banned_operators'], ['夕', '维什戴尔'])
        self.assertEqual(snap_seat2['battle_config']['banned_char_ids'], ['char_2015_dusk', 'char_1035_wisdel'])

        # self_seat=None in multiplayer (len(squads) > 1) does NOT pull any seat's personal DIY squad slot
        snap_none_multi = stats.snapshot()
        self.assertEqual(snap_none_multi['battle_config']['banned_operators'], ['夕'])

        # self_seat=None in solo (len(squads) == 1) falls back cleanly to that sole seat's squad
        solo_stats = MatchStats()
        solo_stats.set_roster_squads({
            1: [
                {'chess_id': 'chess_char_5_diy1_a', 'char_id': 'char_4116_blkkgt', 'bonds': ('kjeragShip',), 'is_banned': True},
                {'chess_id': 'chess_char_5_diy2_a', 'char_id': 'char_4133_logos', 'bonds': ('arcaneShip',), 'is_banned': False},
            ],
        })
        solo_snap = solo_stats.snapshot()
        self.assertEqual(solo_snap['battle_config']['banned_operators'], ['锏'])
        self.assertEqual(solo_snap['battle_config']['banned_char_ids'], ['char_4116_blkkgt'])
        self.assertNotIn('banned_operators_by_bond', solo_snap['battle_config'])

        # 3. Opening 300 with banned_bonds == () and empty mode_id, ONLY banned_units non-empty -> valid serial + immediate live emit
        body = b''.join(wire_text(v) for v in ('', 'synthetic', '', ''))
        body += struct.pack('!iBH', 99, 1, 0)  # banned_bonds = ()
        body += struct.pack('!H', 1)
        body += struct.pack('!HbHH', 0, 1, 0, 0) + wire_text('SoloDoctor') + bytes(20)
        body += struct.pack('!H', 1) + wire_text('yanShip') + struct.pack('!H2h', 2, 254, 42)
        body += struct.pack('!bBBq', 0, 1, 0, 0) + b'\x00'  # truncated opening 300
        only_banned_units_300 = frame(300, body)

        a = Analyzer()
        a.accept(segment(OLD[::-1], 1, only_banned_units_300), 'down')
        self.assertIsNotNone(a.current)
        self.assertEqual(a.current[1].serial, 1)
        self.assertEqual(a.snapshot()['battle_config']['banned_operators'], ['夕', '黍'])
        self.assertIn('catalog_version', a.snapshot()['battle_config'])

        # Verify live.collect_reports emits immediately mid-stream under frozen clock (without waiting for idle or EOF force)
        out, err = io.StringIO(), io.StringIO()
        mid_stream_lines = []

        def _stream():
            yield (segment(OLD[::-1], 1, only_banned_units_300), 'down')
            mid_stream_lines.extend(out.getvalue().splitlines())

        with redirect_stdout(out), redirect_stderr(err), patch('electron.prts_battle_core.live.monotonic', return_value=1.0):
            collect_reports(_stream(), Event(), lambda s: self.fail(s))
        self.assertEqual(len(mid_stream_lines), 1)
        reports = [json.loads(line)['report'] for line in out.getvalue().splitlines()]
        self.assertEqual(len(reports), 1)
        self.assertEqual(reports[0]['battle_config']['banned_operators'], ['夕', '黍'])
        self.assertEqual(reports[0]['battle_config']['banned_operators_by_bond'], {'yanShip': ['夕', '黍']})

    def test_hot_updatable_catalog_and_raw_banned_units(self):
        import os
        import subprocess
        import sys
        import tempfile
        from pathlib import Path
        from electron.prts_battle_core import operator_catalog, wave_power

        self.addCleanup(operator_catalog.reload_catalog_from_dir, None)
        base_version = operator_catalog.CATALOG_VERSION
        base_chess_count = len(operator_catalog.CHESS_BY_IDENTIFIER)

        with tempfile.TemporaryDirectory(prefix='prts-hot-cat-') as tmp_dir:
            tmp_path = Path(tmp_dir)
            (tmp_path / 'stronghold_catalog.json').write_text(
                json.dumps({
                    'version': 'HOT_V3_9_0',
                    'operators': {'char_9999_future': '未来干员'},
                    'chess_by_id': {
                        '999': {
                            'chess_id': 'chess_char_6_999_a',
                            'char_id': 'char_9999_future',
                            'tier': 6,
                            'is_golden': False,
                            'upgrade_num': 3,
                        },
                    },
                    'modes': {
                        'mode_hot_test': {
                            'name': '热更测试模式',
                            'is_single': False,
                            'max_round': 15,
                            'boss_rounds': [14, 15],
                        },
                    },
                    'shop_equips': [
                        {
                            'trap_id': 'trap_hot_equip',
                            'chess_id': 'chess_item_6_hot',
                            'name': '热更测试装备',
                            'tier': 6,
                            'item_type': 'EQUIP',
                            'give_bond_id': '',
                        },
                    ],
                }, ensure_ascii=False),
                encoding='utf-8',
            )
            (tmp_path / 'enemy_power.json').write_text(
                json.dumps({
                    'enemies': {
                        'enemy_9999_hotboss': ['热更首领', 50000, 1200, 400, 30.0, 2.0, 3],
                    },
                    'tokens': {},
                }, ensure_ascii=False),
                encoding='utf-8',
            )

            status = operator_catalog.reload_catalog_from_dir(tmp_path)
            self.assertEqual(status, {'catalog_loaded': True, 'enemy_power_loaded': True})
            self.assertEqual(operator_catalog.CATALOG_VERSION, 'HOT_V3_9_0')
            self.assertIn(999, operator_catalog.CHESS_BY_IDENTIFIER)
            self.assertIs(operator_catalog.CHESS_BY_ID, operator_catalog.CHESS_BY_IDENTIFIER)
            self.assertIs(operator_catalog.OPERATORS, operator_catalog.OPERATOR_NAMES_BY_CHAR_ID)
            self.assertIs(operator_catalog.MODES, operator_catalog.MODES_BY_ID)
            self.assertEqual(operator_catalog.resolve_operator_name('char_9999_future'), '未来干员')
            self.assertEqual(operator_catalog.resolve_mode_info('mode_hot_test')['name'], '热更测试模式')
            self.assertEqual(operator_catalog.SHOP_EQUIPS[0]['trap_id'], 'trap_hot_equip')
            self.assertEqual(wave_power._enemy('enemy_9999_hotboss')[0], '热更首领')

            # MatchStats sees hot-reloaded catalog AND exports raw_banned_units including unknown future identifiers
            stats = MatchStats()
            stats.set_roster_squads(
                {
                    1: [{'chess_id': 'chess_char_6_999_a', 'char_id': 'char_9999_future', 'bonds': ('yanShip',), 'is_banned': False}],
                    2: [{'chess_id': 'chess_char_6_17_a', 'char_id': 'char_2015_dusk', 'bonds': ('yanShip',), 'is_banned': False}],
                },
                {
                    1: [{'bond_id': 'yanShip', 'chess_identifiers': [999, 88888]}],
                    2: [{'bond_id': 'sargonShip', 'chess_identifiers': [100]}],
                },
            )
            snap = stats.snapshot(self_seat=1)
            bc = snap['battle_config']
            self.assertEqual(bc['catalog_version'], 'HOT_V3_9_0')
            self.assertEqual(bc['banned_operators'], ['未来干员'])
            self.assertEqual(bc['banned_char_ids'], ['char_9999_future'])
            self.assertEqual(bc['raw_banned_units'], [
                {'bond_id': 'yanShip', 'chess_identifiers': [999, 88888]},
            ])
            self.assertEqual(snap['deck_pool']['equips'][0]['trap_id'], 'trap_hot_equip')

            # Verify PRTS_CATALOG_DIR auto-load & --catalog-dir CLI flag in a fresh worker subprocess
            repo_root = Path(__file__).resolve().parent.parent
            env_probe = dict(os.environ, PRTS_CATALOG_DIR=str(tmp_path), PYTHONPATH=str(repo_root))
            probe = subprocess.run(
                [
                    sys.executable,
                    '-B',
                    '-c',
                    'from electron.prts_battle_core import operator_catalog as oc; print(oc.CATALOG_VERSION, 999 in oc.CHESS_BY_IDENTIFIER)',
                ],
                cwd=str(repo_root),
                env=env_probe,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(probe.stdout.strip(), 'HOT_V3_9_0 True')

            worker_check = subprocess.run(
                [
                    sys.executable,
                    '-B',
                    str(repo_root / 'electron' / 'battle-report-worker.py'),
                    '--catalog-dir',
                    str(tmp_path),
                    '--battle-report-check',
                ],
                cwd=str(repo_root),
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn('PRTS_BATTLE_REPORT_READY', worker_check.stdout)

            # Corrupt JSON falls back 100% cleanly to bundled catalog & enemy_power
            (tmp_path / 'stronghold_catalog.json').write_text('{corrupt', encoding='utf-8')
            (tmp_path / 'enemy_power.json').write_text('not-json', encoding='utf-8')
            fb_status = operator_catalog.reload_catalog_from_dir(tmp_path)
            self.assertEqual(fb_status, {'catalog_loaded': False, 'enemy_power_loaded': False})
            self.assertEqual(operator_catalog.CATALOG_VERSION, base_version)
            self.assertEqual(len(operator_catalog.CHESS_BY_IDENTIFIER), base_chess_count)
            self.assertNotIn(999, operator_catalog.CHESS_BY_IDENTIFIER)

        # Empty banned_units omits raw_banned_units
        clean_stats = MatchStats()
        clean_stats.set_players({1: 'Doctor'})
        self.assertNotIn('raw_banned_units', clean_stats.snapshot(self_seat=1)['battle_config'])

    def test_v312_t0_t1_protocol_unsealing_peaks_assists_and_round_lineups(self):
        from electron.prts_battle_core.wire import Message, decode_message
        from electron.prts_battle_core import operator_catalog as oc

        # Locate deterministic real chess identifiers for Irene (normal/golden), Thorns (normal), and a 5-cost DIY slot
        irene_a = oc.CHESS_BY_CHESS_ID['chess_char_5_03_a']['identifier']
        irene_b = oc.CHESS_BY_CHESS_ID['chess_char_5_03_b']['identifier']
        thorns_a = oc.CHESS_BY_CHESS_ID['chess_char_5_04_a']['identifier']
        diy5_a = oc.CHESS_BY_CHESS_ID['chess_char_5_diy1_a']['identifier']
        equip_hammer = next(k for k, v in oc.TRAP_BY_IDENTIFIER.items() if v.get('name') == '维式重锤')

        def build_full_300(stage_id='act3autochess_m05', self_seat=2):
            body = b''.join(wire_text(v) for v in ('mode_multi_abyss', stage_id, 'boss_4', 'boss_16'))
            body += struct.pack('!iBH', 778899, self_seat, 1) + wire_text('yanShip')
            squad_by_seat = {
                1: [
                    # Seat 1: Irene with skill_index=1 (raw=0), potential=6 (raw=5), uni_s1, slot_type=2
                    ('chess_char_5_03_a', 'char_4009_irene', 'tmpl_s1', 'aceffect_char_1', 'uniequip_002_irene', 'skin_1', 2, 5, 0, ('iberiaShip',), False),
                    # Seat 1 personal DIY: Logos with skill=3 (raw=2), pot=2 (raw=1)
                    ('chess_char_5_diy1_a', 'char_4133_logos', '', 'aceffect_char_4', 'uniequip_002_logos', 'skin_2', 4, 1, 2, ('arcaneShip',), False),
                    # Out-of-range raw skill/potential -> 0
                    ('chess_char_5_04_a', 'char_293_thorns', '', '', '', '', 0, 9, 255, ('iberiaShip',), False),
                ],
                2: [
                    # Seat 2: Irene with DIFFERENT skill_index=3 (raw=2), potential=1 (raw=0), uni_s2, slot_type=0
                    ('chess_char_5_03_a', 'char_4009_irene', '', 'aceffect_char_2', 'uniequip_003_irene', 'skin_3', 0, 0, 2, ('iberiaShip',), False),
                    ('chess_char_5_04_a', 'char_293_thorns', '', 'aceffect_char_3', 'uniequip_002_thorns', 'skin_4', 0, 3, 1, ('iberiaShip',), False),
                ],
            }
            body += struct.pack('!H', 2)
            for seat, label in ((1, 'SeatAlpha'), (2, 'SeatBeta')):
                body += wire_text(f'acc_{seat}') + struct.pack('!b', seat)
                slots = squad_by_seat[seat]
                body += struct.pack('!H', len(slots))
                for chess_id, char_id, tmpl_id, cult_id, uni_id, skin_id, stype, pot_rank, raw_sk, bonds, banned in slots:
                    body += (
                        wire_text(chess_id) + wire_text(char_id) + wire_text(tmpl_id)
                        + wire_text(cult_id) + wire_text(uni_id) + wire_text(skin_id)
                        + struct.pack('!BBB', stype, pot_rank, raw_sk)
                        + struct.pack('!H', len(bonds)) + b''.join(wire_text(b) for b in bonds)
                        + struct.pack('!B', 1 if banned else 0)
                    )
                body += wire_text('') + wire_text(label) + bytes(20) + struct.pack('!H', 0)
            body += struct.pack('!bBBq', 0, 3, 3, 0) + bytes(24)
            return frame(300, body)

        def build_prep(seat, round_no, shop_lv, pieces, equips, positions, bonds=(), skill_id='aceffect_band_90'):
            body = bytearray()
            body += struct.pack('!BhB', seat, 28, round_no)
            body += struct.pack('!7B', shop_lv, 0, 0, 0, 0, 0, 0)
            body += struct.pack('!HB', 0, 1)
            body += struct.pack('!H', len(pieces))
            for inst, eqs, ident in pieces:
                body += struct.pack('!i', inst) + wire_ints(eqs) + struct.pack('!HBBB', ident, 0, 0, 0)
            body += struct.pack('!H', len(equips))
            for eq_inst, eq_ident in equips:
                body += struct.pack('!iH', eq_inst, eq_ident)
            body += struct.pack('!H', 0)
            body += struct.pack('!H', len(positions))
            for inst, pos, b0, b1 in positions:
                body += struct.pack('!iiBB', inst, pos, b0, b1)
            body += struct.pack('!H', len(bonds)) + b''.join(bonds)
            body += struct.pack('!HBH', 0, 0, 0)
            body += struct.pack('!HBH', 0, 0, 0)
            body += struct.pack('!H', 0) + wire_text(skill_id) + bytes(13)
            return frame(306, bytes(body))

        a = Analyzer()
        a.accept(segment(OLD, 1, syn=True), 'up')
        dseq = 10
        useq = 2

        def feed_down(pkt):
            nonlocal dseq
            a.accept(segment(OLD[::-1], dseq, pkt), 'down')
            dseq += len(pkt)

        def feed_up(pkt):
            nonlocal useq
            a.accept(segment(OLD, useq, pkt), 'up')
            useq += len(pkt)

        # 1) Full 300 with stage_id & unsealed squad metadata
        feed_down(build_full_300())
        # R3 prep: Seat 1 & Seat 2 with packed coords (>= 65536) + bench slot 0 + bench slot -1
        # Seat 2 also holds Seat 1's DIY Logos (inst=203) -> must NOT inherit Seat 1's skill/uni/pot!
        bond_egir = bytes.fromhex('010028000a0504')  # egirShip active, base=40, temp=10, stacks=50, count=4
        feed_down(build_prep(
            1, 3, 4,
            pieces=[(101, (), irene_a), (102, (), thorns_a)],
            equips=[],
            positions=[(101, 131079, 2, 0), (102, 0, 0, 1)],
            bonds=(bond_egir,),
        ))
        feed_down(build_prep(
            2, 3, 4,
            pieces=[(201, (9001,), irene_a), (202, (), thorns_a), (203, (), diy5_a)],
            equips=[(9001, equip_hammer)],
            positions=[(201, 196615, 3, 0), (202, 0, 0, 0), (203, -1, 0, 0)],
            bonds=(bond_egir,),
        ))

        # 2) R3 self battle: up 371 fluctuates (500 -> peak 920/120 -> drops to 500/100)
        feed_down(boss_scene_frame(3, 4))
        for atk, spd in ((500, 100), (920, 120), (500, 100)):
            feed_up(frame(371, struct.pack('!BHHiii', 3, 0, 1, 201, atk, spd)))

        # 3) R4 prep + 328 same-round update + assist phase (367 + 313 dedup & attribution)
        feed_down(boss_scene_frame(4, 3))
        feed_down(build_prep(
            1, 4, 5,
            pieces=[(101, (), irene_b), (102, (), thorns_a)],
            equips=[],
            positions=[(101, 131079, 2, 0), (102, 0, 0, 0)],
            bonds=(bond_egir,),
        ))
        # Down 328 refreshes R4 seat 1 position & bonds (base=48, temp=16 -> stacks=64, opCount=4)
        bond_egir_r4 = bytes.fromhex('01003000100504')
        f328_r4 = frame(328, struct.pack('!BHiiBBiiBBH', 1, 2, 101, 196616, 1, 0, 102, 0, 0, 0, 1) + bond_egir_r4)
        feed_down(f328_r4)
        # Enter R4 assist with 3 escaped enemies (seat 2: 501, 502; seat 1: 503)
        feed_down(boss_scene_frame(4, 5, cooperative=[(2, 501, False, 'enemy_1045_hammer_2'), (2, 502, False, 'enemy_1043_zomsbr'), (1, 503, False, 'enemy_1043_zomsbr')]))
        # Realtime 367: seat 1 golden Irene (inst 101) kills 501 (will also be in 313 -> must dedup!)
        feed_up(frame(367, struct.pack('!iBBiB', 501, 0, 1, 101, 1)))
        # Settlement 313: 501 (dup of 367, is_special=True), 502 (attacker=0 -> skipped from operator table), 503 (self-owned by seat 1 -> victim_seats excludes 1!)
        b313 = bytearray(struct.pack('!BBH', 4, 0, 0))
        b313 += struct.pack('!H', 3)
        b313 += struct.pack('!BB', 1, 2) + wire_text('enemy_1045_hammer_2') + struct.pack('!iBBiB', 501, 0, 1, 101, 1)
        b313 += struct.pack('!BB', 1, 2) + wire_text('enemy_1043_zomsbr') + struct.pack('!iBBiB', 502, 0, 0, 0, 0)
        b313 += struct.pack('!BB', 1, 1) + wire_text('enemy_1043_zomsbr') + struct.pack('!iBBiB', 503, 0, 0, 101, 1)
        feed_up(frame(313, bytes(b313)))

        # 4) R7: Seat 2 triples Irene into golden (new inst=251) & hits higher peak 1450/160
        feed_down(boss_scene_frame(7, 3))
        feed_down(build_prep(
            2, 7, 5,
            pieces=[(251, (9001,), irene_b), (202, (), thorns_a)],
            equips=[(9001, equip_hammer)],
            positions=[(251, 196615, 2, 0), (202, 0, 0, 0)],
            bonds=(bond_egir,),
        ))
        feed_down(boss_scene_frame(7, 4))
        feed_up(frame(371, struct.pack('!BHHiii', 7, 0, 1, 251, 1450, 160)))

        # 5) R14 Boss phase (NO up 371 sent; seat 2 keeps golden Irene on board)
        feed_down(boss_scene_frame(14, 6, hp=1000000))

        snap = a.snapshot()
        self.assertEqual(a.parse_errors, 0)
        # Req 1 assertions: stage_id + squad metadata + strict own-seat isolation
        self.assertEqual(snap['stage_id'], 'act3autochess_m05')
        self.assertEqual(snap['battle_config']['stage_id'], 'act3autochess_m05')
        s1_squad = {s['char_id']: s for s in snap['lineups'][1]['squad']}
        self.assertEqual((s1_squad['char_4009_irene']['skill_index'], s1_squad['char_4009_irene']['potential'],
                          s1_squad['char_4009_irene']['uniequip_id'], s1_squad['char_4009_irene']['slot_type'],
                          s1_squad['char_4009_irene']['tmpl_id'], s1_squad['char_4009_irene']['cultivate_id']),
                         (1, 6, 'uniequip_002_irene', 2, 'tmpl_s1', 'aceffect_char_1'))
        self.assertEqual((s1_squad['char_293_thorns']['skill_index'], s1_squad['char_293_thorns']['potential']), (0, 0))

        # Req 2 assertions: pos == 0 in bench when packed board present
        self.assertEqual(snap['lineups'][1]['deployed_count'], 1)
        self.assertEqual([u['char_id'] for u in snap['lineups'][1]['deployed']], ['char_4009_irene'])
        self.assertEqual([u['char_id'] for u in snap['lineups'][1]['bench']], ['char_293_thorns'])
        self.assertEqual(snap['lineups'][2]['deployed_count'], 1)
        self.assertEqual([u['char_id'] for u in snap['lineups'][2]['deployed']], ['char_4009_irene'])
        self.assertEqual([u['char_id'] for u in snap['lineups'][2]['bench']], ['char_293_thorns'])

        # Own-seat isolation: Seat 1 Irene has skill=1/pot=6, Seat 2 Irene has skill=3/pot=1
        s1_irene = snap['lineups'][1]['deployed'][0]
        s2_irene = snap['lineups'][2]['deployed'][0]
        self.assertEqual((s1_irene['skill_index'], s1_irene['potential'], s1_irene['uniequip_id']), (1, 6, 'uniequip_002_irene'))
        self.assertEqual((s2_irene['skill_index'], s2_irene['potential'], s2_irene['uniequip_id']), (3, 1, 'uniequip_003_irene'))
        # Check teammate DIY piece on R3 seat 2 did NOT steal Seat 1's squad metadata
        s2_only_stats = MatchStats()
        s2_only_stats.set_roster_squads(a.current[1].model.squads)
        s2_only_stats.set_shops([{'seat': 2, 'round': 3, 'shop_level': 4, 'pieces': {203: diy5_a}, 'positions': {203: 131079}}])
        s2_diy = s2_only_stats.snapshot(self_seat=2)['lineups'][2]['deployed'][0]
        self.assertEqual(s2_diy['char_id'], 'char_4133_logos')
        self.assertNotIn('skill_index', s2_diy)
        self.assertNotIn('uniequip_id', s2_diy)
        self.assertNotIn('potential', s2_diy)

        # Req 3 assertions: R14 persistent peaks + golden inst inheritance + non-self exclusion
        self.assertEqual((s2_irene['peak_atk'], s2_irene['peak_atk_speed'], s2_irene['peak_round']), (1450, 160, 7))
        self.assertNotIn('peak_atk', s1_irene)
        self.assertNotIn('peak_atk_speed', s1_irene)
        self.assertNotIn('peak_round', s1_irene)
        self.assertEqual(snap['self_operator_peaks'], [{
            'char_id': 'char_4009_irene',
            'name': '艾丽妮',
            'peak_atk': 1450,
            'peak_atk_speed': 160,
            'peak_round': 7,
            'series': [[3, 920, 120], [7, 1450, 160]],
        }])

        # Req 4 assertions: assist_kills_by_operator dedup (501 once + 503 once = 2), attacker=0 skipped, victim_seats excludes self seat 1
        r4 = snap['rounds'][4]
        self.assertEqual(r4['assists'][1], 3)
        self.assertEqual(r4['assist_kills_by_operator'], [{
            'seat': 1,
            'name': '艾丽妮',
            'char_id': 'char_4009_irene',
            'is_golden': True,
            'kills': 2,
            'elite_kills': 1,
            'victim_seats': [2],
        }])

        # Req 5 assertions: active_bonds detailed fields
        s1_bond = snap['lineups'][1]['active_bonds'][0]
        self.assertEqual(s1_bond, {
            'bond_id': 'egirShip',
            'name': '阿戈尔',
            'active': True,
            'count': 4,
            'base_stacks': 48,
            'temp_stacks': 16,
            'stacks': 64,
        })

        # Req 6 assertions: round_lineups snapshots & down 328 same-round refresh without mutating earlier rounds
        rl = snap['round_lineups']
        self.assertEqual(rl['3']['2']['shop_level'], 4)
        self.assertEqual(rl['3']['2']['deployed'][0]['name'], '艾丽妮')
        self.assertEqual(rl['3']['2']['deployed'][0]['equip_names'], ['维式重锤'])
        self.assertEqual(rl['3']['2']['deployed'][0]['pos_meta'], [3, 0])
        self.assertEqual(rl['3']['2']['bench'], ['棘刺', '逻各斯'])
        self.assertEqual(rl['3']['1']['deployed'][0]['position'], 131079)
        # R4 seat 1 reflects down 328 updated position 196616, pos_meta [1, 0], stacks 64!
        self.assertEqual(rl['4']['1']['deployed'][0]['position'], 196616)
        self.assertEqual(rl['4']['1']['deployed'][0]['pos_meta'], [1, 0])
        self.assertEqual(rl['4']['1']['bench'], ['棘刺'])
        self.assertEqual(rl['4']['1']['active_bonds'], [{'bond_id': 'egirShip', 'name': '阿戈尔', 'count': 4, 'stacks': 64, 'active': True}])

    def test_empty_layout_inspector_skips_process_attach_completely(self):
        from electron.prts_battle_core.pc_inspector import PcBattleInspector

        called = []
        inspector = PcBattleInspector(layout_registry={}, source_factory=lambda: called.append(1) or None)
        for _ in range(5):
            self.assertIsNone(inspector.poll())
        self.assertEqual(called, [])
        self.assertEqual(inspector.status, 'standby')

    def test_npcap_loopback_without_bound_address_is_only_used_for_loopback(self):
        import ctypes as ct
        import socket
        from electron.prts_battle_core.npcap_input import _Device, _device_for

        device = _Device(name=b'\\Device\\NPF_Loopback')

        class Devices:
            def pcap_findalldevs(self, dest, error):
                ct.cast(dest, ct.POINTER(ct.POINTER(_Device)))[0] = ct.pointer(device)
                return 0

            def pcap_freealldevs(self, devices):
                pass

        lib = Devices()
        self.assertEqual(device.name, _device_for(lib, socket.inet_aton('127.0.0.1'), None))
        self.assertIsNone(_device_for(lib, socket.inet_aton('198.18.0.1'), None))
        device.name = b'\\Device\\NPF_OTHER'
        self.assertIsNone(_device_for(lib, socket.inet_aton('127.0.0.1'), None))

    def test_segments_uu_loopback_and_external_receive_only_game_connections(self):
        import socket
        from unittest.mock import Mock
        from electron.prts_battle_core.npcap_input import NpcapReceiver, ipv4_payload

        uu = (('127.0.0.1', 50857), ('127.0.0.1', 1111))
        payload = settle_frame(3, 0)
        ip = socket.inet_aton(uu[0][0])

        def downlink(port):
            ipv4 = struct.pack('!BBHHHBBH4s4s', 0x45, 0, 40 + len(payload), 0, 0, 64, 6, 0, ip, ip)
            tcp = struct.pack('!HHIIBBHHH', 1111, port, 100, 10, 0x50, 0x18, 1024, 0, 0)
            return ipv4_payload(b'\x02\0\0\0' + ipv4 + tcp + payload, 0)

        loopback, external = Mock(spec=NpcapReceiver), Mock(spec=NpcapReceiver)
        loopback.recv.side_effect = [downlink(50858), downlink(50857), None]
        external.recv.return_value = None
        adapters = {uu[0][0]: loopback, OLD[0][0]: external}
        statuses = []
        with patch('electron.prts_battle_core.windows_capture.list_process_map', return_value={101: ('arknights.exe', 0)}), \
             patch('electron.prts_battle_core.windows_capture.game_connections', return_value={uu, OLD}), \
             patch('electron.prts_battle_core.windows_capture.open_receiver', side_effect=adapters.__getitem__) as opened, \
             redirect_stderr(io.StringIO()):
            stream = segments(Event(), statuses.append)
            try:
                packet, direction = next(stream)
                self.assertEqual((uu[1], uu[0], payload, 'down'), (packet.src, packet.dst, packet.payload, direction))
                self.assertEqual('listening', statuses[-1])
                self.assertEqual(set(adapters), {call.args[0] for call in opened.call_args_list})
            finally:
                stream.close()
        loopback.close.assert_called_once()
        external.close.assert_called_once()

    def test_segments_clash_loopback_cools_down_while_tun_self_heals(self):
        from electron.prts_battle_core.npcap_input import NpcapReceiver

        class _FlakyNpcap(NpcapReceiver):
            def __init__(self, fail_recv=False):
                self.fail_recv = fail_recv
                self.closed = False

            def recv(self):
                if self.fail_recv:
                    raise OSError('Meta Tunnel reset')
                return None

            def close(self):
                self.closed = True

        pc_conns = {
            (('127.0.0.1', 50857), ('127.0.0.1', 7897)),
            (('198.18.0.1', 64944), ('106.14.143.69', 6100)),
        }
        attempts = []
        flaky = _FlakyNpcap(fail_recv=True)
        healthy = _FlakyNpcap(fail_recv=False)
        open_plan = iter([OSError('TUN initializing'), flaky, healthy])
        now = 0.0

        def fake_open(addr):
            attempts.append((addr, now))
            if addr.startswith('127.'):
                raise OSError('No loopback adapter')
            nxt = next(open_plan)
            if isinstance(nxt, Exception):
                raise nxt
            return nxt

        stopped = Event()
        statuses = []
        with patch('electron.prts_battle_core.windows_capture.list_process_map', return_value={101: ('arknights.exe', 0)}), \
             patch('electron.prts_battle_core.windows_capture.game_connections', return_value=pc_conns), \
             patch('electron.prts_battle_core.windows_capture.monotonic', side_effect=lambda: now), \
             patch('electron.prts_battle_core.windows_capture.open_receiver', side_effect=fake_open), \
             patch.object(stopped, 'wait', return_value=False), \
             redirect_stderr(io.StringIO()):
            stream = segments(stopped, statuses.append)
            try:
                self.assertIsNone(next(stream))
                self.assertEqual(statuses[-1], 'connecting')
                now = 0.5
                self.assertIsNone(next(stream))
                self.assertEqual(statuses[-1], 'listening')
                self.assertTrue(flaky.closed)
                for now in (1.0, 2.0, 14.0, 15.0, 15.5, 16.0):
                    self.assertIsNone(next(stream))
                    self.assertEqual('listening', statuses[-1])
                self.assertEqual([0.0, 0.5, 15.5], [t for ip, t in attempts if ip.startswith('127.')])
                self.assertEqual([0.0, 0.5, 0.5], [t for ip, t in attempts if ip == '198.18.0.1'])
                # The remaining loopback must be retried immediately when the TUN disappears.
                pc_conns.remove((('198.18.0.1', 64944), ('106.14.143.69', 6100)))
                now = 16.5
                self.assertIsNone(next(stream))
                self.assertEqual(('127.0.0.1', 16.5), attempts[-1])
                self.assertEqual('connecting', statuses[-1])
                self.assertTrue(healthy.closed)
            finally:
                stream.close()

    def test_non_stronghold_reassembly_overflow_does_not_kill_worker_as_incompatible(self):
        from electron.prts_battle_core.live import collect_reports

        https_conn = (('198.18.0.1', 53340), ('198.18.0.19', 443))
        overflow_segments = [
            (Segment(0.1 * i, https_conn[0], https_conn[1], b'X' * 16, 1000 + i * 9_000_000, False, True, False, False), 'up')
            for i in range(25)
        ]
        statuses = []
        with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
            collect_reports(overflow_segments, Event(), statuses.append, inspector=None)
        self.assertNotIn('incompatible', statuses)

    def test_unresolved_diy_uses_chinese_placeholder_and_reconnect_300_salvages_roster(self):
        from electron.prts_battle_core.operator_catalog import CHESS_BY_CHESS_ID, resolve_chess_identifier

        diy3_b = CHESS_BY_CHESS_ID['chess_char_5_diy3_b']['identifier']
        # Without squads, resolve_chess_identifier must return readable placeholder rather than raw chess_char_5_diy3_b
        unresolved = resolve_chess_identifier(diy3_b)
        self.assertIsNotNone(unresolved)
        self.assertEqual(unresolved['char_id'], '')
        self.assertEqual(unresolved['name'], '自选外援（5本#3）')

        # round_lineups must also store readable placeholder when midstream capture misses down 300
        match = MatchStats()
        match.set_shops([{
            'seat': 4, 'round': 14, 'shop_level': 5, 'refresh_seq': 1, 'shop': [],
            'pieces': {1359: diy3_b}, 'equips': {}, 'traps': {},
            'positions': {1359: 196614}, 'pos_meta': {1359: (1, 0)},
            'effects': (), 'goods_type': 0, 'special_refresh': 0, 'skill_id': '',
        }])
        snap = match.snapshot()
        self.assertEqual(snap['round_lineups']['14']['4']['deployed'][0]['name'], '自选外援（5本#3）')

        # Mid-match (round 14) reconnect down 300 whose scene tail triggers WireError must STILL salvage roster squads & players
        def s(v: str) -> bytes:
            b = v.encode('utf-8')
            return struct.pack('!H', len(b)) + b

        roster = bytearray()
        for field in ('mode_multi_abyss', 'stage_test', 'boss_13', 'boss_14'):
            roster += s(field)
        roster += struct.pack('!iBH', 42, 2, 1) + s('bond_yan')
        # 1 player roster entry for seat 4 carrying chess_char_5_diy3_a -> char_1050_chen3
        roster += struct.pack('!H', 1)
        roster += s('acc4') + struct.pack('!bH', 4, 1)
        for field in ('chess_char_5_diy3_a', 'char_1050_chen3', '', '', '', ''):
            roster += s(field)
        roster += struct.pack('!BBBH', 4, 0, 2, 0) + struct.pack('!B', 0)  # slot_type, pot, skill, bonds=0, is_banned=0
        roster += s('') + s('四号队友')
        # _skip(('str','str','str','str','str',5,'str',1,'str')) + banned_units=0
        roster += (s('') * 5) + bytes(5) + s('') + bytes(1) + s('') + struct.pack('!H', 0)
        # Truncated round-14 scene header -> triggers WireError after _roster succeeds (scene_round=14, NOT 0/1)
        corrupted_scene = struct.pack('!bBBq', 0, 6, 14, 0) + b'\xff\xff'
        analyzer = Analyzer()
        conn_key = (('10.0.0.2', 50000), ('10.0.0.1', 30000))
        # First align decoder with a valid R14 boss scene, then feed the corrupted reconnect 300 frame
        analyzer.accept(Segment(1.0, conn_key[1], conn_key[0], boss_scene_frame(14, 6, hp=13_894_650), 100, False, True, False, False), 'down')
        rec_frame = frame(300, bytes(roster) + corrupted_scene)
        analyzer.accept(Segment(2.0, conn_key[1], conn_key[0], rec_frame, 100 + len(boss_scene_frame(14, 6, hp=13_894_650)), False, True, False, False), 'down')
        conn = analyzer.connections[conn_key]
        self.assertEqual(conn.model.players.get(4), '四号队友')
        self.assertEqual(conn.model.battle_config.get('mode_id'), 'mode_multi_abyss')
        self.assertEqual(conn.model.resolve_boss_attacker(4, diy3_b, official=True), ('char_1050_chen3', '赤刃明霄陈'))

    def test_boss_combat_duration_excludes_prespawn_intro_and_postkill_tail(self):
        from electron.prts_battle_core.combat_meter import build_protocol_telemetry

        # 1. Normal full capture: 120s countdown -> Boss spawns & first hit at ~112s (seq=80),
        #    killed at seq=280, followed by 3.5s trailing settlement frames (seq=281..315).
        match = MatchStats()
        match.set_phase(14, 'boss')
        match.rounds[14].boss_hp = 10_000_000
        for seq in (1, 10, 40, 79):
            match.add_step(14, seq, [(8, (10_000_000, 1)), (9, (120 - seq // 10, 0))])
        # Before first damage lands, duration is not counted yet (does not tick 1s..8s during intro)
        pre_snap = match.snapshot()['rounds'][14]
        self.assertNotIn('boss_duration', pre_snap)

        # First damage at seq=80 -> combat starts; Boss dies at seq=280 -> combat ends
        match.add_step(14, 80, [(3, (200_000, 42, 0, 1))], uplink=True)
        match.add_step(14, 80, [(8, (9_800_000, 1)), (9, (112, 0)), (20, (1, 42, 200_000))])
        match.add_step(14, 180, [(8, (5_000_000, 1)), (9, (102, 0)), (20, (1, 42, 5_000_000))])
        match.add_step(14, 280, [(8, (0, 1)), (9, (92, 0)), (20, (1, 42, 10_000_000))])
        # Post-kill animation / trailing settlement frames MUST NOT inflate duration or timeline
        for seq in (290, 305, 315):
            match.add_step(14, seq, [(8, (0, 1)), (9, (89, 0)), (20, (1, 42, 10_000_000))])

        snap = match.snapshot()
        r14 = snap['rounds'][14]
        self.assertEqual(r14['boss_duration'], 20.1)
        self.assertEqual(r14['boss_timeline'][0], [0.1, 200_000.0])
        self.assertEqual(r14['boss_timeline'][-1], [20.1, 10_000_000.0])
        tele = build_protocol_telemetry(snap)
        self.assertEqual(tele['logic_seconds'], 20.1)
        self.assertEqual(tele['operators'][0]['active_seconds'], 20.1)
        self.assertEqual(tele['operators'][0]['active_dps'], round(10_000_000 / 20.1, 1))

        # 2. Sparse 1Hz downlink: seq=80 full HP -> seq=90 first damage (1.2M) -> seq=280 kill
        sparse = MatchStats()
        sparse.set_phase(14, 'boss')
        sparse.rounds[14].boss_hp = 10_000_000
        sparse.add_step(14, 10, [(8, (10_000_000, 1)), (9, (119, 0))])
        sparse.add_step(14, 80, [(8, (10_000_000, 1)), (9, (112, 0))])
        sparse.add_step(14, 90, [(8, (8_800_000, 1)), (20, (1, 42, 1_200_000))])
        sparse.add_step(14, 280, [(8, (0, 1)), (20, (1, 42, 10_000_000))])
        sp_snap = sparse.snapshot()
        self.assertEqual(sp_snap['rounds'][14]['boss_duration'], 20.0)
        self.assertEqual(sp_snap['rounds'][14]['boss_timeline'][0], [1.0, 1_200_000.0])
        sp_tele = build_protocol_telemetry(sp_snap)
        self.assertEqual(sp_tele['timeline'][0]['dps'], 1_200_000.0)

        # 3. Full 120s timeout survival (seq=1..1200, first hit at seq=80) -> ~112.1s, NOT 120.0s
        timeout = MatchStats()
        timeout.set_phase(14, 'boss')
        timeout.rounds[14].boss_hp = 50_000_000
        timeout.add_step(14, 1, [(8, (50_000_000, 1)), (9, (120, 0))])
        timeout.add_step(14, 79, [(8, (50_000_000, 1)), (9, (112, 0))])
        timeout.add_step(14, 80, [(8, (49_000_000, 1))])
        timeout.add_step(14, 1200, [(8, (10_000_000, 1)), (9, (0, 0))])
        self.assertEqual(timeout.snapshot()['rounds'][14]['boss_duration'], 112.1)

        # 4. Midstream join at seq=600 when Boss already lost 60% HP (no pre-combat seen):
        #    MUST NOT subtract seq=600 (which would falsely explode DPS over 2.0s!).
        mid = MatchStats()
        mid.set_phase(14, 'boss')
        mid.rounds[14].boss_hp = 10_000_000
        mid.add_step(14, 600, [(8, (4_000_000, 1)), (20, (1, 42, 6_000_000))])
        mid.add_step(14, 620, [(8, (0, 1)), (20, (1, 42, 10_000_000))])
        mid.add_step(14, 650, [(8, (0, 1))])  # trailing post-kill still frozen at kill seq=620!
        self.assertEqual(mid.snapshot()['rounds'][14]['boss_duration'], 62.0)

        # 5. Reconnect merge splits pre-combat, first hit, kill, and post-kill frames across 2 models
        m1, m2 = MatchStats(), MatchStats()
        for m in (m1, m2):
            m.set_phase(14, 'boss')
            m.rounds[14].boss_hp = 10_000_000
        m1.add_step(14, 10, [(8, (10_000_000, 1))])
        m1.add_step(14, 79, [(8, (10_000_000, 1))])
        m2.add_step(14, 80, [(8, (9_500_000, 1))])
        m2.add_step(14, 280, [(8, (0, 1))])
        m2.add_step(14, 310, [(8, (0, 1))])
        m1.merge_reconnect(m2)
        self.assertEqual(m1.snapshot()['rounds'][14]['boss_duration'], 20.1)

        # 6. Same-tick race: downlink seq=80 still shows full HP 20ms BEFORE uplink seq=80 op=3 hit arrives
        race = MatchStats()
        race.set_phase(14, 'boss')
        race.rounds[14].boss_hp = 10_000_000
        race.add_step(14, 1, [(8, (10_000_000, 1)), (9, (120, 0))])
        race.add_step(14, 79, [(8, (10_000_000, 1)), (9, (112, 0))])
        race.add_step(14, 80, [(8, (10_000_000, 1)), (9, (112, 0))])
        race.add_step(14, 80, [(3, (150_000, 42, 0, 1))], uplink=True)
        race.add_step(14, 280, [(8, (0, 1))])
        self.assertEqual(race.snapshot()['rounds'][14]['boss_duration'], 20.1)


if __name__ == '__main__':
    unittest.main()
