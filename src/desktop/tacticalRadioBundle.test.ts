// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { buildBuiltinEventChimeWavBytes, defaultEventSfxConfig, EVENT_SFX_STORAGE_KEY } from './tacticalEventSfx';
import { createOperatorRadioEntry, defaultRadioConfig, RADIO_STORAGE_KEY, replaceRadioAudio } from './tacticalRadio';
import { exportRadioBundle, importRadioBundle, radioCrc32 } from './tacticalRadioBundle';
import { configureRadioTracks } from './tacticalRadio';
import { selectedTracks, type RadioTrackId } from './tacticalRadioPlaylist';

const wav = new Blob([new Uint8Array(buildBuiltinEventChimeWavBytes('shop_target_hit'))], { type: 'audio/wav' });
const config = () => ({ schema: 1, radio: defaultRadioConfig(), audio: [] });

// 独立构造经过重新压缩的 ZIP，覆盖原生 deflate-raw 解压路径。
async function deflated(files: [string, Blob][]) {
  const entries: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [name, blob] of files) {
    const path = Buffer.from(name);
    const compressed = deflateRawSync(new Uint8Array(await blob.arrayBuffer()));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(await radioCrc32(blob), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(blob.size, 22);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    entries.push(local, path, compressed);
    directory.push(central, path);
    offset += local.length + path.length + compressed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([Buffer.concat([...entries, ...directory, end])]);
}

test('STORE round trip preserves all three tabs and promotes bare phase and opt: audio into the library', async () => {
  assert.equal(await radioCrc32(new Blob(['123456789'])), 0xcbf43926);
  const radio = defaultRadioConfig();
  radio.slots.bp.playbackMode = 'once';
  radio.slots.combat.playbackMode = 'once';
  radio.customTracks = [{ id: 'one', name: 'one.wav', size: wav.size, addedAt: 1 }];
  radio.slots.bp = { ...radio.slots.bp, source: 'custom', customName: '旧底曲.wav' };
  radio.eventSlots.selfKo = { enabled: true, source: 'custom', customName: '旧事件曲.wav' };
  const op = createOperatorRadioEntry('char_1035_wisdel', '维什戴尔');
  op.slots.golden = { ...radio.eventSlots.selfKo, playbackMode: 'once' };
  op.slots.deployed = { enabled: true, source: 'preset', presetId: 'clip4', playbackMode: 'loop' };
  op.slots.bossTop1.playbackMode = 'once';
  radio.operatorEntries = [op];
  const sfx = defaultEventSfxConfig();
  sfx.rules.shop_target_hit.customTrackName = '提示音.wav';
  const result = await exportRadioBundle(radio, sfx, new Map([
    ['track:one', wav], ['bp', wav], ['opt:旧事件曲.wav', wav], ['sfx:shop_target_hit', wav],
  ]));
  const header = new DataView(await result.zip.slice(0, 30).arrayBuffer());
  assert.equal(header.getUint32(0, true), 0x04034b50);
  assert.equal(header.getUint16(8, true), 0);
  const loaded = await importRadioBundle(result.zip);
  assert.deepEqual(loaded.radio, result.radio);
  assert.deepEqual(Object.values(loaded.radio.slots).map(slot => slot.playbackMode), ['once', 'loop', 'loop', 'once']);
  assert.deepEqual(Object.values(loaded.radio.operatorEntries[0].slots).map(slot => slot.playbackMode), ['once', 'once', 'loop']);
  assert.equal(Object.hasOwn(loaded.radio, 'playbackMode'), false);
  assert.equal(loaded.radio.eventSlots.selfKo.playbackMode, undefined);
  assert.deepEqual(loaded.eventSfx, sfx);
  assert.deepEqual(loaded.missing, []);
  assert.equal(loaded.audio.size, 4);
  assert.equal(loaded.bytes, wav.size * 4);
  assert.ok(loaded.audio.has(`track:${loaded.radio.slots.bp.customTrackId}`));
  assert.ok(loaded.audio.has(`track:${loaded.radio.eventSlots.selfKo.customTrackId}`));
  assert.equal(loaded.radio.eventSlots.selfKo.customTrackId, loaded.radio.operatorEntries[0].slots.golden.customTrackId);
  assert.equal(loaded.audio.get('sfx:shop_target_hit')?.type, 'audio/wav');
  assert.deepEqual(await loaded.audio.get('track:one')?.arrayBuffer(), await wav.arrayBuffer());
});

test('ZIP 保留阶段、事件、干员歌单和播放模式，缺曲只移除对应引用，未知或重复引用拦截', async () => {
  const base = defaultRadioConfig();
  base.customTracks.push({ id: 'local', name: '音频.wav', size: wav.size, addedAt: 1 });
  base.operatorEntries.push(createOperatorRadioEntry('test', '测试'));
  const tracks: RadioTrackId[] = ['track:local', 'preset:clip2', 'preset:clip1'];
  let cfg = configureRadioTracks(base, { kind: 'slot', slotId: 'combat' }, tracks, 'shuffle');
  cfg = configureRadioTracks(cfg, { kind: 'event', eventSlotId: 'allyKo' }, tracks, 'list');
  cfg = configureRadioTracks(cfg, { kind: 'operator', charId: 'test', operatorName: '测试', slotKind: 'golden' }, tracks, 'shuffle');
  const zip = await exportRadioBundle(cfg, undefined, new Map([['track:local', wav]]));
  const restored = await importRadioBundle(zip.zip);
  assert.deepEqual(restored.radio, cfg);
  assert.equal(restored.audio.size, 1);
  const missing = await importRadioBundle((await exportRadioBundle(cfg, undefined, new Map())).zip);
  assert.deepEqual(missing.missing, ['音频.wav']);
  for (const slot of [missing.radio.slots.combat, missing.radio.eventSlots.allyKo, missing.radio.operatorEntries[0].slots.golden]) {
    assert.deepEqual(selectedTracks(slot), ['preset:clip2', 'preset:clip1']);
    assert.equal(slot.presetId, 'clip2');
  }
  for (const extra of ['track:gone', 'preset:clip2', 'preset:invalid']) {
    const invalid = structuredClone(cfg);
    invalid.eventSlots.allyKo.playlist!.push(extra as RadioTrackId);
    const bad = await deflated([['manifest.json', new Blob([JSON.stringify({ ...config(), radio: invalid })])]]);
    await assert.rejects(importRadioBundle(bad), /配置非法/);
  }
});

test('legacy ZIP once migrates to all phases only and explicit slot modes take precedence', async () => {
  const op = createOperatorRadioEntry('char_1035_wisdel', '维什戴尔');
  op.slots.golden = { enabled: true, source: 'preset', presetId: 'clip1' };
  const radio = { ...defaultRadioConfig(), playbackMode: 'once', operatorEntries: [op] };
  for (const slot of [...Object.values(radio.slots), ...Object.values(op.slots)]) Reflect.deleteProperty(slot, 'playbackMode');
  const read = async () => importRadioBundle(await deflated([
    ['manifest.json', new Blob([JSON.stringify({ ...config(), radio })])],
  ]));
  const restored = await read();
  assert.deepEqual(Object.values(restored.radio.slots).map(slot => slot.playbackMode), ['once', 'once', 'once', 'once']);
  assert.deepEqual(Object.values(restored.radio.operatorEntries[0].slots).map(slot => slot.playbackMode), ['loop', 'loop', 'loop']);
  assert.equal(restored.radio.operatorEntries[0].slots.golden.presetId, 'clip1');
  radio.slots.boss.playbackMode = 'loop';
  op.slots.golden.playbackMode = 'once';
  const mixed = await read();
  assert.equal(mixed.radio.slots.boss.playbackMode, 'loop');
  assert.equal(mixed.radio.operatorEntries[0].slots.golden.playbackMode, 'once');
  for (const target of [radio, radio.slots.bp, op.slots.golden, radio.eventSlots.allyKo]) {
    const previous = Reflect.get(target, 'playbackMode');
    Reflect.set(target, 'playbackMode', 'bad');
    await assert.rejects(read(), /非法/);
    Reflect.set(target, 'playbackMode', previous);
  }
});

test('missing and corrupt audio are removed from the snapshot only and reported by title', async () => {
  const radio = defaultRadioConfig();
  radio.customTracks = [{ id: 'gone', name: '缺失.wav', size: wav.size, addedAt: 1 }];
  radio.slots.prep = { ...radio.slots.prep, source: 'custom', customTrackId: 'gone' };
  radio.eventSlots.allyKo = { enabled: true, source: 'custom', customName: '旧文件.wav' };
  const sfx = defaultEventSfxConfig();
  sfx.rules.shop_target_hit.customTrackName = '损坏.wav';
  const result = await exportRadioBundle(radio, sfx, new Map([['sfx:shop_target_hit', new Blob(['bad'])]]));
  const restored = await importRadioBundle(result.zip);
  assert.deepEqual(new Set(restored.missing), new Set(['缺失.wav', '旧文件.wav', '损坏.wav']));
  assert.equal(restored.audio.size, 0);
  assert.equal(restored.radio.slots.prep.source, 'preset');
  assert.equal(restored.radio.eventSlots.allyKo.source, 'none');
  assert.equal(restored.eventSfx?.rules.shop_target_hit.customTrackName, undefined);
  assert.equal(radio.slots.prep.customTrackId, 'gone');
});

test('DEFLATE and a legacy manifest retain existing sfx:* in one readwrite transaction', async () => {
  const manifest = { ...config(), audio: [{ id: 'track:a', path: 'audio/0.bin', type: 'audio/wav' }] };
  for (const slot of Object.values(manifest.radio.slots)) Reflect.deleteProperty(slot, 'playbackMode');
  const bundle = await importRadioBundle(await deflated([
    ['manifest.json', new Blob([JSON.stringify(manifest)])], ['audio/', new Blob()], ['audio/0.bin', wav],
  ]));
  assert.equal(bundle.eventSfx, undefined);
  assert.equal(bundle.radio.slots.bp.playbackMode, 'loop');
  assert.deepEqual(await bundle.audio.get('track:a')?.arrayBuffer(), await wav.arrayBuffer());
  const keys = new Set(['track:old', 'sfx:shop_target_hit']);
  const request = { result: [...keys], onsuccess: () => {} };
  const tx = {
    oncomplete: () => {},
    objectStore: () => ({
      getAllKeys: () => request, delete: (key: string) => keys.delete(key),
      put: (_: Blob, key: string) => keys.add(key),
    }),
  };
  let transactions = 0;
  const db = { transaction(store: string, mode: string) {
    transactions++;
    assert.equal(store, 'tracks');
    assert.equal(mode, 'readwrite');
    return tx;
  } } as unknown as IDBDatabase;
  const saved = new Map<string, string>([[EVENT_SFX_STORAGE_KEY, 'unchanged']]);
  const done = replaceRadioAudio(db, bundle, {
    getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value),
  } as unknown as Storage);
  request.onsuccess();
  tx.oncomplete();
  await done;
  assert.equal(transactions, 1);
  assert.deepEqual([...keys], ['sfx:shop_target_hit', 'track:a']);
  assert.equal(saved.get(EVENT_SFX_STORAGE_KEY), 'unchanged');
  assert.equal(saved.get(RADIO_STORAGE_KEY), JSON.stringify(bundle.radio));
});

test('quota errors on either config write and late IDB failures preserve the previous audio and raw configs', async () => {
  const radio = defaultRadioConfig();
  radio.slots.prep.playbackMode = 'once';
  const bundle = await exportRadioBundle(radio, defaultEventSfxConfig(), new Map([['track:new', wav]]));
  for (const failAt of [1, 2, 'error', 'abort'] as const) {
    const old = new Map([[RADIO_STORAGE_KEY, ' { "volume": 0.1 } '], [EVENT_SFX_STORAGE_KEY, '{"enabled":false}']]);
    const current = new Map(old);
    const audio = new Map([['track:old', wav], ['sfx:shop_target_hit', wav]]);
    const pending = new Map(audio);
    let writes = 0;
    const storage = {
      getItem: (key: string) => current.get(key) ?? null,
      setItem(key: string, value: string) {
        if (++writes === failAt) throw new DOMException('full', 'QuotaExceededError');
        current.set(key, value);
      },
      removeItem: (key: string) => current.delete(key),
    } as unknown as Storage;
    let aborted = false;
    const tx = {
      onabort: () => {}, oncomplete: () => {}, onerror: (_: unknown) => {},
      objectStore: () => ({ clear: () => pending.clear(), put: (blob: Blob, key: string) => pending.set(key, blob) }),
      abort() { aborted = true; queueMicrotask(() => tx.onabort()); },
    };
    const done = replaceRadioAudio({ transaction: () => tx } as unknown as IDBDatabase, bundle, storage);
    assert.deepEqual([...pending.keys()], ['track:new']);
    if (failAt === 'error') {
      tx.onerror({ target: { error: new Error('IDB write') } });
      assert.deepEqual(current, old);
      tx.abort();
    }
    if (failAt === 'abort') {
      tx.abort();
      tx.onerror({ target: { error: new DOMException('aborted', 'AbortError') } });
    }
    if (!aborted) {
      audio.clear();
      pending.forEach((blob, key) => audio.set(key, blob));
      tx.oncomplete();
    }
    await assert.rejects(done, typeof failAt === 'number' ? /QuotaExceededError/ : /IDB write|回滚/);
    assert.equal(aborted, true);
    assert.deepEqual(current, old);
    assert.deepEqual([...audio.keys()], ['track:old', 'sfx:shop_target_hit']);
    assert.equal(audio.get('track:old'), wav);
  }
});

test('513 missing files round trip with a bounded list and header-derived MIME rejects disguised WAV', async () => {
  const blobs = new Map<string, Blob>(Array.from({ length: 513 }, (_, i) => [`track:missing-${i}`, new Blob()] as const));
  blobs.set('track:ok', wav.slice(0, wav.size, 'audio/mpeg'));
  const result = await exportRadioBundle(defaultRadioConfig(), undefined, blobs);
  assert.equal(result.missing.length, 512);
  const loaded = await importRadioBundle(result.zip);
  assert.deepEqual(loaded.missing, result.missing);
  assert.equal(loaded.audio.get('track:ok')?.type, 'audio/wav');
  const manifest = { ...config(), audio: [{ id: 'track:ok', path: 'audio/0.bin', type: 'audio/mpeg' }] };
  await assert.rejects(importRadioBundle(await deflated([
    ['manifest.json', new Blob([JSON.stringify(manifest)])], ['audio/0.bin', wav],
  ])), /文件头/);
});

test('supported container headers normalize mismatched or missing browser types', async () => {
  const formats = [
    ['ID3', 'mpeg'], ['\xff\xfb', 'mpeg'], ['OggS', 'ogg'], ['fLaC', 'flac'], ['RIFF....WAVE', 'wav'],
    ['....ftypM4A ', 'mp4'], ['\x1a\x45\xdf\xa3', 'webm'], ['FORM....AIFF', 'aiff'], ['FORM....AIFC', 'aiff'],
  ];
  const result = await exportRadioBundle(defaultRadioConfig(), undefined, new Map(formats.map(([header], i) =>
    [`track:${i}`, new Blob([Buffer.from(header.padEnd(16), 'latin1')])])));
  const loaded = await importRadioBundle(result.zip);
  formats.forEach(([, mime], i) => assert.equal(loaded.audio.get(`track:${i}`)?.type, `audio/${mime}`));
});

test('CRC, encrypted local and central headers, ZIP64 and truncation are rejected', async () => {
  const { zip } = await exportRadioBundle(defaultRadioConfig(), undefined, new Map());
  const bytes = Buffer.from(await zip.arrayBuffer());
  const dir = bytes.readUInt32LE(bytes.length - 6);
  for (const [index, pattern] of [[45, /CRC32/], [6, /加密/], [dir + 8, /加密/]] as const) {
    const bad = Buffer.from(bytes);
    bad[index] ^= 1;
    await assert.rejects(importRadioBundle(new Blob([bad])), pattern);
  }
  bytes.writeUInt32LE(0xffffffff, dir + 24);
  await assert.rejects(importRadioBundle(new Blob([bytes])), /ZIP64/);
  await assert.rejects(importRadioBundle(zip.slice(0, -1)), /截断/);
  await assert.rejects(importRadioBundle(zip.slice(0, 12)), /大小/);
});

test('unsafe paths, duplicate names or IDs, invalid JSON, schema and oversized manifests are rejected', async () => {
  const json = (data: unknown) => new Blob([JSON.stringify(data)]);
  const valid = json(config());
  for (const path of ['../a', '/audio/0.bin', 'audio\\0.bin', 'C:/audio/0.bin']) {
    await assert.rejects(importRadioBundle(await deflated([[path, wav]])), /路径/);
  }
  await assert.rejects(importRadioBundle(await deflated([['manifest.json', valid], ['manifest.json', valid]])), /重名/);
  const audio = [0, 1].map(i => ({ id: 'track:same', path: `audio/${i}.bin`, type: 'audio/wav' }));
  await assert.rejects(importRadioBundle(await deflated([
    ['manifest.json', json({ ...config(), audio })], ['audio/0.bin', wav], ['audio/1.bin', wav],
  ])), /重复/);
  const bad = config();
  bad.radio.volume = 2;
  for (const data of [new Blob(['{']), json({}), json(bad), new Blob([new Uint8Array(1048577)])]) {
    await assert.rejects(importRadioBundle(await deflated([['manifest.json', data]])));
  }
});
