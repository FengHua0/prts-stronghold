export type EquipCaveat = 'deny' | 'conditional' | 'equipped-caveat' | 'plain';

export function isDefaultEquip(caveat: EquipCaveat) {
  return caveat === 'plain' || caveat === 'equipped-caveat';
}

export function nonDefaultEquipNames(scan: ReturnType<typeof createEquipScanner>, text: string) {
  return new Set(scan(text).filter(hit => !isDefaultEquip(hit.caveat)).map(hit => hit.name));
}

const deny = /(?:不(?:要|建议|推荐|必|用|能|可|需要)?|别|勿|禁止|严禁|无需|切忌)(?:再|先|直接|优先)?(?:携带|佩戴|装备|带|装|穿|拿|买|用|配|选|给|上|塞|留|叠|挂|把|和)/;
const remove = /卸下|卸掉|取下|摘下|撤下|撤掉|先撤|换下/;
const listJoin = /^[、和或与及/+＋]$/;

function classify(before: string, after: string): EquipCaveat {
  const left = before.split(/[，,。；;！!？?\n]/).at(-1)!.replace(/[\s【「“"'★]/g, '');
  const [right, next = ''] = after.split(/[。；;！!？?\n]/, 1)[0]
    .replace(/[\s】」”"'★]/g, '').split(/[，,]/, 2);
  if (/^[（(]条件[:：]/.test(right)) return 'conditional';
  if (deny.test(left.slice(-12)) || /(?:没有|缺|无|零|禁用|禁带|不推荐|不需要)$/.test(left)
      || /^(?:[（(：:]|默认|先|暂时|暂|直接|一律)*(?:不带|不装|不拿|不用|不要|不买|不推荐|别带|禁用)/.test(right)) return 'deny';
  // “吃紧时卸下”说明常态已装备；不能据此取消默认槽位。
  if (remove.test(left.slice(-5)) || remove.test(right) || remove.test(next)) return 'equipped-caveat';
  if (/(?:再|才)(?:装|穿|带|使用|用|考虑|配|给|上|买)$/.test(left)
      || /(?:仅在|只在|视情况|看情况|酌情|按需)[^，]{0,10}$/.test(left)
      || /^(?:[（(：:]|仅作|作为)?(?:仅在|只在|看情况|视情况|酌情|按需|可选)/.test(right)
      || /(?:看|视|留到|等到|充足|足够|有余|富余|够用|有空槽|有余量|时).{0,12}(?:再|才)(?:装|穿|带|用|给|配|上|考虑)/.test(right)
      || /^(?:看|视|若|当|等|仅|只|治疗|续航|奶量|血量).{0,12}(?:再装|才装|再带|才带|不带|不装)/.test(next)) return 'conditional';
  return 'plain';
}

// 长词只决定同一位置的匹配；命中顺序、重复出现的独立语境都保留给调用方。
export function createEquipScanner(names: Iterable<string>) {
  const alternatives = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(alternatives.join('|') || '(?!)', 'g');
  return (text: string) => {
    const matches = [...text.matchAll(pattern)];
    let start = 0;
    return matches.map((match, i) => {
      const name = match[0], index = match.index;
      const previous = matches[i - 1];
      if (previous) {
        const end = previous.index + previous[0].length;
        if (!listJoin.test(text.slice(end, index).trim())) start = end;
      }
      const following = matches[i + 1];
      const tail = text.slice(index + name.length, following?.index);
      // 下一件装备前的半句可能是它的前置条件，不能借给本件。
      const after = following ? tail.replace(/[，,][^，,。；;！!？?\n]*$/, '') : tail;
      const caveat = classify(text.slice(start, index), after);
      return { name, index, caveat };
    });
  };
}
