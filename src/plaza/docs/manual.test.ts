import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { parseSync } from 'vite';
import { parsePlazaRoute } from '../plazaRoute';
import type { GuideStep, Media, Section } from './content/schema';
import { articles, buildIndex, bySlug, docPath, searchDocs, siteHref, startPath } from './manual';

const parse = (path: string) => parsePlazaRoute(new URL(path, 'https://example.org'));
const ids = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

test('首页、文章、问答和私密入口使用同一套导航解析', () => {
  assert.deepEqual(parse('/docs/'), { view: 'docs', slug: '', anchor: '' });
  assert.deepEqual(parse('/docs/trouble?_r=1#shop'), { view: 'docs', slug: 'trouble', anchor: 'shop' });
  assert.deepEqual(parse('/docs/no-frame/#status'), { view: 'docs', slug: 'no-frame', anchor: 'status' });
  const android = docPath(bySlug.get('choose')!, 'first', 'android');
  assert.equal(android, '/docs/choose?platform=android#first');
  assert.deepEqual(parse(android), { view: 'docs', slug: 'choose', anchor: 'first', platform: 'android' });
  assert.deepEqual(parse('/docs/choose?platform=invalid#first'), { view: 'docs', slug: 'choose', anchor: 'first' });
  for (const path of ['/board?private=1', '/plaza', '/wiki?tab=bosses', '/workshop', '/']) {
    assert.equal(siteHref(path, true), `https://plaza.prts325.top${path}`);
    assert.equal(siteHref(path, false), path);
  }
  for (const path of ['/docs', android, 'https://example.org/']) assert.equal(siteHref(path, true), path);
  assert.equal(parse('/docs/a/b').view, 'home');
  assert.deepEqual(parse('/board?private=1'), { view: 'board', privateEntry: true });
  assert.deepEqual(parse('/board'), { view: 'board', privateEntry: false });
  assert.deepEqual(parse('/wiki?tab=bosses'), { view: 'wiki', tab: 'bosses' });
  assert.deepEqual(parse('/comp/%E0%A4'), { view: 'plaza' });
});

function checkMedia(item: Media) {
  for (const image of item.images ?? []) {
    assert.match(image.src, /^\/assets\/docs\/[a-z0-9-]+\/[\w-]+\.webp$/);
    assert.ok(image.caption.trim(), image.src);
    for (const size of [image.width, image.height]) assert.ok(Number.isInteger(size) && size > 0, image.src);
    assert.ok(existsSync(`public${image.src}`), image.src);
    assert.ok(existsSync(`dist-plaza${image.src}`), image.src);
  }
  for (const video of item.videos ?? []) {
    assert.match(video.url, /^https:\/\/www\.bilibili\.com\/video\/(?:BV[\da-zA-Z]+|av\d+)\/?(?:\?p=[1-9]\d*)?$/);
    assert.ok(video.title.trim() && video.part.trim() && video.duration.trim());
  }
}

function checkSteps(section: Section, refs: string[]) {
  const { platforms, steps, guideSteps, download } = section;
  assert.ok([steps, guideSteps, platforms].filter(Boolean).length <= 1, section.id);
  if (download !== undefined) assert.equal(download, true);
  const check = (items: GuideStep[]) => {
    assert.ok(items.length, section.id);
    for (const step of items) {
      for (const value of [step.title, step.action, step.expected, step.issue]) assert.ok(value.trim(), section.id);
      refs.push(step.target);
      checkMedia(step);
    }
  };
  if (guideSteps) check(guideSteps);
  if (!platforms) return;
  assert.ok(platforms.length);
  assert.equal(new Set(platforms.map(p => p.key)).size, platforms.length, section.id);
  for (const p of platforms) {
    assert.ok(['windows', 'android', 'lite', 'web'].includes(p.key));
    assert.ok(p.label.trim() && p.checks.every(text => text.trim()));
    check(p.steps);
  }
}

test('文章和单问标识唯一，目录、关联文章、步骤与锚点均可达', () => {
  const paths = new Set<string>();
  const refs = ['/docs/choose#compare', '/docs/trouble', '/docs/support', '/docs/no-frame#status', '/docs/trouble#shop',
    '/docs/no-frame#check', '/docs/no-report', '/docs/offset', '/docs/overlay', '/docs/permissions#vpn',
    '/docs/companion#network', '/docs/update#android', '/docs/guide#ban', '/docs/privacy'];
  assert.equal(bySlug.size, articles.length);
  assert.ok(articles.length >= 20);
  let count = 0;
  for (const article of articles) {
    assert.match(article.slug, ids);
    if (article.short !== undefined) assert.ok(article.short.trim());
    if (article.start) refs.push(startPath(article));
    assert.ok(article.sections.length);
    paths.add(docPath(article));
    refs.push(...article.related.map(slug => `/docs/${slug}`));
    for (const section of article.sections) {
      for (const item of [section, ...section.questions ?? []]) {
        assert.match(item.id, ids);
        const href = docPath(article, item.id);
        assert.ok(!paths.has(href), href);
        paths.add(href);
        checkMedia(item);
      }
      checkSteps(section, refs);
      for (const [, href] of section.links ?? []) {
        if (href.startsWith('https://')) continue;
        if (href.startsWith('/docs/')) refs.push(href);
        else assert.ok(href.startsWith('/') && !href.startsWith('//') && parse(href).view !== 'home', href);
      }
      for (const question of section.questions ?? []) {
        count++;
        refs.push(question.target);
        assert.ok(question.aliases.length);
        for (const alias of question.aliases) {
          assert.ok(searchDocs(alias).some(hit => hit.href === docPath(article, question.id)), alias);
        }
      }
    }
  }
  assert.ok(count >= 20);
  for (const href of refs) {
    const url = new URL(href, 'https://example.org');
    assert.ok(paths.has(url.pathname + url.hash), `失效链接：${href}`);
    if (url.search) {
      const route = parse(href);
      assert.ok(route.view === 'docs' && route.platform, href);
      const sections = bySlug.get(route.slug)!.sections;
      assert.ok(sections.some(s => (!route.anchor || route.anchor === s.id)
        && s.platforms?.some(p => p.key === route.platform)), href);
    }
  }
});

test('问题俗称、原文状态、正文均命中实际目标，未匹配返回空列表', () => {
  for (const [term, target] of [
    ['商店没框', '/docs/trouble#shop'], ['没战报', '/docs/trouble#no-report'],
    ['vpn 冲突', '/docs/trouble#vpn'], ['+N', '/docs/trouble#ribbon'],
    ['货架暂无目标商品', '/docs/no-frame#status'], ['已命中目标，等待商店画面确认', '/docs/no-frame#status'],
    ['立即启动新版并清理旧版', '/docs/update#windows'], ['1042680905', '/docs/update#package'],
  ]) assert.equal(searchDocs(term)[0]?.href, target, term);
  assert.deepEqual(searchDocs('不存在的词条1234'), []);
  assert.deepEqual(searchDocs('  '), []);
});

test('玩家口语首条命中对应单问，整窗黄框与商店缺框分开', () => {
  const queries = {
    border: ['有黄框', '周围有黄框', '明日方舟黄框', '游戏窗口黄框', '黄框', '一圈黄框', '一圈黄边', '黄边',
      '窗口捕获', '为什么有黄框', '明日方舟窗口周围有时候有黄框？'],
    shop: ['商店没黄框'],
    exit: ['关不掉', '叉不掉', '托盘', '最小化到托盘', '系统托盘', '任务管理器', '退出软件', '关闭按钮', '最小化到任务栏'],
    'game-space': ['红魔', '游戏空间', '双网加速', '双WLAN', 'IPv6', '5G没数据', '划掉后台'],
    client: ['渠道服', '应用分身', '双开'],
    scan: ['后台弹出', '色彩增强', '狩猎模式'],
    npcap: ['Npcap占用', '旧版Npcap', '卸载Npcap', 'npcap.sys', '一键安装Npcap失败', '驱动装不上', 'DLL 被占用'],
    'pc-proxy': ['UU', '网易UU', 'Clash', '回环', 'Loopback', '电脑加速器', '代理抓不到', 'Clash TUN'],
    'left-bar': ['收球没左栏', '回合结束左栏消失', '联防结束', '左栏消失', '左栏不见了', '过场消失'],
    'emulator-connecting': ['连接中 · 驱动', '雷电连不上', 'MuMu', '采集诊断'],
    'ban-progress': ['20/26', '77%', '补扫'],
    switches: ['只留商店框', '关闭左标', '画面开关'],
    flicker: ['雪地左标', '左标闪烁', '左框一闪一闪'],
    announcements: ['公告红点', '历史公告', '全部已读'],
    patch: ['版本号没变', '待重启生效'],
    mirror: ['302', 'Mirror酱下载失败', 'CDK 扣次数'],
    private: ['我的私密工单', '工单回复', '上传录屏'],
    copy: ['另存为', '复制并编辑', '副本不见了'],
    level: ['升 2 本', '升本提示'],
    substitute: ['可选替代', '同池存活', '适配度是胜率吗？'],
    wide: ['34寸', '带鱼屏', '超宽屏', '21:9'],
    multi: ['B服PC', '多开抓错'],
    radio: ['导入导出', '导入歌单', '导出歌单', '随机轮换', '播完即停', '自定义音乐'],
    calc: ['整备区', '自动离场', '精锐切换'],
  };
  for (const [id, terms] of Object.entries(queries)) {
    for (const term of terms) assert.equal(searchDocs(term)[0]?.href, `/docs/trouble#${id}`, term);
  }
});

test('后续图片说明和 B 站分 P 说明均可检索到小节', () => {
  const index = buildIndex([{ ...articles[0], sections: [{
    id: 'media', title: '示例',
    images: [{ src: '/assets/docs/example.webp', caption: '图示测试', width: 360, height: 640 }],
    videos: [{ title: '视频测试', part: '第六段演示', duration: '01:05', url: 'https://www.bilibili.com/video/BVtest?p=6' }],
  }] }]);
  for (const term of ['图示测试', '视频测试', '第六段演示']) {
    assert.equal(searchDocs(term, index)[0].href, docPath(articles[0], 'media'));
  }
});

test('分平台自检、步骤和所有层级的图注命中对应锚点，问答精确别名优先', () => {
  const image = (caption: string) => ({ src: '/assets/docs/choose/example.webp' as const, width: 900, height: 600, caption });
  const step: GuideStep = {
    title: '授权终端', action: '打开权限列表', expected: '显示绿色勾选', issue: '无法启用本机采集',
    target: '/docs/permissions#vpn', images: [image('权限示意图')],
  };
  const first: Section = { id: 'first', title: '第一局', download: true, platforms: [
    { key: 'android', label: '安卓手机', checks: ['没有其他加速器'], steps: [step] },
  ] };
  const question = bySlug.get('trouble')!.sections[0].questions![0];
  const index = buildIndex([{ ...bySlug.get('choose')!, title: question.aliases[0], sections: [
    first, { id: 'start', title: '起步', guideSteps: [{ ...step, images: [image('通用步骤配图')] }] },
    { id: 'qa', title: '问题', questions: [{ ...question, images: [image('单问配图')] }] },
  ] }]);
  for (const term of ['安卓手机', '没有其他加速器', '授权终端', step.action, step.expected, step.issue, '权限示意图']) {
    assert.equal(searchDocs(term, index)[0].href, '/docs/choose?platform=android#first', term);
  }
  assert.equal(searchDocs('通用步骤配图', index)[0].href, '/docs/choose#start');
  for (const term of ['单问配图', question.aliases[0]]) {
    assert.equal(searchDocs(term, index)[0].href, `/docs/choose#${question.id}`);
  }
  assert.throws(() => checkSteps({ ...first, steps: ['重复'] }, []));
  assert.throws(() => checkSteps({ ...first, platforms: [...first.platforms!, ...first.platforms!] }, []));
  assert.throws(() => checkSteps(first, []), /example\.webp/);
});

test('两入口沿产物依赖图只共享一份手册，广场首页不预载手册，独立页不加载广场业务', () => {
  const root = 'dist-plaza';
  const assets = readdirSync(`${root}/assets`);
  const chunks = new Map(assets.filter(name => name.endsWith('.js'))
    .map(name => [name, readFileSync(`${root}/assets/${name}`, 'utf8')]));
  function dependencies(entry: string, startup: string[] = []) {
    const html = readFileSync(`${root}/${entry}`, 'utf8');
    assert.match(html, /__prtsEntryFail/);
    const seen = new Set<string>();
    function visit(name: string) {
      if (seen.has(name)) return;
      seen.add(name);
      const source = chunks.get(name)!;
      assert.ok(source, name);
      const { module, errors } = parseSync(name, source);
      assert.deepEqual(errors, []);
      for (const { moduleRequest } of [...module.staticImports, ...module.staticExports.flatMap(e => e.entries)]) {
        if (moduleRequest) visit(moduleRequest.value.replace(/^\.\/|^\/assets\//, ''));
      }
    }
    for (const [, name] of html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)) visit(name);
    for (const name of startup) visit(name);
    assert.ok(seen.size);
    assert.doesNotMatch([...seen].join(' '), /data-(?:opref|encyclopedia)-/);
    return seen;
  }
  // 广场入口在启动时还会动态加载 PlazaApp，不能只检查 HTML 里的 modulepreload。
  const plaza = [...chunks.keys()].filter(name => name.startsWith('PlazaApp-'));
  assert.equal(plaza.length, 1);
  const home = dependencies('index.html', plaza);
  const docs = dependencies('docs.html');
  assert.doesNotMatch([...docs].join(' '), /PlazaApp|plaza-|PlazaAuth|WebComp|WebLineup|PactEncyclopedia|ClientDownloadDialog|data-comps|guidePresentation/);
  for (const article of articles) {
    const matches = [...chunks].filter(([, text]) => text.includes(article.intro));
    assert.equal(matches.length, 1, article.slug);
    const [[name]] = matches;
    assert.ok(docs.has(name) && !home.has(name), name);
  }
  const headers = readFileSync(`${root}/_headers`, 'utf8');
  for (const path of ['/', '/index.html', '/docs.html', '/docs', '/docs/*']) {
    assert.ok(headers.includes(`${path}\n  Cache-Control: public, max-age=0, s-maxage=300, stale-while-revalidate=600`));
  }
  assert.ok(!readdirSync(root, { recursive: true, encoding: 'utf8' }).some(file => /\.mp4$/i.test(file)));
});
