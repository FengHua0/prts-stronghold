import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { parsePlazaRoute } from '../plazaRoute';
import type { Media } from './content/schema';
import { articles, buildIndex, bySlug, docPath, searchDocs } from './manual';

const parse = (path: string) => parsePlazaRoute(new URL(path, 'https://example.org'));
const ids = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

test('首页、文章、问答和私密入口使用同一套导航解析', () => {
  assert.deepEqual(parse('/docs/'), { view: 'docs', slug: '', anchor: '' });
  assert.deepEqual(parse('/docs/trouble?_r=1#shop'), { view: 'docs', slug: 'trouble', anchor: 'shop' });
  assert.deepEqual(parse('/docs/no-frame/#status'), { view: 'docs', slug: 'no-frame', anchor: 'status' });
  assert.equal(parse('/docs/a/b').view, 'home');
  assert.deepEqual(parse('/board?private=1'), { view: 'board', privateEntry: true });
  assert.deepEqual(parse('/board'), { view: 'board', privateEntry: false });
  assert.deepEqual(parse('/wiki?tab=bosses'), { view: 'wiki', tab: 'bosses' });
  assert.deepEqual(parse('/comp/%E0%A4'), { view: 'plaza' });
});

function checkMedia(item: Media) {
  for (const image of item.images ?? []) {
    assert.match(image.src, /^\/assets\/docs\/(?:[\w-]+\/)*[\w-]+\.webp$/);
    assert.ok(image.caption.trim() && image.width > 0 && image.height > 0);
    assert.ok(existsSync(`public${image.src}`), image.src);
  }
  for (const video of item.videos ?? []) {
    assert.match(video.url, /^https:\/\/www\.bilibili\.com\/video\/(?:BV[\da-zA-Z]+|av\d+)\/?(?:\?p=[1-9]\d*)?$/);
    assert.ok(video.title.trim() && video.part.trim() && video.duration.trim());
  }
}

test('文章和单问标识唯一，目录、关联文章、步骤与锚点均可达', () => {
  const paths = new Set<string>();
  const refs = ['/docs/choose#compare', '/docs/trouble', '/docs/support', '/docs/no-frame#status', '/docs/trouble#shop'];
  assert.equal(bySlug.size, articles.length);
  assert.ok(articles.length >= 20);
  let count = 0;
  for (const article of articles) {
    assert.match(article.slug, ids);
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
  for (const href of refs) assert.ok(paths.has(href), `失效链接：${href}`);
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

test('构建后的首页不预载手册或大词典，正文只在手册分包内，禁止本地 MP4', () => {
  const root = 'dist-plaza';
  const html = readFileSync(`${root}/index.html`, 'utf8');
  const assets = readdirSync(`${root}/assets`);
  const docs = assets.filter(name => /^PlazaDocsView-.*\.js$/.test(name));
  assert.equal(docs.length, 1, '先运行 npm run build:plaza');
  assert.doesNotMatch(html, /(?:PlazaDocsView|data-encyclopedia|data-opref)-/);
  const chunks = assets.filter(name => name.endsWith('.js'));
  const body = articles.find(article => article.slug === 'no-frame')!.intro;
  assert.deepEqual(chunks.filter(name => readFileSync(`${root}/assets/${name}`, 'utf8').includes(body)), docs);
  assert.ok(!readdirSync(root, { recursive: true, encoding: 'utf8' }).some(file => /\.mp4$/i.test(file)));
});
