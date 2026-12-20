# 青逝痕 Tenkinoko 制作
"""Emits only local battle summaries; no external connections or files."""

import ctypes as ct
import hashlib
import json
import os
import sys
from threading import Event, Thread
from time import monotonic

from .analyzer import Analyzer
from .combat_meter import ArenaTelemetryCoordinator
from .pc_inspector import PcBattleInspector
from .wave_power import enemy_template
from .windows_capture import RetiredConnections, segments


def print_event(value: dict) -> None:
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)


def self_check() -> None:
    enemy = enemy_template("enemy_10001_trslim")
    if not enemy or not isinstance(Analyzer().snapshot().get("rounds"), dict):
        raise RuntimeError("本地战报资源不完整")
    print("PRTS_BATTLE_REPORT_READY")


def _enable_dpi_awareness() -> None:
    if not hasattr(ct, "windll"):
        return
    try:
        set_ctx = ct.windll.user32.SetProcessDpiAwarenessContext
        if hasattr(set_ctx, "argtypes"):
            set_ctx.argtypes = [ct.c_void_p]
            set_ctx.restype = ct.c_int
        if set_ctx(ct.c_void_p(-4)):
            return
    except Exception:
        pass
    try:
        set_aware = ct.windll.shcore.SetProcessDpiAwareness
        if hasattr(set_aware, "argtypes"):
            set_aware.argtypes = [ct.c_int]
            set_aware.restype = ct.c_long
        if set_aware(2) == 0:
            return
    except Exception:
        pass
    try:
        ct.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


def serve() -> None:
    _enable_dpi_awareness()
    sys.stdout.reconfigure(encoding="utf-8")
    if not ct.windll.shell32.IsUserAnAdmin():
        print_event({"kind": "status", "status": "permission"})
        return
    stopped = Event()

    def stop_with_parent() -> None:
        try:
            # 不持有 Python 缓冲流的锁，采集异常也能直接退出。
            os.read(sys.stdin.fileno(), 1)
        except OSError:
            pass
        finally:
            stopped.set()

    Thread(target=stop_with_parent, daemon=True).start()
    last_status = ""
    last_source: dict | None = None

    def status(value: str) -> None:
        nonlocal last_status
        if value != last_status:
            print_event({"kind": "status", "status": value})
            last_status = value

    def source(payload: dict) -> None:
        nonlocal last_source
        event = {
            "kind": "source",
            "client": payload.get("client", "none"),
            "mumuWindow": payload.get("mumuWindow"),
        }
        if payload.get("windowTarget"):
            event["windowTarget"] = payload["windowTarget"]
        if event != last_source:
            print_event(event)
            last_source = event

    inspector = PcBattleInspector()
    try:
        collect_reports(segments(stopped, status, on_source=source), stopped, status, inspector=inspector)
    finally:
        inspector.close()


def collect_reports(results, stopped: Event, status, *, inspector: PcBattleInspector | None = None) -> None:
    analyzer = Analyzer()
    telemetry_coord = ArenaTelemetryCoordinator()
    last_report = None
    last_count = -1
    last_progress = None
    last_telemetry_tick = -1
    next_report = 0.0
    next_inspector_poll = 0.0
    next_diagnostics = 0.0
    next_recovery = 0.0
    payloads = {"up": 0, "down": 0}
    payload_bytes = {"up": 0, "down": 0}
    round_count = 0
    report_details = (0, 0, 0)
    failures = 0
    processing_errors = 0
    data_errors = (ValueError, TypeError, KeyError, IndexError, OverflowError)

    def poll_inspector(force: bool = False) -> bool:
        nonlocal next_inspector_poll, last_telemetry_tick
        if inspector is None:
            return False
        now = monotonic()
        if not force and now < next_inspector_poll:
            return False
        next_inspector_poll = now + 0.25
        conn = analyzer.current[1] if analyzer.current and not analyzer.current[1].closed else None
        in_stronghold = conn is not None
        mode_id = str(conn.model.battle_config.get("mode_id") or "") if conn else ""
        round_no = conn.model.current_round if conn else 0
        phase = (
            conn.last_phase[1] if conn and conn.last_phase
            else (conn.provisional_phase[1] if conn and conn.provisional_phase else "")
        )
        frame = inspector.poll()
        snap = telemetry_coord.accept_battle_frame(
            frame,
            in_stronghold=in_stronghold,
            match_serial=conn.serial if conn else None,
            mode_id=mode_id,
            round_number=round_no,
            phase=phase,
        )
        new_tick = snap["logic_tick"] if snap else -1
        changed = new_tick != last_telemetry_tick
        last_telemetry_tick = new_tick
        return changed

    def send_report(force: bool = False, idle: bool = False, telemetry_changed: bool = False) -> None:
        nonlocal last_count, last_progress, next_report, last_report, round_count, report_details
        now = monotonic()
        if not analyzer.current:
            if inspector is not None:
                solo = telemetry_coord.build_solo_report(inspector.status)
                if solo is not None:
                    encoded = json.dumps({"kind": "report", "report": solo}, ensure_ascii=False, allow_nan=False)
                    if encoded != last_report:
                        print(encoded, flush=True)
                        last_report = encoded
                    return
                if last_report is not None:
                    print_event({"kind": "report", "report": None})
                    last_report = None
            return
        conn = analyzer.current[1]
        model = conn.model
        banned_units_sig = tuple(
            (
                seat,
                tuple(
                    (str(item.get("bond_id") or ""), tuple(item.get("chess_identifiers") or ()))
                    for item in items
                ),
            )
            for seat, items in sorted(model.banned_units.items())
        )
        active = model.rounds.get(model.current_round)
        is_terminal_for_trace = bool(conn.closed or conn.trace_scene_ended or conn.player in model.eliminated or
                                     (model.defeated_boss_rounds and model.expected_boss_rounds()[-1] in model.defeated_boss_rounds))
        progress = (conn.generation, conn.closed, conn.serial, conn.player, model.current_round, is_terminal_for_trace,
                    conn.last_phase, conn.provisional_phase, conn.last_state, len(model.rounds), model.banned_bonds,
                    banned_units_sig, conn.player in model.ban_roster_seats,
                    tuple(sorted(model.shop_levels.items())), tuple(sorted(model.streaks.items())),
                    len(active.realtime_self_escapes) if active else 0,
                    len(active.realtime_help_escapes) if active else 0, bool(active and active.boss_ended),
                    tuple(sorted(model.defeated_boss_rounds)), len(model.broadcast_milestones),
                    analyzer.report_events[311], analyzer.report_events[313],
                    len(model.squads), len(model.seat_loadouts), model.loadout_revision, tuple(sorted(model.player_game_states.items())),
                    tuple(sorted(model.player_conn_states.items())), model.prep_force_end_ts,
                    model.reminders.get(conn.player), model.bond_stacks_revision, last_telemetry_tick)
        if progress == last_progress and not telemetry_changed and (analyzer.message_count == last_count or (not force and now < next_report)):
            return
        if conn.closed and last_report is None and last_progress and last_progress[:3] == progress[:3]:
            return  # This closed match was already emitted and cleared.
        if not (last_report or model.rounds or model.battle_config or model.banned_bonds or model.banned_units or force or idle):
            # 同一批数据里的初始预告和场景合并显示；即使缺场景，空闲时也会发出预告。
            return
        last_count = analyzer.message_count
        last_progress = progress
        next_report = now + (0.10 if conn.last_phase and conn.last_phase[1] == 'boss' else 0.25)
        report = telemetry_coord.enrich_report(
            analyzer.snapshot(include_prep_trace=is_terminal_for_trace),
            inspector.status if inspector is not None else "standby",
        )
        rounds = report["rounds"]
        round_count = len(rounds)
        report_details = (
            sum(row["phase"] not in ("", "other") for row in rounds.values()),
            sum(wave["planned"] is not None for row in rounds.values()
                for wave in row.get("wave_power", {}).get("rows", ())),
            len(report["spawn_plan"]),
        )
        if round_count or report["spawn_plan"] or report["battle_config"]:
            capture = report["capture"]
            report["capture"] = {
                key: capture[key]
                for key in ("match", "round", "phase", "state", "self", "self_basis")
                if key in capture
            }
            if active and active.self_finish_seen:
                report["capture"]["finishedRound"] = model.current_round
            if conn.match_key and conn.match_key[1]:
                # Opaque local identity survives worker restart and spectator seat changes.
                # Do not send roster identifiers, seed, socket or generation to the UI.
                identity = json.dumps(conn.match_key[:2], separators=(",", ":"))
                report["capture"]["continuity"] = hashlib.sha256(identity.encode()).hexdigest()[:32]
            # Keep display names only in the local renderer feed; diagnostics contain counts, not names.
            encoded = json.dumps({"kind": "report", "report": report}, ensure_ascii=False, allow_nan=False)
            if encoded != last_report:
                print(encoded, flush=True)
                last_report = encoded
            if not conn.closed:
                return
        if last_report is not None:
            print_event({"kind": "report", "report": None})
            last_report = None
        round_count = 0
        report_details = (0, 0, 0)

    def send_diagnostics(force: bool = False) -> None:
        nonlocal next_diagnostics
        now = monotonic()
        if not force and now < next_diagnostics:
            return
        next_diagnostics = now + 2.0
        print("PRTS_REPORT_DIAG", payloads["down"], payloads["up"], analyzer.wire_ordinal,
              analyzer.message_count, round_count, analyzer.parse_errors, analyzer.reassembly_errors,
              analyzer.waiting_streams, file=sys.stderr, flush=True)
        print("PRTS_REPORT_DETAIL", *(analyzer.report_events[key] for key in (300, 302, 303, 311, 313)),
              analyzer.scene_candidate_rejections, *report_details, processing_errors,
              file=sys.stderr, flush=True)
        print("PRTS_REPORT_BYTES", payload_bytes["down"], payload_bytes["up"], file=sys.stderr, flush=True)
        print("PRTS_REPORT_BOSS", *(analyzer.boss_events[key] for key in
              ("phase", "terminal", "runtime", "rank", "ratio", "unassigned", "inferred")), file=sys.stderr, flush=True)
        unknown = []
        for key, count in analyzer.unknown.most_common(12):
            direction, message_id = key.split(" ", 1)
            unknown.extend((0 if direction == "down" else 1, int(message_id), count))
        print("PRTS_REPORT_UNKNOWN", *unknown, file=sys.stderr, flush=True)
        conn = analyzer.current[1] if analyzer.current else None
        if conn is not None and conn.model.seat_loadouts:
            bond_tokens = []
            for seat in sorted(conn.model.seat_loadouts):
                if seat not in range(1, 5):
                    continue
                raw_bonds = [
                    str(b).lower()
                    for b in (conn.model.seat_loadouts[seat].get("raw_bonds") or ())
                    if isinstance(b, str) and len(b) == 14 and all(ch in "0123456789abcdefABCDEF" for ch in b)
                ][:26]
                if raw_bonds:
                    bond_tokens.append(f"{seat}:{','.join(raw_bonds)}")
            if bond_tokens:
                print("PRTS_REPORT_BONDS", *bond_tokens, file=sys.stderr, flush=True)

    try:
        for result in results:
            messages = analyzer.message_count
            parse_errors_before = analyzer.parse_errors
            try:
                if result is None:
                    now = monotonic()
                    if now >= next_recovery:
                        next_recovery = now + 0.25
                        analyzer.resume_acknowledged_gaps(now)
                elif isinstance(result, RetiredConnections):
                    analyzer.retire_connections(result.keys)
                else:
                    segment, direction = result
                    if segment.payload:
                        payloads[direction] += 1
                        payload_bytes[direction] += len(segment.payload)
                    analyzer.accept(segment, direction)
            except data_errors:
                failures += 1
                processing_errors += 1
            else:
                if analyzer.message_count > messages:
                    failures = 0
                # 仅累计已对齐卫戍帧的协议解析错误，避免非卫戍连接（HTTPS/本地代理）TCP 缓冲重置误判为协议不兼容并杀死采集进程。
                failures += analyzer.parse_errors - parse_errors_before
            if failures >= 20:
                status("incompatible")
                break
            telemetry_changed = poll_inspector()
            send_report(idle=result is None, telemetry_changed=telemetry_changed)
            send_diagnostics()
    except OSError:
        if not stopped.is_set():
            status("unavailable")
    except data_errors:
        status("incompatible")
    if not stopped.is_set():
        try:
            send_report(force=True)
        except data_errors:
            status("incompatible")
        send_diagnostics(force=True)
