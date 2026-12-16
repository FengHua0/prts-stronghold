# 青逝痕 Tenkinoko 制作
"""Clean-room operator, chess piece, equip, strategist, and mode catalog for PRTS telemetry."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
from typing import Any, Mapping

_BUNDLED_CATALOG_PATH = Path(__file__).with_name("stronghold_catalog.json")
_BUNDLED_ENEMY_POWER_PATH = Path(__file__).with_name("enemy_power.json")
_CATALOG_PATH = _BUNDLED_CATALOG_PATH

_EXPLICIT_OPERATOR_ALIASES: dict[str, str] = {
    # Explicit aliases & Stronghold-specific entries guaranteed even if JSON is trimmed
    "char_4046_ebnhlz": "黑键",
    "char_4046_ebnholz": "黑键",
    "char_4047_pianst": "车尔尼",
    "char_4047_czerny": "车尔尼",
    "char_4166_varkis": "摆渡人",
    "char_1035_wisdel": "维什戴尔",
    "char_4133_logos": "逻各斯",
    "char_4116_blkkgt": "锏",
    "char_2025_shu": "黍",
}

_DEFAULT_STRATEGIST_NAMES: dict[str, str] = {
    "band_kalts": "凯尔希",
    "band_logos": "逻各斯",
    "band_agoat": "艾雅法拉",
    "band_mechan": "Mechanist",
    "band_duyaoy": "杜遥夜",
    "band_jesca": "杰西卡",
    "band_zumama": "森蚺",
    "band_lisa": "铃兰",
    "band_bison": "拜松",
    "band_silent": "赫默",
    "band_closure": "可露希尔",
    "band_lin": "林",
    "band_swire": "诗怀雅",
}

_DEFAULT_POOL_COPIES: dict[str, int] = {"1": 12, "2": 14, "3": 18, "4": 16, "5": 8, "6": 5}
_DEFAULT_OPERATOR_POOL_COPIES = {"char_249_mlyss": {"single": 4, "multi": 8}}

_DEFAULT_BONDS: dict[str, dict[str, Any]] = {
    "yanShip": {"ident": 1, "name": "炎", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "炎"},
    "sargonShip": {"ident": 2, "name": "萨尔贡", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "萨尔"},
    "victoriaShip": {"ident": 3, "name": "维多利亚", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "维多"},
    "kjeragShip": {"ident": 4, "name": "谢拉格", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "谢拉"},
    "egirShip": {"ident": 5, "name": "阿戈尔", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "阿戈", "aliases": ["aegirShip"]},
    "siracusaShip": {"ident": 6, "name": "叙拉古", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "叙拉"},
    "kazimierzShip": {"ident": 7, "name": "卡西米尔", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "卡西"},
    "ursusShip": {"ident": 8, "name": "乌萨斯", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "乌萨"},
    "iberiaShip": {"ident": 9, "name": "伊比利亚", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "伊比"},
    "lethaniaShip": {"ident": 10, "name": "莱塔尼亚", "kind": "core", "threshold": 3, "bench_activatable": False, "short_name": "莱塔", "aliases": ["leithanienShip"]},
    "preciShip": {"ident": 11, "name": "精准", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "精准"},
    "swiftShip": {"ident": 12, "name": "迅捷", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "迅捷"},
    "skillfulShip": {"ident": 13, "name": "灵巧", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "灵巧"},
    "steadShip": {"ident": 14, "name": "坚守", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "坚守"},
    "deputShip": {"ident": 15, "name": "助力", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "助力"},
    "visiShip": {"ident": 16, "name": "远见", "kind": "sub", "threshold": 2, "bench_activatable": True, "short_name": "远见"},
    "miraShip": {"ident": 17, "name": "奇迹", "kind": "sub", "threshold": 2, "bench_activatable": True, "short_name": "奇迹"},
    "investShip": {"ident": 18, "name": "投资人", "kind": "sub", "threshold": 3, "bench_activatable": True, "short_name": "投资"},
    "raidShip": {"ident": 19, "name": "突袭", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "突袭"},
    "indomShip": {"ident": 20, "name": "不屈", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "不屈"},
    "maniShip": {"ident": 21, "name": "调和", "kind": "sub", "threshold": 1, "bench_activatable": False, "short_name": "调和"},
    "emptyShip": {"ident": 22, "name": "协防干员", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "协防"},
    "soloShip": {"ident": 23, "name": "独行", "kind": "sub", "threshold": 1, "bench_activatable": False, "short_name": "独行"},
    "suntShip": {"ident": 24, "name": "绝技", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "绝技"},
    "docShip": {"ident": 25, "name": "聚合", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "聚合"},
    "arcaneShip": {"ident": 26, "name": "奥术", "kind": "sub", "threshold": 2, "bench_activatable": False, "short_name": "奥术"},
}


def _load_json_dict(path: Path) -> dict[str, Any] | None:
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _load_catalog() -> dict[str, Any]:
    return _load_json_dict(_BUNDLED_CATALOG_PATH) or {}


def _load_bundled_enemy_power() -> dict[str, Any]:
    return _load_json_dict(_BUNDLED_ENEMY_POWER_PATH) or {"enemies": {}, "tokens": {}}


_CATALOG = _load_catalog()
CATALOG_VERSION: str = str(_CATALOG.get("version") or "V3_1_1")
_DIY_CHESS_RE = re.compile(r"^chess_char_(\d+)_diy(\d+)(?:_[ab])?$", re.IGNORECASE)

OPERATOR_NAMES_BY_CHAR_ID: dict[str, str] = {}
STRATEGIST_NAMES: dict[str, str] = {}
CHESS_BY_IDENTIFIER: dict[int, dict[str, Any]] = {}
CHESS_BY_CHESS_ID: dict[str, dict[str, Any]] = {}
TRAP_BY_IDENTIFIER: dict[int, dict[str, Any]] = {}
SHOP_EQUIPS: tuple[dict[str, Any], ...] = ()
MODES_BY_ID: dict[str, dict[str, Any]] = {}
POOL_COPIES_BY_TIER: dict[int, int] = {}
_POOL_TIERS: dict[str, dict[int, int]] = {}
_POOL_BY_COUNT: dict[int, dict[int, int]] = {}
_OPERATOR_COPIES: dict[str, dict[str, int]] = {}
BOND_IDENTIFIER_TO_ID: dict[int, str] = {}
BOND_ID_TO_NAME: dict[str, str] = {}
BOND_META_BY_ID: dict[str, dict[str, Any]] = {}
ENEMY_POWER: dict[str, Any] = {}

# Stable aliases pointing to the exact live dictionaries mutated in-place on hot reload
CHESS_BY_ID = CHESS_BY_IDENTIFIER
OPERATORS = OPERATOR_NAMES_BY_CHAR_ID
MODES = MODES_BY_ID

_ORIG_WAVE_POWER_CATALOG: Any = None


def _is_valid_catalog_override(data: Any) -> bool:
    if not isinstance(data, dict) or not data:
        return False
    dict_keys = ("operators", "strategists", "chess_by_id", "trap_by_id", "modes", "pool_copies_by_tier",
                 "pool_copies_by_player_count", "operator_pool_copies", "bonds")
    recognized = False
    for key in dict_keys:
        if key in data:
            if not isinstance(data[key], dict):
                return False
            recognized = True
    if "shop_equips" in data:
        if not isinstance(data["shop_equips"], list) or not all(isinstance(item, dict) for item in data["shop_equips"]):
            return False
        recognized = True
    if "version" in data:
        if not isinstance(data["version"], str) or not data["version"].strip():
            return False
        recognized = True
    return recognized


def _is_valid_enemy_power_override(data: Any) -> bool:
    if not isinstance(data, dict):
        return False
    enemies = data.get("enemies")
    tokens = data.get("tokens")
    if not isinstance(enemies, dict) or not isinstance(tokens, dict):
        return False
    for entry in enemies.values():
        if not isinstance(entry, (list, tuple)) or len(entry) != 7:
            return False
    return True


def _apply_catalog_data(bundled: Mapping[str, Any], override: Mapping[str, Any] | None = None) -> None:
    global _CATALOG, CATALOG_VERSION, SHOP_EQUIPS
    ov = override or {}
    _CATALOG = dict(bundled)
    if ov:
        _CATALOG.update(ov)

    version_val = ov.get("version") if isinstance(ov.get("version"), str) and ov["version"].strip() else bundled.get("version")
    CATALOG_VERSION = str(version_val or "V3_1_1")

    next_operators: dict[str, str] = {}
    for src in (bundled.get("operators"), ov.get("operators")):
        if isinstance(src, Mapping):
            for k, v in src.items():
                if isinstance(k, str) and isinstance(v, str) and v.strip():
                    next_operators[k] = v
    for k, v in _EXPLICIT_OPERATOR_ALIASES.items():
        next_operators.setdefault(k, v)
    if isinstance(ov.get("operators"), Mapping):
        for k, v in ov["operators"].items():
            if isinstance(k, str) and isinstance(v, str) and v.strip():
                next_operators[k] = v
    OPERATOR_NAMES_BY_CHAR_ID.clear()
    OPERATOR_NAMES_BY_CHAR_ID.update(next_operators)

    next_strategists: dict[str, str] = dict(_DEFAULT_STRATEGIST_NAMES)
    for src in (bundled.get("strategists"), ov.get("strategists")):
        if isinstance(src, Mapping):
            for k, v in src.items():
                if isinstance(k, str) and isinstance(v, str) and v.strip():
                    next_strategists[k] = v
    STRATEGIST_NAMES.clear()
    STRATEGIST_NAMES.update(next_strategists)

    next_chess: dict[int, dict[str, Any]] = {}
    for src in (bundled.get("chess_by_id"), ov.get("chess_by_id")):
        if isinstance(src, Mapping):
            for k, v in src.items():
                if str(k).isdigit() and isinstance(v, dict):
                    next_chess[int(k)] = v
    CHESS_BY_IDENTIFIER.clear()
    CHESS_BY_IDENTIFIER.update(next_chess)

    next_chess_by_cid: dict[str, dict[str, Any]] = {
        str(v.get("chess_id")): {"identifier": k, **v}
        for k, v in CHESS_BY_IDENTIFIER.items()
        if v.get("chess_id")
    }
    CHESS_BY_CHESS_ID.clear()
    CHESS_BY_CHESS_ID.update(next_chess_by_cid)

    next_traps: dict[int, dict[str, Any]] = {}
    for src in (bundled.get("trap_by_id"), ov.get("trap_by_id")):
        if isinstance(src, Mapping):
            for k, v in src.items():
                if str(k).isdigit() and isinstance(v, dict):
                    next_traps[int(k)] = v
    TRAP_BY_IDENTIFIER.clear()
    TRAP_BY_IDENTIFIER.update(next_traps)

    ov_equips = ov.get("shop_equips")
    if isinstance(ov_equips, list) and ov_equips:
        SHOP_EQUIPS = tuple(item for item in ov_equips if isinstance(item, dict))
    else:
        SHOP_EQUIPS = tuple(item for item in (bundled.get("shop_equips") or ()) if isinstance(item, dict))

    next_modes: dict[str, dict[str, Any]] = {}
    for src in (bundled.get("modes"), ov.get("modes")):
        if isinstance(src, Mapping):
            for k, v in src.items():
                if isinstance(k, str) and isinstance(v, dict):
                    next_modes.setdefault(k, {}).update(v)
    MODES_BY_ID.clear()
    MODES_BY_ID.update(next_modes)

    def tiers(values):
        if not isinstance(values, Mapping):
            return {}
        return {int(k): int(v) for k, v in values.items() if str(k) in "123456" and len(str(k)) == 1
                and type(v) in (int, float) and 1 <= v <= 10000}

    legacy_default = tiers(_DEFAULT_POOL_COPIES)
    single = legacy_default.copy()
    _POOL_TIERS.update(single=single, multi={t: n*2 for t, n in single.items()},
                       diy_personal={t: single[t] for t in (5, 6)})
    _POOL_BY_COUNT.clear()
    _OPERATOR_COPIES.clear()
    _OPERATOR_COPIES.update({cid: values.copy() for cid, values in _DEFAULT_OPERATOR_POOL_COPIES.items()})
    for source in (bundled, ov):
        pools = source.get("pool_copies_by_tier") or {}
        if isinstance(pools, Mapping):
            if any(kind in pools for kind in _POOL_TIERS):
                for kind, counts in _POOL_TIERS.items():
                    counts.update(tiers(pools.get(kind)))
            else:
                # 旧表存单人基数。旧版全量默认表不能覆盖新版独立配置的多人和个人池。
                flat = tiers(pools)
                single.update(flat)
                if flat != legacy_default:
                    _POOL_TIERS["multi"].update({t: n * 2 for t, n in flat.items()})
                    _POOL_TIERS["diy_personal"].update({t: n for t, n in flat.items() if t in (5, 6)})
        for count, values in (source.get("pool_copies_by_player_count") or {}).items():
            if str(count) in ("1", "2", "3", "4"):
                _POOL_BY_COUNT.setdefault(int(count), {}).update(tiers(values))
        for cid, values in (source.get("operator_pool_copies") or {}).items():
            if isinstance(values, Mapping):
                _OPERATOR_COPIES.setdefault(cid, {}).update({
                    key: n for key, n in values.items() if key in ("single", "multi") and type(n) is int and n > 0
                })
    POOL_COPIES_BY_TIER.clear()
    POOL_COPIES_BY_TIER.update(single)

    merged_bonds: dict[str, dict[str, Any]] = {k: dict(v) for k, v in _DEFAULT_BONDS.items()}
    for src in (bundled.get("bonds"), ov.get("bonds")):
        if isinstance(src, Mapping):
            for bond_id, raw_meta in src.items():
                if not isinstance(bond_id, str) or not bond_id.strip() or not isinstance(raw_meta, Mapping):
                    continue
                key = bond_id.strip()
                prev_meta = dict(merged_bonds.get(key) or {})
                for field_key, field_val in raw_meta.items():
                    if field_key == "ident" and isinstance(field_val, int) and not isinstance(field_val, bool) and field_val > 0:
                        prev_meta["ident"] = field_val
                    elif field_key in ("name", "kind", "short_name") and isinstance(field_val, str) and field_val.strip():
                        prev_meta[field_key] = field_val.strip()
                    elif field_key == "threshold" and isinstance(field_val, int) and not isinstance(field_val, bool) and field_val > 0:
                        prev_meta["threshold"] = field_val
                    elif field_key == "bench_activatable" and isinstance(field_val, bool):
                        prev_meta["bench_activatable"] = field_val
                    elif field_key == "aliases" and isinstance(field_val, (list, tuple)):
                        aliases = [str(a).strip() for a in field_val if isinstance(a, str) and a.strip()]
                        if aliases:
                            prev_meta["aliases"] = aliases
                merged_bonds[key] = prev_meta

    next_bond_ident: dict[int, str] = {}
    next_bond_name: dict[str, str] = {}
    for bond_id, meta in merged_bonds.items():
        ident = meta.get("ident")
        if isinstance(ident, int) and not isinstance(ident, bool) and ident > 0:
            next_bond_ident[ident] = bond_id
        name = meta.get("name")
        if isinstance(name, str) and name.strip():
            clean_name = name.strip()
            next_bond_name[bond_id] = clean_name
            for alias in meta.get("aliases") or ():
                if isinstance(alias, str) and alias.strip():
                    next_bond_name[alias.strip()] = clean_name
    BOND_IDENTIFIER_TO_ID.clear()
    BOND_IDENTIFIER_TO_ID.update(next_bond_ident)
    BOND_ID_TO_NAME.clear()
    BOND_ID_TO_NAME.update(next_bond_name)
    BOND_META_BY_ID.clear()
    BOND_META_BY_ID.update(merged_bonds)


def _apply_enemy_power_data(bundled: Mapping[str, Any], override: Mapping[str, Any] | None = None, *, sync_wave_power: bool = False) -> None:
    global _ORIG_WAVE_POWER_CATALOG
    merged_enemies = dict(bundled.get("enemies") or {})
    merged_tokens = dict(bundled.get("tokens") or {})
    merged: dict[str, Any] = dict(bundled)
    if override:
        merged.update(override)
        merged_enemies.update(override.get("enemies") or {})
        merged_tokens.update(override.get("tokens") or {})
    merged["enemies"] = merged_enemies
    merged["tokens"] = merged_tokens
    ENEMY_POWER.clear()
    ENEMY_POWER.update(merged)

    if sync_wave_power:
        try:
            from . import wave_power as _wave_power

            if _ORIG_WAVE_POWER_CATALOG is None:
                _ORIG_WAVE_POWER_CATALOG = _wave_power._catalog
            if override:
                _wave_power._catalog = lambda data=ENEMY_POWER: data
            elif _ORIG_WAVE_POWER_CATALOG is not None:
                _wave_power._catalog = _ORIG_WAVE_POWER_CATALOG
                cache_clear = getattr(_wave_power._catalog, "cache_clear", None)
                if callable(cache_clear):
                    cache_clear()
        except Exception:
            pass


def reload_catalog_from_dir(catalog_dir: str | Path | None) -> dict[str, bool]:
    """Reload stronghold_catalog.json and/or enemy_power.json from a hot-update directory with bundled fallback."""
    bundled_catalog = _load_catalog()
    bundled_enemy_power = _load_bundled_enemy_power()

    catalog_override: dict[str, Any] | None = None
    enemy_override: dict[str, Any] | None = None

    if catalog_dir is not None:
        raw_dir = str(catalog_dir).strip()
        if raw_dir:
            base = Path(raw_dir)
            if base.is_dir():
                cand_catalog = _load_json_dict(base / "stronghold_catalog.json")
                if cand_catalog is not None and _is_valid_catalog_override(cand_catalog):
                    catalog_override = cand_catalog
                cand_enemy = _load_json_dict(base / "enemy_power.json")
                if cand_enemy is not None and _is_valid_enemy_power_override(cand_enemy):
                    enemy_override = cand_enemy

    _apply_catalog_data(bundled_catalog, catalog_override)
    _apply_enemy_power_data(bundled_enemy_power, enemy_override, sync_wave_power=True)
    return {
        "catalog_loaded": catalog_override is not None,
        "enemy_power_loaded": enemy_override is not None,
    }


_apply_catalog_data(_CATALOG, None)
_apply_enemy_power_data(_load_bundled_enemy_power(), None, sync_wave_power=False)

DEFAULT_SHOP_SLOTS: dict[int, dict[str, int]] = {
    1: {"char": 3, "item": 1, "upgrade_price": 5},
    2: {"char": 4, "item": 1, "upgrade_price": 8},
    3: {"char": 4, "item": 1, "upgrade_price": 11},
    4: {"char": 5, "item": 1, "upgrade_price": 12},
    5: {"char": 5, "item": 1, "upgrade_price": 13},
    6: {"char": 5, "item": 1, "upgrade_price": 99},
}

SUMMON_PREFIX_TO_HOST: tuple[tuple[str, str], ...] = (
    ("token_10025_kalts_", "char_003_kalts"),
    ("token_10002_kalts_", "char_003_kalts"),
    ("token_10042_wisdel_", "char_1035_wisdel"),
    ("token_10035_ling_", "char_2023_ling"),
    ("token_10038_mlyss_", "char_249_mlyss"),
    ("token_10029_ironmn_", "char_4072_ironmn"),
    ("token_10000_silent_", "char_108_silent"),
    ("token_10020_rosmon_", "char_391_rosmon"),
    ("token_10012_skadi2_", "char_1012_skadi2"),
    ("token_10005_weedy_", "char_400_weedy"),
    ("token_10018_robrta_", "char_484_robrta"),
    ("token_10034_jesca2_", "char_1034_jesca2"),
    ("token_10041_nymph_", "char_4146_nymph"),
)


def is_stage_device(unit_id: str) -> bool:
    """Stage traps / environmental devices are tracked separately from squad operators."""
    clean = (unit_id or "").strip().lower()
    return clean.startswith("trap_") or clean.startswith("device_")


def is_summon_token(unit_id: str) -> bool:
    clean = (unit_id or "").strip().lower()
    return clean.startswith("token_")


def resolve_summon_host(unit_id: str) -> str:
    clean = (unit_id or "").strip()
    for prefix, host_id in SUMMON_PREFIX_TO_HOST:
        if clean.startswith(prefix):
            return host_id
    return ""


def resolve_operator_name(char_id: str, fallback: str = "") -> str:
    """Resolve Chinese display name for a character/token/trap ID without inventing names."""
    if fallback and fallback.strip():
        return fallback.strip()
    clean = (char_id or "").strip()
    if not clean:
        return ""
    direct = OPERATOR_NAMES_BY_CHAR_ID.get(clean)
    if direct:
        return direct
    base = clean.split("#", 1)[0]
    if base in OPERATOR_NAMES_BY_CHAR_ID:
        return OPERATOR_NAMES_BY_CHAR_ID[base]
    host = resolve_summon_host(base)
    if host and host in OPERATOR_NAMES_BY_CHAR_ID:
        return f"{OPERATOR_NAMES_BY_CHAR_ID[host]}·召唤物"
    return clean


def resolve_strategist_name(skill_id: str) -> str:
    clean = (skill_id or "").strip()
    if not clean:
        return ""
    if clean in STRATEGIST_NAMES:
        return STRATEGIST_NAMES[clean]
    lower = clean.lower()
    m = re.match(r"^aceffect_band_(\d+)$", lower)
    if m:
        return f"策略家 #{m.group(1)}"
    for key, label in STRATEGIST_NAMES.items():
        if key.startswith("band_"):
            token = key.split("_", 1)[-1]
            if token and token in lower:
                return label
    return clean


def resolve_chess_tier(chess_id: str, identifier: int | None = None) -> int:
    if identifier is not None and identifier in CHESS_BY_IDENTIFIER:
        tier = int(CHESS_BY_IDENTIFIER[identifier].get("tier") or 0)
        if 1 <= tier <= 6:
            return tier
    if chess_id in CHESS_BY_CHESS_ID:
        tier = int(CHESS_BY_CHESS_ID[chess_id].get("tier") or 0)
        if 1 <= tier <= 6:
            return tier
    m = re.match(r"^chess_(?:char|item)_(\d+)_", chess_id or "")
    if m:
        tier = int(m.group(1))
        if 1 <= tier <= 6:
            return tier
    return 0


def _strip_chess_grade(chess_id: str) -> str:
    clean = (chess_id or "").strip()
    if clean.endswith("_a") or clean.endswith("_b"):
        return clean[:-2]
    return clean


def _lookup_diy_char_in_slots(
    chess_id: str,
    squad_slots: tuple[Mapping[str, Any], ...] | list[Mapping[str, Any]],
) -> str:
    if not chess_id or not squad_slots:
        return ""
    target_base = _strip_chess_grade(chess_id)
    matches: list[tuple[bool, str]] = []
    for slot in squad_slots:
        s_cid = str(slot.get("chess_id") or "")
        if not s_cid:
            continue
        if s_cid == chess_id or _strip_chess_grade(s_cid) == target_base:
            char_id = str(slot.get("char_id") or "")
            if char_id:
                matches.append((bool(slot.get("is_banned")), char_id))
    if not matches:
        return ""
    unbanned = [cid for banned, cid in matches if not banned]
    if unbanned:
        return unbanned[0]
    return matches[0][1]


def pool_capacity(char_id: str, tier: int, single: bool, player_count: int, personal: bool) -> int:
    if personal:
        return _POOL_TIERS["diy_personal"].get(tier, 0)
    kind = "single" if single else "multi"
    by_count = _POOL_BY_COUNT.get(player_count, {})
    default = by_count.get(tier, _POOL_TIERS[kind].get(tier, 0))
    return _OPERATOR_COPIES.get(char_id, {}).get(kind, default)


def resolve_chess_identifier(
    identifier: int,
    squad_slots: tuple[Mapping[str, Any], ...] | list[Mapping[str, Any]] = (),
    fallback_squad_slots: tuple[Mapping[str, Any], ...] | list[Mapping[str, Any]] = (),
) -> dict[str, Any] | None:
    """Resolve a numeric chess identifier (0..309) to {chess_id, char_id, name, tier, is_golden, copies}."""
    if not isinstance(identifier, int) or identifier < 0:
        return None
    entry = CHESS_BY_IDENTIFIER.get(identifier)
    if entry is not None:
        chess_id = str(entry.get("chess_id") or "")
        char_id = str(entry.get("char_id") or "")
        tier = int(entry.get("tier") or resolve_chess_tier(chess_id))
        is_golden = bool(entry.get("is_golden"))
        # DIY identifiers are not consecutive. The normal chess row owns the recipe.
        normal = CHESS_BY_CHESS_ID.get(chess_id[:-2] + "_a", {}) if is_golden and chess_id.endswith("_b") else entry
        upgrade_num = int(normal.get("upgrade_num") or entry.get("upgrade_num") or 3)
        # Older reports may only have a partial roster.
        if not char_id and chess_id:
            char_id = _lookup_diy_char_in_slots(chess_id, squad_slots)
            if not char_id and fallback_squad_slots:
                char_id = _lookup_diy_char_in_slots(chess_id, fallback_squad_slots)
        name = (
            resolve_operator_name(char_id)
            if char_id
            else (format_diy_placeholder(chess_id) or str(entry.get("name") or "") or chess_id)
        )
        return {
            "identifier": identifier,
            "chess_id": chess_id,
            "char_id": char_id,
            "name": name,
            "tier": tier,
            "is_golden": is_golden,
            "copies": upgrade_num if is_golden else 1,
        }
    return None


def resolve_trap_identifier(identifier: int) -> dict[str, Any] | None:
    """Resolve a numeric trap/equip chess identifier (310+) to equip info."""
    if not isinstance(identifier, int) or identifier < 0:
        return None
    entry = TRAP_BY_IDENTIFIER.get(identifier)
    if entry is None:
        return None
    return {
        "identifier": identifier,
        "chess_id": str(entry.get("chess_id") or ""),
        "trap_id": str(entry.get("trap_id") or ""),
        "name": str(entry.get("name") or entry.get("trap_id") or entry.get("chess_id") or ""),
        "tier": int(entry.get("tier") or 0),
        "is_golden": bool(entry.get("is_golden")),
        "item_type": str(entry.get("item_type") or "EQUIP"),
        "give_bond_id": str(entry.get("give_bond_id") or ""),
        "copies": 2 if entry.get("is_golden") else 1,
    }


def resolve_mode_info(mode_id: str) -> dict[str, Any]:
    clean = (mode_id or "").strip()
    if clean in MODES_BY_ID:
        return MODES_BY_ID[clean]
    is_single = clean.startswith("mode_single_") or clean.startswith("mode_training_")
    if clean == "mode_single_funny":
        return {"name": "极速模拟", "is_single": True, "max_round": 9, "boss_rounds": [9], "shop_slots": {}}
    return {
        "name": "",
        "is_single": is_single,
        "max_round": 15,
        "boss_rounds": [14, 15],
        "shop_slots": {},
    }


def get_shop_slots(mode_id: str, shop_level: int) -> dict[str, int]:
    level = max(1, min(6, int(shop_level or 1)))
    info = resolve_mode_info(mode_id)
    slots = (info.get("shop_slots") or {}).get(str(level))
    if isinstance(slots, dict):
        return {
            "char": int(slots.get("char") or 4),
            "item": int(slots.get("item") or 1),
            "upgrade_price": int(slots.get("upgrade_price") or 0),
        }
    return dict(DEFAULT_SHOP_SLOTS.get(level, DEFAULT_SHOP_SLOTS[4]))


def format_diy_placeholder(chess_id: str) -> str:
    m = _DIY_CHESS_RE.match((chess_id or "").strip())
    return f"自选外援（{m.group(1)}本#{m.group(2)}）" if m else ""


def _extract_char_number(char_id: str) -> int | None:
    parts = (char_id or "").strip().split("_")
    if len(parts) >= 3 and parts[0] in ("char", "token") and parts[1].isdigit():
        return int(parts[1])
    return None


def resolve_char_by_numeric_id(identifier: int, squad_char_ids: tuple[str, ...] = ()) -> tuple[str, str]:
    """Unambiguously map numeric operator/chess identifier to (char_id, display_name)."""
    if identifier < 0:
        return ("", "")
    # 1. Exact chess identifier lookup (0..311): never fall through to char_NNN regex on DIY slots
    if identifier in CHESS_BY_IDENTIFIER:
        chess_entry = CHESS_BY_IDENTIFIER[identifier]
        cid = str(chess_entry.get("char_id") or "")
        if cid and (not squad_char_ids or cid in squad_char_ids):
            return (cid, resolve_operator_name(cid))
        return ("", "")
    # 2. Trap/equip identifiers (312..427) never fall through to char_NNN operator matching
    if identifier in TRAP_BY_IDENTIFIER or identifier <= 0:
        return ("", "")
    # 3. Match numeric segment inside squad char_ids (e.g., 1035 -> char_1035_wisdel)
    if squad_char_ids:
        matches = [cid for cid in dict.fromkeys(squad_char_ids) if _extract_char_number(cid) == identifier]
        if len(matches) == 1:
            cid = matches[0]
            return (cid, resolve_operator_name(cid))
    # 4. Fallback to global catalog numeric segment if unique
    catalog_matches = [cid for cid in OPERATOR_NAMES_BY_CHAR_ID if _extract_char_number(cid) == identifier]
    if len(catalog_matches) == 1:
        cid = catalog_matches[0]
        return (cid, OPERATOR_NAMES_BY_CHAR_ID[cid])
    return ("", "")


_ENV_CATALOG_DIR = (os.environ.get("PRTS_CATALOG_DIR") or "").strip()
if _ENV_CATALOG_DIR:
    reload_catalog_from_dir(_ENV_CATALOG_DIR)
