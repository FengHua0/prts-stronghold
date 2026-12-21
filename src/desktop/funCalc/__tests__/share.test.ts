import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  aegir, blank, editPiece, exportJson, orbOnly, pack, place, readCode, reservePiece, sample,
  shareCode, simulate, stateAt, unpack, type PackedPlan,
} from '../index';

// 用仓外定稿 library.js 的 pack() 输出生成，不能用本包编码器自行替换。
const original = 'PRTSC1-fVLBbtQwFPyVanp9B9tZNllf-YGKIi5RFDm7b0m0SZy1k0hR1SM3ChzgBB-BVKHe-Zdt1b9AzraCqhW3eZrxzLwnX2BrXWN6aJy9eXv-WoLgeQ8tCSM7X9kWGu-iXOaB6q2toeF7s975MFd9zdA4fP54uPp0e_3t7sv1ye-bk_sfV4efX29_3dx__wBC59hzDx0RnB3aDbRcEBrTQeNUqKAojWdoQShs4OF3VV1vh_q8rDoQtnY9-LlVMQvTjMAjt72HvoAvbQf9iuB469iXs5HjtRuqIBAE33Hbz4j3Q9V1vJmHralrbmcY8o7azvFY2RAnLgkNNwU7D52mWJfG5TKWeVFv_A4kCSCR0QOzECrOS57MkXq6wr-yROX7aihMBRJPLaSI4tw01WSi5_YyXuWNbX3vXoheJfk4mtb8N1qGhu8dT5N6Hv24l36B-1srsA_hWfgr4ZKpVLQSJJeKEkULUopkokgKRXKZZITaTHboj0c8FUoLUKoErRKSsZifKooEyYCkIBkvsyy7_AM';
const degen = 'char_4116_blkkgt', grey = 'char_367_swllow';

test('接收原型口令；以独立 zlib 验证新口令格式，JSON 和整段命令均可往返', async () => {
  const state = await readCode(original);
  assert.deepEqual(pack(state), pack(sample('stacks', 3)));
  assert.equal(simulate(state).sets.skillfulShip.end, 303);
  let s = sample('stacks', 7, '#10');
  s = editPiece(s, 'char_332_archet', { d: 0, lock: true });
  s = stateAt(s, '#10', 1);
  s = editPiece(reservePiece(s, grey), grey, { elite: 1, bonus: orbOnly, gained: true });
  s.title = '双空弦 <测试> "本地"';
  s.base.preciShip = 1;
  s.events.refresh = 13;
  const code = await shareCode(s), json = exportJson(s);
  assert.match(code, /^PRTSC1-[a-zA-Z0-9_-]+$/);
  assert.equal(inflateRawSync(Buffer.from(code.slice(7), 'base64url')).toString(), json);
  assert.ok(json.length < 8192);
  assert.doesNotMatch(json, /imageUrl|avatar|base64|file:|prts:|\.html|skillTargets/);
  for (const text of [code, json, `【PRTS叠层阵容 · ${s.title}】复制整段导入：${code}`]) {
    const restored = await readCode(text);
    assert.deepEqual(pack(restored), pack(s));
    assert.deepEqual(stateAt(restored, '#10', 0).team, stateAt(s, '#10', 0).team);
  }
});

test('外援转职、空阵、非当前阶段布局和同序列版本重算', async () => {
  const s = place(place(place(blank('aegir'), 'char_4137_udflow', 11), 'char_263_skadi', 13), degen, 12, aegir);
  for (const state of [s, blank('aegir'), blank('stacks'), sample('aegir', 12)]) {
    const restored = await readCode(await shareCode(state));
    assert.deepEqual(pack(restored), pack(state));
  }
  const data = pack(s);
  data.version = 'V3_1_2';
  assert.equal(simulate(unpack(data)).sets.egirShip.afterBite, 9);
  data.members[2][2] = orbOnly;
  assert.throws(() => unpack(data));
});

const invalidPlans: [string, (data: PackedPlan) => void][] = [
  ['跨序列', d => d.seq = 0], ['历史版本', d => d.version = 'V3_1'],
  ['缺失事件', d => Reflect.deleteProperty(d.events, 'spent')], ['缺失种子', d => Reflect.deleteProperty(d, 'seed')],
  ['无效回合', d => d.round = 16], ['错池', d => d.tool = 'aegir'],
  ['错预设', d => d.preset = 8], ['未知地图', d => d.map = '#07'],
  ['错盟约', d => d.bond = aegir], ['未知盟约', d => d.bond = '__proto__'],
  ['缺失主布局', d => d.layouts.pop()], ['重复布局', d => d.layouts.push(d.layouts[0])],
  ['坐标越界', d => d.layouts[0][1][0] = 320], ['负格位', d => d.seed[0] = -8],
  ['非法种子重叠', d => d.seed[0] = d.seed[1]], ['重叠', d => d.layouts[0][1][0] = d.layouts[0][1][1]],
  ['不可部署格', d => d.layouts[0][1][0] = 13 * 8], ['错误阶段', d => d.layouts[0][0] = '#01:00'],
  ['重复干员', d => d.members[1] = d.members[0]], ['未知干员', d => d.members[0][0] = 'char_0_missing'],
  ['非法副本', d => d.members[1][0] = degen + ':2'], ['三张同卡', d => d.members[0][0] += ':3'],
  ['精锐越界', d => d.members[0][1] = 2], ['缺失获得标记', d => d.members[0].pop()],
  ['装备同盟约', d => d.members[1][2] = 'preciShip'], ['无配方', d => d.members[1][2] = 'deputShip'],
  ['叠层转阿戈尔', d => d.members[1][2] = aegir], ['重复层数', d => d.base = [['preciShip', 1], ['preciShip', 2]]],
  ['层数越界', d => d.base = [['preciShip', 1000]]], ['人数越界', d => d.seed.push(30)],
  ['选中越界', d => d.focus = 9], ['整备区超限', d => d.members.push(...d.members, d.members[0])],
];
for (const [name, mutate] of invalidPlans) test(`拒绝 ${name}，不改变当前编队`, async () => {
  const s = stateAt(sample('stacks', 3, '#01'), '#02', 1);
  const data = pack(s), before = structuredClone(s);
  mutate(data);
  await assert.rejects(readCode(JSON.stringify(data)));
  assert.deepEqual(s, before);
});

test('畸形、截断、非法 UTF-8、输入超限与解压超限；边界按字节而非字符数', async () => {
  const compress = (input: string | Buffer) => 'PRTSC1-' + deflateRawSync(input).toString('base64url');
  const json = exportJson(blank('stacks'));
  const exact = json + ' '.repeat(32768 - Buffer.byteLength(json));
  assert.equal((await readCode(compress(exact))).tool, 'stacks');
  await assert.rejects(readCode(compress(exact + ' ')), /32 KB/);
  for (const input of ['{', 'null', 'PRTSC1-no', 'PRTSC1-!', 'PRTSC1-' + 'a'.repeat(16385),
    original.slice(0, -7), exact + ' ', '中'.repeat(12000), compress(Buffer.from([0xff])), 'file:///a#calc=' + original]) {
    await assert.rejects(readCode(input));
  }
});
