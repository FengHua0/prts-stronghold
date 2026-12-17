import {
  RADIO_MAX_UPLOAD_BYTES, RADIO_SLOTS, defaultOptionalSlotConfig, removeCustomTrackFromConfig,
  restoreRadioConfig, type RadioOptionalSlotConfig, type RadioSlotConfig, type TacticalRadioConfig,
} from './tacticalRadio';
import { EVENT_SFX_RULES, restoreEventSfxConfig, type EventSfxConfig } from './tacticalEventSfx';

const MAX_FILES = 512;
const MAX_MISSING_NAME = 160;
const MAX_TOTAL = 512 * 1024 * 1024;
const MAX_MANIFEST = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let n = 0; n < 8; n++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});

export interface RadioBundle {
  radio: TacticalRadioConfig;
  eventSfx?: EventSfxConfig;
  audio: Map<string, Blob>;
  missing: string[];
  bytes: number;
}

function check(ok: unknown, message = 'ZIP 文件截断或目录无效'): asserts ok {
  if (!ok) throw new Error(message);
}

export async function radioCrc32(blob: Blob): Promise<number> {
  let crc = 0xffffffff;
  const reader = blob.stream().getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return (crc ^ 0xffffffff) >>> 0;
    for (const b of value) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  }
}

type ZipEntry = { name: string; blob: Blob; crc: number };

// 文件体保持原始 Blob，仅为本地头、中央目录和 EOCD 分配小缓冲。
function storeZip(files: ZipEntry[]) {
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0, directorySize = 0;
  for (const { name, blob, crc } of files) {
    const path = encoder.encode(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true);
    local.setUint16(12, 33, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, path.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    central.setUint32(42, offset, true);
    parts.push(local, path, blob);
    directory.push(central, path);
    offset += 30 + path.length + blob.size;
    directorySize += 46 + path.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}

function validateExtra(view: DataView, start: number, end: number) {
  while (start < end) {
    check(start + 4 <= end);
    check(view.getUint16(start, true) !== 1, '不支持 ZIP64');
    start += 4 + view.getUint16(start + 2, true);
  }
  check(start === end);
}

async function inflate(blob: Blob, expected: number) {
  const reader = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts: BlobPart[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return new Blob(parts);
    size += value.byteLength;
    if (size > expected) {
      await reader.cancel();
      throw new Error('解压大小超限');
    }
    parts.push(value);
  }
}

async function readZip(zip: Blob) {
  check(zip.size >= 22 && zip.size <= MAX_TOTAL + 4 * MAX_MANIFEST, 'ZIP 大小无效或超限');
  const tail = new DataView(await zip.slice(-65557).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
    end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
  check(end >= 0 && tail.getUint32(end + 4, true) === 0);
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const offset = tail.getUint32(end + 16, true);
  check(count !== 0xffff && offset !== 0xffffffff && size !== 0xffffffff, '不支持 ZIP64');
  check(count === tail.getUint16(end + 8, true) && count > 0 && count <= MAX_FILES + 2 &&
    size <= MAX_MANIFEST && offset + size === zip.size - tail.byteLength + end);
  const dir = new DataView(await zip.slice(offset, offset + size).arrayBuffer());
  const entries = new Map<string, Blob>();
  const ranges: [number, number][] = [];
  let p = 0, total = 0;
  for (let n = 0; n < count; n++) {
    check(p + 46 <= size && dir.getUint32(p, true) === 0x02014b50);
    const u16 = (i: number) => dir.getUint16(p + i, true);
    const u32 = (i: number) => dir.getUint32(p + i, true);
    const flags = u16(8), method = u16(10), crc = u32(16), packed = u32(20), length = u32(24);
    const start = u32(42), nameEnd = p + 46 + u16(28), extraEnd = nameEnd + u16(30);
    check(!(flags & 1), '不支持加密 ZIP');
    check(![packed, length, start].includes(0xffffffff) && !u16(34), '不支持 ZIP64 或分卷');
    check((method === 0 || method === 8) && !(flags & ~0x80e), '不支持的 ZIP 压缩方式');
    check(extraEnd + u16(32) <= size && nameEnd > p + 46);
    const name = decoder.decode(new Uint8Array(dir.buffer, p + 46, u16(28)));
    check(/^(?:manifest\.json|audio\/(?:[0-9]+\.bin)?)$/.test(name), 'ZIP 文件路径不合法');
    check(!entries.has(name), 'ZIP 文件重名');
    validateExtra(dir, nameEnd, extraEnd);
    total += length;
    check(total <= MAX_TOTAL + MAX_MANIFEST && length <= (name === 'manifest.json' ? MAX_MANIFEST : RADIO_MAX_UPLOAD_BYTES),
      '音频或清单大小超限');
    check(start + 30 <= offset);
    const local = new DataView(await zip.slice(start, start + 30).arrayBuffer());
    check(local.getUint32(0, true) === 0x04034b50);
    check(!(local.getUint16(6, true) & 1), '不支持加密 ZIP');
    check(local.getUint16(6, true) === flags && local.getUint16(8, true) === method && local.getUint16(26, true) === u16(28));
    for (const [i, value] of [[14, crc], [18, packed], [22, length]]) {
      const stored = local.getUint32(i, true);
      check(stored === value || ((flags & 8) && stored === 0), 'ZIP 本地头、CRC32 或大小不一致');
    }
    const data = start + 30 + u16(28) + local.getUint16(28, true);
    let limit = data + packed;
    check(limit <= offset);
    const meta = new DataView(await zip.slice(start + 30, data).arrayBuffer());
    check(decoder.decode(new Uint8Array(meta.buffer, 0, u16(28))) === name, 'ZIP 文件路径不一致');
    validateExtra(meta, u16(28), meta.byteLength);
    if (flags & 8) {
      const descriptor = new DataView(await zip.slice(limit, Math.min(offset, limit + 16)).arrayBuffer());
      check(descriptor.byteLength >= 12);
      const i = descriptor.getUint32(0, true) === 0x08074b50 ? 4 : 0;
      check(descriptor.byteLength >= i + 12 && descriptor.getUint32(i, true) === crc &&
        descriptor.getUint32(i + 4, true) === packed && descriptor.getUint32(i + 8, true) === length);
      limit += i + 12;
    }
    check(!ranges.some(([a, b]) => start < b && limit > a));
    ranges.push([start, limit]);
    const body = zip.slice(data, data + packed);
    const blob = method === 8 ? await inflate(body, length) : body;
    check(blob.size === length && await radioCrc32(blob) === crc, 'ZIP 文件大小或 CRC32 校验失败');
    entries.set(name, blob);
    p = extraEnd + u16(32);
  }
  check(p === size);
  if (entries.has('audio/')) {
    check(!entries.get('audio/')!.size);
    entries.delete('audio/');
  }
  return entries;
}

function validKey(key: string) {
  return /^track:[^\x00-\x1f]{1,64}$/.test(key) || /^opt:[^\x00-\x1f]{1,120}$/.test(key)
    || RADIO_SLOTS.some(s => s.id === key) || EVENT_SFX_RULES.some(s => `sfx:${s.id}` === key);
}

function normalizeMissing(names: Set<string>) {
  return [...new Set(Array.from(names, name => name.slice(0, MAX_MISSING_NAME)))].slice(0, MAX_FILES);
}

async function audioMime(blob: Blob) {
  if (!(blob instanceof Blob) || blob.size < 12 || blob.size > RADIO_MAX_UPLOAD_BYTES) return '';
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const tag = String.fromCharCode(...bytes);
  if (tag.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2 && (bytes[1] & 0x18) !== 8)) return 'audio/mpeg';
  if (tag.startsWith('OggS')) return 'audio/ogg';
  if (tag.startsWith('fLaC')) return 'audio/flac';
  if (/^RIFF....WAVE/s.test(tag)) return 'audio/wav';
  if (tag.slice(4, 8) === 'ftyp') return 'audio/mp4';
  if (tag.startsWith('\x1a\x45\xdf\xa3')) return 'audio/webm';
  if (/^FORM....AIF[FC]/s.test(tag)) return 'audio/aiff';
  return '';
}

async function validAudio(blob: Blob) {
  // 在客户端只加载媒体元数据，避免将整首曲目解码为 PCM。
  if (typeof Audio !== 'undefined') {
    const player = new Audio();
    const url = URL.createObjectURL(blob);
    try {
      return await new Promise<boolean>(resolve => {
        const timeout = setTimeout(() => resolve(false), 10000);
        const finish = (ok: boolean) => { clearTimeout(timeout); resolve(ok); };
        player.preload = 'metadata';
        player.onloadedmetadata = () => finish(player.duration > 0);
        player.onerror = () => finish(false);
        player.src = url;
      });
    } finally {
      player.onloadedmetadata = player.onerror = null;
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(url);
    }
  }
  return true;
}

function reconcile(config: TacticalRadioConfig, sfx: EventSfxConfig | undefined, blobs: Map<string, Blob>, missing: Set<string>): RadioBundle {
  let radio = restoreRadioConfig(JSON.stringify(config));
  const eventSfx = sfx && restoreEventSfxConfig(JSON.stringify(sfx));
  const audio = new Map<string, Blob>();
  const migrated = new Map<string, string>();
  for (const [key, blob] of blobs) {
    if (key.startsWith('sfx:') && !eventSfx) continue;
    if (key.startsWith('track:') || key.startsWith('sfx:')) {
      audio.set(key, blob);
      continue;
    }
    const name = key.startsWith('opt:') ? key.slice(4) : radio.slots[key as keyof typeof radio.slots].customName || key;
    let n = migrated.size + 1;
    while (blobs.has(`track:legacy-${n}`) || audio.has(`track:legacy-${n}`) || radio.customTracks.some(t => t.id === `legacy-${n}`)) n++;
    const id = `legacy-${n}`;
    migrated.set(key, id);
    radio.customTracks.push({ id, name, size: blob.size, addedAt: 0 });
    audio.set(`track:${id}`, blob);
  }
  for (const [key, blob] of audio) {
    if (!key.startsWith('track:')) continue;
    const id = key.slice(6);
    const track = radio.customTracks.find(t => t.id === id);
    if (track) track.size = blob.size;
    else radio.customTracks.push({ id, name: id, size: blob.size, addedAt: 0 });
  }
  for (const track of radio.customTracks) {
    if (!audio.has(`track:${track.id}`)) {
      missing.add(track.name);
      radio = removeCustomTrackFromConfig(radio, track.id);
    }
  }
  function link(slot: RadioSlotConfig | RadioOptionalSlotConfig, key: string) {
    if (slot.source !== 'custom' || slot.customTrackId) return;
    const id = migrated.get(key);
    if (id) {
      slot.customTrackId = id;
      slot.customSize = audio.get(`track:${id}`)!.size;
    } else {
      missing.add(slot.customName || key);
      delete slot.customName;
      delete slot.customSize;
      if (key.startsWith('opt:')) Object.assign(slot, defaultOptionalSlotConfig());
      else slot.source = 'preset';
    }
  }
  for (const { id } of RADIO_SLOTS) link(radio.slots[id], id);
  for (const slots of [radio.eventSlots, ...radio.operatorEntries.map(op => op.slots)]) {
    for (const slot of Object.values(slots)) link(slot, `opt:${slot.customName}`);
  }
  if (eventSfx) for (const { id } of EVENT_SFX_RULES) {
    const rule = eventSfx.rules[id];
    if (rule.customTrackName && !audio.has(`sfx:${id}`)) {
      missing.add(rule.customTrackName);
      eventSfx.rules[id] = { enabled: rule.enabled };
    }
  }
  const bytes = [...audio.values()].reduce((sum, blob) => sum + blob.size, 0);
  check(bytes <= MAX_TOTAL && audio.size <= MAX_FILES, '音频总大小或数量超限');
  return { radio: restoreRadioConfig(JSON.stringify(radio)), eventSfx, audio, bytes, missing: normalizeMissing(missing) };
}

export async function exportRadioBundle(config: TacticalRadioConfig, sfx: EventSfxConfig | undefined, blobs: ReadonlyMap<string, Blob>) {
  const verified = new Map<string, Blob>();
  const crcs = new Map<Blob, number>();
  const missing = new Set<string>();
  for (const [key, blob] of blobs) {
    if (!validKey(key)) continue;
    try {
      const type = await audioMime(blob);
      const normalized = type && blob.slice(0, blob.size, type);
      if (normalized && await validAudio(normalized)) {
        crcs.set(normalized, await radioCrc32(normalized));
        verified.set(key, normalized);
        continue;
      }
    } catch { /* 已失效的 IndexedDB 文件按缺失项处理 */ }
    const rule = EVENT_SFX_RULES.find(item => `sfx:${item.id}` === key);
    const name = config.customTracks.find(t => `track:${t.id}` === key)?.name
      ?? config.slots[key as keyof typeof config.slots]?.customName
      ?? (rule && sfx?.rules[rule.id].customTrackName);
    missing.add(name || key.replace(/^opt:/, ''));
  }
  const bundle = reconcile(config, sfx, verified, missing);
  const files: ZipEntry[] = [];
  const audio = [...bundle.audio].map(([id, blob], i) => {
    const name = `audio/${i}.bin`;
    files.push({ name, blob, crc: crcs.get(blob)! });
    return { id, path: name, type: blob.type };
  });
  const manifest = new Blob([JSON.stringify({
    schema: 1, radio: bundle.radio, eventSfx: bundle.eventSfx, audio, missing: bundle.missing,
  })]);
  check(manifest.size <= MAX_MANIFEST, '清单大小超限');
  files.unshift({ name: 'manifest.json', blob: manifest, crc: await radioCrc32(manifest) });
  return { ...bundle, zip: storeZip(files) };
}

// 持久化恢复函数容忍坏字段，导入则要求恢复前后结构和值完全一致，避免静默覆盖成默认值。
function sameSchema(raw: unknown, clean: unknown): boolean {
  if (raw === clean) return true;
  if (!raw || !clean || typeof raw !== 'object' || typeof clean !== 'object' || Array.isArray(raw) !== Array.isArray(clean)) return false;
  const keys = Object.keys(raw);
  return keys.length === Object.keys(clean).length && keys.every(k =>
    Object.hasOwn(clean, k) && sameSchema(Reflect.get(raw, k), Reflect.get(clean, k)));
}

// 只补齐旧版缺少的模式字段，其他字段仍须通过完整结构校验。
function migratePlaybackModes(raw: TacticalRadioConfig & { playbackMode?: unknown }) {
  const legacy = raw.playbackMode;
  check(legacy === undefined || legacy === 'loop' || legacy === 'once', '电台播放模式非法');
  delete raw.playbackMode;
  for (const slot of Object.values(raw.slots ?? {})) {
    if (slot && typeof slot === 'object' && !Object.hasOwn(slot, 'playbackMode')) slot.playbackMode = legacy ?? 'loop';
  }
  if (Array.isArray(raw.operatorEntries)) {
    for (const entry of raw.operatorEntries) {
      for (const slot of Object.values(entry?.slots ?? {})) {
        if (slot && typeof slot === 'object' && !Object.hasOwn(slot, 'playbackMode')) slot.playbackMode = 'loop';
      }
    }
  }
}

export async function importRadioBundle(zip: Blob): Promise<RadioBundle> {
  const files = await readZip(zip);
  const manifest = files.get('manifest.json');
  check(manifest, '缺少电台清单');
  files.delete('manifest.json');
  const data = JSON.parse(decoder.decode(await manifest.arrayBuffer()));
  check(data?.schema === 1 && data.radio && typeof data.radio === 'object' && Array.isArray(data.audio) && data.audio.length <= MAX_FILES, '无效的电台清单');
  migratePlaybackModes(data.radio);
  const radio = restoreRadioConfig(JSON.stringify(data.radio));
  const sfx = data.eventSfx === undefined ? undefined : restoreEventSfxConfig(JSON.stringify(data.eventSfx));
  check(sameSchema(data.radio, radio) && sameSchema(data.eventSfx, sfx), '电台配置非法或存在重复 ID');
  const missing = data.missing ?? [];
  check(Array.isArray(missing) && missing.length <= MAX_FILES &&
    missing.every(n => typeof n === 'string' && n.length <= MAX_MISSING_NAME), '缺失清单无效');
  const blobs = new Map<string, Blob>();
  for (const item of data.audio) {
    check(typeof item?.id === 'string' && validKey(item.id) && !blobs.has(item.id), '音频 ID 非法或重复');
    check(typeof item.path === 'string' && files.has(item.path), '音频路径非法');
    const file = files.get(item.path)!;
    const type = await audioMime(file);
    check(type && type === item.type, '音频类型与文件头不符');
    const blob = file.slice(0, file.size, type);
    check(await validAudio(blob), '音频文件已损坏');
    blobs.set(item.id, blob);
    files.delete(item.path);
  }
  check(files.size === 0, '存在未登记的音频');
  return reconcile(radio, sfx, blobs, new Set<string>(missing));
}
