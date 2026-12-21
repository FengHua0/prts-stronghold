import { aegir, type Direction, type Grade, type Reference, type Tool } from './catalog';

type Seed = [id: string, position: number, direction: Direction, elite?: Grade, bonus?: string];
export interface Preset {
  id: number; tool: Tool | 'both'; name: string; tag: string; detail: string;
  slots: Seed[]; focus: string | null; round?: number; map?: string; cap?: number;
  base?: Record<string, number>; bond?: string; reference?: Reference; partner?: string; pin?: string;
}

// 编号是 PRTSC1 持久化协议的一部分。格位按原阵迁移顺序列出，与目录展示顺序无关。
const warfarin = 'char_171_bldsk', amiya = 'char_1037_amiya3', archet = 'char_332_archet';
const pallas = 'char_485_pallas', pepe = 'char_4058_pepe', heyak = 'char_4027_heyak', qiubai = 'char_4082_qiubai';
const mon3tr = 'char_4179_monstr', viviana = 'char_4098_vvana', silver = 'char_1045_svash2', degen = 'char_4116_blkkgt';
const mizuki = 'char_437_mizuki', deep = 'char_4137_udflow', skadi = 'char_263_skadi', ulpia = 'char_4145_ulpia';
const andreana = 'char_218_cuttle', skalter = 'char_1012_skadi2', clem = 'char_4231_clemnt';
const specter = 'char_1023_ghost2', gladiia = 'char_474_glady';

export const presets: Preset[] = [
  { id: 0, tool: 'aegir', name: '阿戈尔联动', tag: '混合试算', detail: '八人 · 四盟约', focus: mizuki, cap: 9,
    base: { egirShip: 56, skillfulShip: 24, deputShip: 8, docShip: 16 },
    slots: [[mizuki, 11, 0], [deep, 24, 1], [andreana, 22, 0, 1], [warfarin, 12, 3],
      [pallas, 31, 0], [skadi, 5, 1], [ulpia, 14, 2], [skalter, 23, 2]] },
  { id: 1, tool: 'aegir', name: '深巡临界', tag: '临界试算', detail: '深巡单次承伤 · 57 层', focus: deep, cap: 9,
    base: { egirShip: 57 }, slots: [[mizuki, 11, 3], [deep, 24, 1], [ulpia, 14, 2]] },
  { id: 2, tool: 'both', name: '空阵容', tag: '自定义', detail: '从零编排', focus: null, round: 1, slots: [] },
  { id: 3, tool: 'stacks', name: '双华法琳 · 霍尔海雅', tag: '灵巧', detail: '普通与精锐同时供层',
    round: 14, focus: heyak, bond: 'skillfulShip', reference: { name: '坚雷', target: heyak },
    slots: [[warfarin, 1, 2, 1], [heyak, 11, 1, 1, 'skillfulShip'], [qiubai, 20, 1], [amiya, 10, 1, 1],
      [mon3tr, 0, 2, 1], [viviana, 2, 3, 1, 'skillfulShip'], ['char_1027_greyy2', 22, 3],
      [`${warfarin}:2`, 12, 3], [`${amiya}:2`, 21, 0, 1]] },
  { id: 4, tool: 'stacks', name: '佩佩 · 仇白空间传导', tag: '灵巧', detail: '佩佩为身后的仇白叠层',
    round: 10, focus: pepe, bond: 'skillfulShip', cap: 8, reference: { name: '坚雷', target: pepe },
    slots: [[warfarin, 10, 1], [qiubai, 11, 1], [pepe, 12, 1], [amiya, 22, 0], [mon3tr, 21, 0], [silver, 2, 2]] },
  { id: 5, tool: 'stacks', name: '谢拉格仇白 · 银灰双阿米娅', tag: '谢拉格', detail: '仇白转职 · 预设激活',
    round: 12, focus: qiubai, bond: 'kjeragShip', partner: silver, cap: 8,
    slots: [[warfarin, 1, 2, 1], [qiubai, 11, 1, 1, 'kjeragShip'], [amiya, 10, 1, 1], [silver, 12, 3, 1],
      [`${amiya}:2`, 21, 0, 1]] },
  { id: 6, tool: 'stacks', name: '谢拉格锏 · 部署与开技', tag: '谢拉格', detail: '部署与开技分别叠满',
    round: 14, focus: degen, bond: 'kjeragShip',
    slots: [[warfarin, 1, 2, 1], [degen, 11, 1, 1], [amiya, 10, 1, 1], [mon3tr, 0, 2, 1],
      [viviana, 3, 3, 1], [silver, 12, 3, 1], ['char_199_yak', 23, 3], [`${amiya}:2`, 21, 0, 1]] },
  { id: 7, tool: 'stacks', name: '双空弦 · 帕拉斯混叠阵', tag: '精准', detail: '双精锐空弦相向 · 帕拉斯转精准',
    round: 11, focus: archet, cap: 8, bond: 'preciShip', reference: { name: '苏苏洛', target: pallas },
    slots: [[warfarin, 1, 2, 1], [pallas, 10, 1, 1, 'preciShip'], [archet, 11, 1, 1], [amiya, 21, 0, 1],
      [`${archet}:2`, 12, 3, 1]] },
  { id: 8, tool: 'aegir', name: '一字长蛇阵', tag: '基础教学', detail: '链路定理', base: { egirShip: 60 }, focus: clem,
    slots: [[skadi, 12, 1], [ulpia, 13, 1], [clem, 10, 1], [gladiia, 11, 1], ['char_4046_ebnhlz', 14, 1]] },
  { id: 9, tool: 'aegir', name: 'Y 型岔路', tag: '基础教学', detail: '两条支路共用主链', base: { egirShip: 60 }, focus: clem,
    slots: [[skadi, 12, 1], [ulpia, 11, 1], [skalter, 1, 2], [clem, 21, 0], ['char_4088_hodrer', 13, 1]] },
  { id: 10, tool: 'aegir', name: '4 人大环左上角鱼王', tag: '环论定理', detail: '左上角优先', base: { egirShip: 60 }, focus: clem,
    slots: [[mizuki, 11, 0], [skadi, 12, 3], [ulpia, 2, 2], [clem, 1, 1]] },
  { id: 11, tool: 'aegir', name: '环内外定理', tag: '核心定理', detail: '双鱼王一鱼两吃',
    base: { egirShip: 80, skillfulShip: 40 }, focus: clem, pin: clem,
    slots: [[mizuki, 11, 0], [skadi, 2, 2], [ulpia, 12, 3], [skalter, 21, 0], [clem, 13, 3], [specter, 1, 1]] },
  { id: 12, tool: 'aegir', name: '克莱门莎锁右侧打 Boss', tag: '实战寻优', detail: '右侧主攻 · 八人',
    base: { egirShip: 120, skillfulShip: 45 }, focus: clem, pin: clem, map: '#03',
    slots: [[mizuki, 34, 1], [deep, 24, 2], [skadi, 36, 3], [ulpia, 35, 1],
      [skalter, 14, 2], [clem, 37, 1], [specter, 25, 2], [pepe, 26, 1]] },
  { id: 13, tool: 'aegir', name: '歌蕾蒂娅 · 六阿戈尔复活阵', tag: '盟约复活', detail: '前三名倒地干员复活',
    base: { egirShip: 30, skillfulShip: 40 }, focus: clem, pin: clem, map: '#09',
    slots: [[andreana, 24, 3], [skadi, 23, 0], ['char_143_ghost', 5, 3], [clem, 6, 3], [specter, 14, 2], [gladiia, 4, 2]] },
];
export const presetById = new Map(presets.map(p => [p.id, p]));
export const presetGroups = {
  stacks: presets.filter(p => p.tool === 'stacks'),
  aegir: presets.filter(p => p.tool === 'aegir' && p.id !== 0 && p.id !== 1),
};
export const defaultPreset = (tool: Tool) => tool === 'stacks' ? 3 : 12;
export const defaultBond = (tool: Tool) => tool === 'stacks' ? 'skillfulShip' : aegir;
export const capacity = (tool: Tool, preset: number) => presetById.get(preset)!.cap ?? (tool === 'aegir' ? 8 : 9);
