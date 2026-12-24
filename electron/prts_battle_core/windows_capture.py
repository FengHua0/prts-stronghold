# 青逝痕 Tenkinoko 制作
"""Windows IPv4 capture restricted to TCP connections owned by Arknights.exe, MuMu, or LDPlayer."""

from collections import deque
import ctypes as ct
from ctypes import wintypes as wt
from dataclasses import dataclass
from pathlib import PureWindowsPath
import re
from select import select
import socket
import struct
import sys
from threading import Event
from time import monotonic
from typing import Callable, Iterator, Literal
from .npcap_input import NpcapReceiver

Endpoint = tuple[str, int]
Direction = Literal["up", "down"]
Connection = tuple[Endpoint, Endpoint]
ProcessMap = dict[int, tuple[str, int]]  # PID -> (image name, parent PID)
WindowCandidate = tuple[str, str, int, int, int, int] | tuple[str, str, int, int, int, int, int, int]
_CONNECTION_INTERVAL = 0.08
_MAX_DEFERRED = 64
_DWMWA_EXTENDED_FRAME_BOUNDS = 9
_MUMU_CONTROL_PORTS = frozenset({5037, 7555})
_WEB_PORTS = frozenset({80, 443})
_STRONGHOLD_DEFER_IDS = frozenset({1, 2, 300, 302, 303, 306, 310, 311, 313, 328, 335, 337, 339, 341, 344, 348, 354, 366, 367, 369, 371, 802})
_MUMU_HUB_TITLE_KEYWORDS = (
    "多开器",
    "游戏中心",
    "应用中心",
    "模拟器中心",
    "multi-instance",
    "multi instance",
    "app center",
    "雷电多开器",
    "雷电游戏中心",
    "雷电圈",
    "ldmultiplayer",
    "ldstore",
)

PC_PROCESS_NAMES = frozenset({"arknights.exe"})
# Emulator player processes that host an actual Android display window.
MUMU_WINDOW_PROCESS_NAMES = frozenset({
    "mumunxdevice.exe",
    "mumuplayer.exe",
    "nemuplayer.exe",
})
# Processes that prove an actual MuMu Android emulator instance is running
# (excludes launcher-only MuMuNxMain.exe and idle background services).
MUMU_INSTANCE_PROCESS_NAMES = MUMU_WINDOW_PROCESS_NAMES | frozenset({
    "mumuvmmheadless.exe",
    "nemuheadless.exe",
})
MUMU_CORE_PROCESS_NAMES = MUMU_INSTANCE_PROCESS_NAMES | frozenset({
    "mumuvmmservice.exe",
    "mumuvmmsvc.exe",
    "mumunxsvc.exe",
    "mumunxservice.exe",
    "nemusvc.exe",
})
MUMU_PROCESS_NAMES = MUMU_CORE_PROCESS_NAMES | {"mumunxmain.exe"}

# LDPlayer 14 can use either the 9 or 14 hypervisor, independently of the player version.
LDPLAYER_WINDOW_PROCESS_NAMES = frozenset({"dnplayer.exe"})
LDPLAYER_INSTANCE_PROCESS_NAMES = LDPLAYER_WINDOW_PROCESS_NAMES | frozenset({
    "ld14boxheadless.exe",
    "ld9boxheadless.exe",
    "ldvboxheadless.exe",
    "ldboxheadless.exe",
})
LDPLAYER_CORE_PROCESS_NAMES = LDPLAYER_INSTANCE_PROCESS_NAMES | frozenset({
    "ld14boxsvc.exe",
    "ld9boxsvc.exe",
    "ldvboxsvc.exe",
    "ldboxsvc.exe",
})
LDPLAYER_PROCESS_NAMES = LDPLAYER_CORE_PROCESS_NAMES | {"ld9boxnetdhcp.exe", "ld14boxnetdhcp.exe"}

# NAT names are candidates only. Neither an instance nor its window can be inferred from them.
_NAT_IMAGE = re.compile(r"(?:(?:vbox|ld(?:9|14|v)?box|(?:mumu|nemu)(?:nx|vmm)?)(?:net)?|net)nat(?:32|64)?\.exe")
_LDPLAYER_DIR = re.compile(r"(?:ldplayer[0-9]*(?:box)?|ld(?:[0-9]+|v)?box)")
_MUMU_DIR = re.compile(r"(?:mumu(?:player(?:global)?|nx|vmm)?|nemu(?:player)?)(?:[- ]?[0-9]+(?:\.[0-9]+)*)?")


@dataclass(frozen=True)
class Segment:
    time: float
    src: Endpoint
    dst: Endpoint
    payload: bytes
    seq: int
    syn: bool
    ack: bool
    fin: bool
    rst: bool
    ack_sequence: int | None = None


@dataclass(frozen=True)
class RetiredConnections:
    keys: frozenset[Connection]


class ProcessEntry(ct.Structure):
    _fields_ = [
        ("size", wt.DWORD), ("usage", wt.DWORD), ("pid", wt.DWORD),
        ("heap", ct.c_size_t), ("module", wt.DWORD), ("threads", wt.DWORD),
        ("parent", wt.DWORD), ("priority", wt.LONG), ("flags", wt.DWORD),
        ("exe", wt.WCHAR * 260),
    ]


def list_process_map() -> ProcessMap:
    if not hasattr(ct, "windll"):
        return {}
    kernel = ct.windll.kernel32
    kernel.CreateToolhelp32Snapshot.argtypes = [wt.DWORD, wt.DWORD]
    kernel.CreateToolhelp32Snapshot.restype = wt.HANDLE
    kernel.Process32FirstW.argtypes = kernel.Process32NextW.argtypes = [wt.HANDLE, ct.POINTER(ProcessEntry)]
    kernel.CloseHandle.argtypes = [wt.HANDLE]
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
    if snapshot == ct.c_void_p(-1).value:
        raise OSError("Process snapshot unavailable")
    try:
        result: ProcessMap = {}
        entry = ProcessEntry(size=ct.sizeof(ProcessEntry))
        found = kernel.Process32FirstW(snapshot, ct.byref(entry))
        while found:
            if entry.exe:
                result[int(entry.pid)] = (entry.exe.casefold(), int(entry.parent))
            found = kernel.Process32NextW(snapshot, ct.byref(entry))
        return result
    finally:
        kernel.CloseHandle(snapshot)


def _process_image_path(pid: int) -> str:
    kernel = ct.windll.kernel32
    kernel.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
    kernel.OpenProcess.restype = wt.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = [wt.HANDLE, wt.DWORD, wt.LPWSTR, ct.POINTER(wt.DWORD)]
    kernel.QueryFullProcessImageNameW.restype = wt.BOOL
    kernel.CloseHandle.argtypes = [wt.HANDLE]
    handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return ""
    try:
        buf = ct.create_unicode_buffer(32768)
        size = wt.DWORD(len(buf))
        return buf.value if kernel.QueryFullProcessImageNameW(handle, 0, buf, ct.byref(size)) else ""
    finally:
        kernel.CloseHandle(handle)


def _nat_owner(pid: int, processes: ProcessMap) -> str | None:
    exe, parent = processes[pid]
    seen = {pid}
    while parent in processes and parent not in seen:
        seen.add(parent)
        name, parent = processes[parent]
        name = name.casefold()
        if name in LDPLAYER_CORE_PROCESS_NAMES:
            return "ldplayer"
        if name in MUMU_CORE_PROCESS_NAMES:
            return "mumu"
        if name == "vboxsvc.exe":
            return None

    # 父进程可能已退出。只认安装目录或其已知子目录，不按路径子串猜测归属。
    path = PureWindowsPath(_process_image_path(pid).casefold())
    if not path.is_absolute() or path.name != exe.casefold():
        return None
    directory = path.parent
    if directory.name in {"bin", "vbox", "vmm", "shell"}:
        directory = directory.parent
    if _LDPLAYER_DIR.fullmatch(directory.name):
        return "ldplayer"
    if _MUMU_DIR.fullmatch(directory.name):
        return "mumu"
    return None


def _nat_pids(processes: ProcessMap, client: str) -> set[int]:
    return {pid for pid, (exe, _) in processes.items()
            if _NAT_IMAGE.fullmatch(exe.casefold()) and _nat_owner(pid, processes) == client}


def _is_arknights_title(title: str) -> bool:
    folded = title.casefold()
    return "明日方舟" in title or "arknights" in folded


def _is_mumu_hub_title(title: str) -> bool:
    folded = title.casefold()
    return any(keyword in title or keyword in folded for keyword in _MUMU_HUB_TITLE_KEYWORDS)


def _select_best_emulator_window(
    candidates: list[WindowCandidate],
    *,
    process_names: frozenset[str],
    window_process_names: frozenset[str],
    previous_hwnd: int = 0,
) -> dict | None:
    """Pick the best emulator window from (exe, title, x, y, width, height) in Z-order.

    Prefer explicit Arknights/明日方舟 titles when present, and otherwise dock to the
    largest visible emulator instance window (excluding launcher/hub windows).
    """
    best_rank: tuple[int, bool, int] | None = None
    best_window: dict | None = None
    for exe, raw_title, x, y, width, height, *owner in candidates:
        exe_key = exe.casefold()
        title = raw_title.strip()
        if not title or width < 300 or height < 200:
            continue
        if _is_arknights_title(title) and exe_key in process_names:
            tier = 2
        elif exe_key in window_process_names and not _is_mumu_hub_title(title):
            tier = 1
        else:
            continue
        # Resizing or focusing a second emulator must not retarget this match.
        rank = (tier, bool(owner and owner[1] == previous_hwnd), int(width) * int(height))
        if best_rank is None or rank > best_rank:
            best_rank = rank
            best_window = {
                "title": title,
                "x": int(x),
                "y": int(y),
                "width": int(width),
                "height": int(height),
            }
            if owner:
                best_window["target"] = {"pid": owner[0], "hwnd": owner[1]}
    return best_window


def _select_best_mumu_window(candidates: list[WindowCandidate], previous_hwnd: int = 0) -> dict | None:
    """Pick the best MuMu emulator window from (exe, title, x, y, width, height) in Z-order."""
    return _select_best_emulator_window(
        candidates,
        process_names=MUMU_PROCESS_NAMES,
        window_process_names=MUMU_WINDOW_PROCESS_NAMES,
        previous_hwnd=previous_hwnd,
    )


def _select_best_ldplayer_window(candidates: list[WindowCandidate], previous_hwnd: int = 0) -> dict | None:
    """Pick the best LDPlayer emulator window from (exe, title, x, y, width, height) in Z-order."""
    return _select_best_emulator_window(
        candidates,
        process_names=LDPLAYER_PROCESS_NAMES,
        window_process_names=LDPLAYER_WINDOW_PROCESS_NAMES,
        previous_hwnd=previous_hwnd,
    )


def _find_emulator_window(
    process_map: ProcessMap,
    process_names: frozenset[str],
    selector: Callable[[list[WindowCandidate], int], dict | None],
    previous_hwnd: int,
) -> dict | None:
    target_pids = {pid: exe.casefold() for pid, (exe, _) in process_map.items() if exe.casefold() in process_names}
    if not target_pids or not hasattr(ct, "windll"):
        return None
    user32 = ct.windll.user32
    dwmapi = getattr(ct.windll, "dwmapi", None)
    enum_proc = ct.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    user32.EnumWindows.argtypes = [enum_proc, wt.LPARAM]
    user32.EnumWindows.restype = wt.BOOL
    user32.IsWindowVisible.argtypes = [wt.HWND]
    user32.IsWindowVisible.restype = wt.BOOL
    user32.IsIconic.argtypes = [wt.HWND]
    user32.IsIconic.restype = wt.BOOL
    user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ct.POINTER(wt.DWORD)]
    user32.GetWindowThreadProcessId.restype = wt.DWORD
    user32.GetWindowTextLengthW.argtypes = [wt.HWND]
    user32.GetWindowTextLengthW.restype = ct.c_int
    user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ct.c_int]
    user32.GetWindowTextW.restype = ct.c_int
    user32.GetWindowRect.argtypes = [wt.HWND, ct.POINTER(wt.RECT)]
    user32.GetWindowRect.restype = wt.BOOL
    if dwmapi is not None and hasattr(dwmapi, "DwmGetWindowAttribute"):
        dwmapi.DwmGetWindowAttribute.argtypes = [wt.HWND, wt.DWORD, ct.c_void_p, wt.DWORD]
        dwmapi.DwmGetWindowAttribute.restype = ct.c_long

    candidates: list[WindowCandidate] = []

    def callback(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd):
            return True
        pid = wt.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ct.byref(pid))
        exe = target_pids.get(pid.value)
        if exe is None:
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ct.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True
        rect = wt.RECT()
        got_rect = False
        if dwmapi is not None and hasattr(dwmapi, "DwmGetWindowAttribute"):
            try:
                got_rect = dwmapi.DwmGetWindowAttribute(
                    hwnd, _DWMWA_EXTENDED_FRAME_BOUNDS, ct.byref(rect), ct.sizeof(rect)
                ) == 0
            except OSError:
                got_rect = False
        if not got_rect and not user32.GetWindowRect(hwnd, ct.byref(rect)):
            return True
        width = int(rect.right - rect.left)
        height = int(rect.bottom - rect.top)
        if width < 300 or height < 200:
            return True
        candidates.append((exe, title, int(rect.left), int(rect.top), width, height, pid.value, int(hwnd)))
        return True

    user32.EnumWindows(enum_proc(callback), 0)
    return selector(candidates, previous_hwnd)


def find_mumu_arknights_window(process_map: ProcessMap, previous_hwnd: int = 0) -> dict | None:
    return _find_emulator_window(process_map, MUMU_PROCESS_NAMES, _select_best_mumu_window, previous_hwnd)


find_mumu_window = find_mumu_arknights_window


def find_ldplayer_arknights_window(process_map: ProcessMap, previous_hwnd: int = 0) -> dict | None:
    return _find_emulator_window(process_map, LDPLAYER_PROCESS_NAMES, _select_best_ldplayer_window, previous_hwnd)


def resolve_capture_target(
    process_map: ProcessMap,
    mumu_window: dict | None,
    *,
    ldplayer_window: dict | None = None,
    has_mumu_traffic: bool = False,
    has_ldplayer_traffic: bool = False,
) -> tuple[str, set[int], dict | None]:
    pc_pids = {pid for pid, (exe, _) in process_map.items() if exe.casefold() in PC_PROCESS_NAMES}
    if pc_pids:
        return ("pc", pc_pids, None)
    for client, names, instances, window, traffic in (
        ("mumu", MUMU_PROCESS_NAMES, MUMU_INSTANCE_PROCESS_NAMES, mumu_window, has_mumu_traffic),
        ("ldplayer", LDPLAYER_PROCESS_NAMES, LDPLAYER_INSTANCE_PROCESS_NAMES, ldplayer_window, has_ldplayer_traffic),
    ):
        pids = {pid for pid, (exe, _) in process_map.items() if exe.casefold() in names}
        if pids and (window is not None or traffic or any(process_map[pid][0].casefold() in instances for pid in pids)):
            return (client, pids | _nat_pids(process_map, client), window)
    return ("none", set(), None)


def _is_mumu_control_port(port: int) -> bool:
    return port in _MUMU_CONTROL_PORTS or 5554 <= port <= 5585 or 16384 <= port <= 16500


def _is_likely_stronghold_port(port: int) -> bool:
    return port == 8443 or 6000 <= port <= 6999


def _looks_like_stronghold_segment(segment: Segment) -> bool:
    if _is_likely_stronghold_port(segment.src[1]) or _is_likely_stronghold_port(segment.dst[1]):
        return True
    payload = segment.payload
    if len(payload) >= 8:
        length, message_id = struct.unpack_from("!II", payload, 0)
        if message_id in _STRONGHOLD_DEFER_IDS and 2 <= length <= 131072:
            return True
    if segment.syn and not segment.ack:
        dst_port = segment.dst[1]
        if (
            dst_port not in _WEB_PORTS
            and not _is_mumu_control_port(dst_port)
            and not segment.dst[0].startswith("127.")
        ):
            return True
    return False


def _parse_tcp_table(buffer: bytes, pids: set[int], *, exclude_mumu_control: bool = False) -> set[Connection]:
    count = struct.unpack_from("<I", buffer)[0]
    result: set[Connection] = set()
    for index in range(min(count, (len(buffer) - 4) // 24)):
        offset = 4 + index * 24
        state, local, remote, pid = struct.unpack_from("<I4s4x4s4xI", buffer, offset)
        # CLOSED, TIME_WAIT and DELETE_TCB can outlive the usable game stream in the table.
        if state in (1, 11, 12) or pid not in pids or local == b"\0" * 4 or remote == b"\0" * 4:
            continue
        local_port = struct.unpack_from("!H", buffer, offset + 8)[0]
        remote_port = struct.unpack_from("!H", buffer, offset + 16)[0]
        if not remote_port:
            continue
        local_ip = socket.inet_ntoa(local)
        remote_ip = socket.inet_ntoa(remote)
        if exclude_mumu_control and (
            local_ip.startswith("127.")
            or remote_ip.startswith("127.")
            or _is_mumu_control_port(local_port)
            or _is_mumu_control_port(remote_port)
        ):
            continue
        result.add(((local_ip, local_port), (remote_ip, remote_port)))
    return result


def game_connections(pids: set[int], *, exclude_mumu_control: bool = False) -> set[Connection]:
    if not pids:
        return set()
    table = ct.windll.iphlpapi.GetExtendedTcpTable
    table.argtypes = [ct.c_void_p, ct.POINTER(wt.DWORD), wt.BOOL, wt.DWORD, ct.c_int, wt.DWORD]
    size = wt.DWORD()
    # The table may grow between the size query and the read.
    buffer = None
    for _ in range(6):
        code = table(buffer, ct.byref(size), False, socket.AF_INET, 4, 0)  # TCP_TABLE_OWNER_PID_CONNECTIONS
        if code == 0 and buffer is not None:
            break
        if code != 122 or not 4 <= size.value <= 4 * 1024 * 1024:
            raise OSError("TCP table unavailable")
        alloc_size = min(4 * 1024 * 1024, size.value + 4096)
        size.value = alloc_size
        buffer = ct.create_string_buffer(alloc_size)
    else:
        raise OSError("TCP table changed during read")
    return _parse_tcp_table(buffer, pids, exclude_mumu_control=exclude_mumu_control)


def read_segment(
    data: bytes, connections: set[Connection], defer: Callable[[Segment], None] | None = None,
) -> tuple[Segment, Direction] | None:
    if len(data) < 40 or data[0] >> 4 != 4 or data[9] != socket.IPPROTO_TCP:
        return None
    offset = (data[0] & 15) * 4
    size, fragment = struct.unpack_from("!H2xH", data, 2)
    if offset < 20 or fragment & 0x3FFF or not offset + 20 <= size <= len(data):
        return None
    tcp_header = (data[offset + 12] >> 4) * 4
    if tcp_header < 20 or offset + tcp_header > size:
        return None
    sport, dport, seq, ack_sequence = struct.unpack_from("!HHII", data, offset)
    src, dst = (socket.inet_ntoa(data[12:16]), sport), (socket.inet_ntoa(data[16:20]), dport)
    flags = data[offset + 13]
    ack = bool(flags & 16)
    segment = Segment(monotonic(), src, dst, data[offset + tcp_header:size], seq,
                      bool(flags & 2), ack, bool(flags & 1), bool(flags & 4),
                      ack_sequence if ack else None)
    owned = _match_connection(segment, connections)
    if owned is None and defer is not None and (segment.payload or segment.syn or segment.ack):
        defer(segment)
    return owned


def _match_connection(segment: Segment, connections: set[Connection]) -> tuple[Segment, Direction] | None:
    if (segment.src, segment.dst) in connections:
        return segment, "up"
    if (segment.dst, segment.src) in connections:
        return segment, "down"
    return None


def local_ipv4() -> set[str]:
    """进程刚启动、连接表还为空时，先准备本机已分配的 IPv4 接口。"""
    table = ct.windll.iphlpapi.GetIpAddrTable
    size = wt.DWORD()
    if table(None, ct.byref(size), False) != 122 or not 4 <= size.value <= 1024 * 1024:
        return set()
    buffer = ct.create_string_buffer(size.value)
    if table(buffer, ct.byref(size), False):
        return set()
    count, = struct.unpack_from('<I', buffer)
    ips = {socket.inet_ntoa(buffer[4 + i * 24:8 + i * 24])
           for i in range(min(count, (len(buffer) - 4) // 24))}
    return {ip for ip in ips if ip != '0.0.0.0' and not ip.startswith('127.')}


def open_raw_receiver(address: str) -> socket.socket:
    receiver = socket.socket(socket.AF_INET, socket.SOCK_RAW, socket.IPPROTO_IP)
    try:
        try:
            receiver.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * 1024 * 1024)
        except OSError:
            pass  # 系统限制缓冲大小时仍可使用默认值。
        receiver.bind((address, 0))
        receiver.ioctl(socket.SIO_RCVALL, 3)  # RCVALL_IPLEVEL：不启用网卡混杂模式
        receiver.setblocking(False)
        return receiver
    except OSError:
        receiver.close()
        raise


def open_receiver(address: str):
    try:
        driver = NpcapReceiver.open(address)
    except OSError:
        driver = None
    return driver if driver is not None else open_raw_receiver(address)


def _window_shifted(a: dict | None, b: dict | None) -> bool:
    if (a is None) != (b is None):
        return True
    if a is None or b is None:
        return False
    if a.get("title") != b.get("title"):
        return True
    return any(abs(int(a[k]) - int(b[k])) > 4 for k in ("x", "y", "width", "height"))


def segments(
    stopped: Event,
    on_status: Callable[[str], None],
    on_source: Callable[[dict], None] | None = None,
) -> Iterator[tuple[Segment, Direction] | RetiredConnections | None]:
    receivers: dict[str, socket.socket | NpcapReceiver] = {}
    connections: set[Connection] = set()
    pids: set[int] = set()
    deferred: deque[Segment] = deque(maxlen=_MAX_DEFERRED)
    next_refresh = 0.0
    next_connection_check = 0.0
    last_backend = ''
    last_connection_sample = None
    last_client: str | None = None
    last_window: dict | None = None
    last_target: dict | None = None
    client = 'none'
    mumu_window: dict | None = None
    game_servers = set()
    unavailable_streak = 0
    table_error_streak = 0
    missing_since = {}
    loopback_retry_at: dict[str, float] = {}

    def try_open(address: str, now: float) -> bool:
        # UU 的对局流量可能只走回环。仅在普通网卡可用时退避，避免 TUN 切换后错过唯一通道。
        optional_loopback = address.startswith("127.") and any(not ip.startswith("127.") for ip in receivers)
        if optional_loopback and now < loopback_retry_at.get(address, 0):
            return False
        try:
            receivers[address] = open_receiver(address)
        except OSError:
            if optional_loopback:
                loopback_retry_at[address] = now + 15.0
            return False
        loopback_retry_at.pop(address, None)
        return True

    def defer_game(segment: Segment) -> None:
        if (segment.src in game_servers or segment.dst in game_servers
                or _looks_like_stronghold_segment(segment)):
            deferred.append(segment)

    try:
        while not stopped.is_set():
            now = monotonic()
            refresh_receivers = now >= next_refresh
            if refresh_receivers:
                process_map = list_process_map()
                has_pc_pid = any(exe in PC_PROCESS_NAMES for exe, _ in process_map.values())
                previous_hwnd = (last_target or {}).get("hwnd", 0)
                detected_mumu_window = None if has_pc_pid else find_mumu_arknights_window(process_map, previous_hwnd)
                detected_ldplayer_window = None if has_pc_pid else find_ldplayer_arknights_window(process_map, previous_hwnd)
                has_mumu_traffic = client == "mumu" and any(
                    _is_likely_stronghold_port(server[1]) for _, server in connections
                )
                has_ldplayer_traffic = client == "ldplayer" and any(
                    _is_likely_stronghold_port(server[1]) for _, server in connections
                )
                client, pids, mumu_window = resolve_capture_target(
                    process_map,
                    detected_mumu_window,
                    ldplayer_window=detected_ldplayer_window,
                    has_mumu_traffic=has_mumu_traffic,
                    has_ldplayer_traffic=has_ldplayer_traffic,
                )
            checked = refresh_receivers or (bool(deferred) and now >= next_connection_check)
            if checked:
                previous = connections
                try:
                    connections = (
                        game_connections(pids, exclude_mumu_control=True)
                        if client in ("mumu", "ldplayer")
                        else game_connections(pids)
                    )
                    table_error_streak = 0
                except OSError:
                    table_error_streak += 1
                    if table_error_streak > 5:
                        raise
                    connections = previous
                # 诊断只传客户端类别和当前过滤后的数量；读表失败不把旧连接算到新客户端。
                sample = ("none", 0) if table_error_streak else (client, len(connections))
                if sample != last_connection_sample:
                    print("PRTS_CAPTURE_CONNECTIONS", *sample, file=sys.stderr, flush=True)
                    last_connection_sample = sample
                game_servers = {server for _, server in connections}
                next_connection_check = now + _CONNECTION_INTERVAL
                # An empty table while switching windows is not a confirmed disconnect.
                # Keep only retirement metadata; never accept traffic for a missing owner.
                for key in previous - connections:
                    missing_since.setdefault(key, now)
                for key in connections:
                    missing_since.pop(key, None)
                retired = {key for key, since in missing_since.items()
                           if now - since >= 8.0 or (key in previous and connections - previous)}
                if retired:
                    for key in retired:
                        del missing_since[key]
                    yield RetiredConnections(frozenset(retired))
            if refresh_receivers:
                # Only the local overlay may use this hint. The emulator's
                # networking process is often different from its window owner.
                target = (mumu_window or {}).get("target")
                if client == "pc" and len(pids) == 1:
                    target = {"pid": next(iter(pids))}
                if on_source is not None and (client != last_client or target != last_target or _window_shifted(mumu_window, last_window)):
                    event = {"client": client, "mumuWindow": dict(mumu_window) if mumu_window else None}
                    if event["mumuWindow"]:
                        event["mumuWindow"].pop("target", None)
                    if target:
                        event["windowTarget"] = target
                    on_source(event)
                    last_client = client
                    last_target = target
                    last_window = dict(mumu_window) if mumu_window is not None else None
                connected = {client_ep[0] for client_ep, _ in connections}
                effective_connected = connected
                addresses = effective_connected or ((set(receivers) or local_ipv4()) if pids else set())
                for address in loopback_retry_at.keys() - connected:
                    del loopback_retry_at[address]
                for address in list(receivers.keys() - addresses):
                    receivers.pop(address).close()
                for address in sorted(addresses - receivers.keys(), key=lambda ip: ip.startswith("127.")):
                    try_open(address, now)
                if not receivers and effective_connected:
                    unavailable_streak += 1
                    # 网卡/Clash TUN 瞬时切换或建连初期回环地址暂不可抓时不自杀，持续重探并在恢复后自愈。
                    on_status("unavailable" if unavailable_streak >= 8 else "connecting")
                else:
                    unavailable_streak = 0
                    on_status("listening" if effective_connected and receivers else "connecting" if pids else "waiting")
                next_refresh = now + (1.0 if unavailable_streak >= 8 else (0.25 if pids else 0.75))
            if checked:
                # 首包可能早于连接表缓存刷新。最多留一轮，只处理已确认的游戏连接。
                while deferred:
                    result = _match_connection(deferred.popleft(), connections)
                    if result is not None:
                        yield result
            if not receivers:
                if last_backend:
                    print('PRTS_CAPTURE_SOURCE none', file=sys.stderr, flush=True)
                    last_backend = ''
                yield None
                stopped.wait(1.0 if unavailable_streak >= 8 else 0.25)
                continue
            timeout = max(0, next_connection_check - monotonic()) if deferred else 0.25
            drivers = [(addr, r) for addr, r in receivers.items() if isinstance(r, NpcapReceiver)]
            raw = [r for r in receivers.values() if not isinstance(r, NpcapReceiver)]
            backend = 'mixed' if raw and drivers else 'npcap' if drivers else 'winsock'
            if backend != last_backend:
                print('PRTS_CAPTURE_SOURCE', backend, file=sys.stderr, flush=True)
                last_backend = backend
            received = False
            for address, driver in drivers:
                try:
                    for _ in range(64):
                        packet = driver.recv()
                        if packet is None:
                            break
                        received = True
                        result = read_segment(packet, connections, defer_game)
                        if result is not None:
                            yield result
                except OSError:
                    driver.close()
                    del receivers[address]
                    # 适配器重建时先重试 Npcap / Winsock，失败再交给外层重探。
                    if not try_open(address, now):
                        next_refresh = 0.0
            if drivers:
                timeout = 0 if received else min(timeout, 0.02)
            ready = select(raw, [], [], timeout)[0] if raw else []
            if not raw and timeout:
                stopped.wait(timeout)
            for receiver in ready:
                # 和驱动通道一样成批取走已排队的数据，再给其他接口和连接表让出时间。
                for _ in range(64):
                    try:
                        packet = receiver.recv(65535)
                    except BlockingIOError:
                        break
                    deferred_before = len(deferred)
                    result = read_segment(packet, connections, defer_game)
                    if result is None:
                        if len(deferred) > deferred_before:
                            break  # 命中疑似新游戏连接的首包时交回外层刷表；无关系统包继续排空。
                        if stopped.is_set() or not select([receiver], [], [], 0)[0]:
                            break
                        continue
                    yield result
                    if stopped.is_set() or not select([receiver], [], [], 0)[0]:
                        break
            yield None
    finally:
        for receiver in receivers.values():
            receiver.close()
