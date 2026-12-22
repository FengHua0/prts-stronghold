import { chapters } from './content';
import type { Article, GuideStep, Media, PlatformKey } from './content/schema';

export const articles = chapters.flatMap(chapter => chapter.articles);
export const bySlug = new Map(articles.map(article => [article.slug, article]));

export function docPath(article: Article, id?: string, platform?: PlatformKey) {
  return `/docs/${article.slug}${platform ? '?platform=' + platform : ''}${id ? '#' + id : ''}`;
}

export function siteHref(href: string, standalone: boolean) {
  return standalone && href.startsWith('/') && !/^\/docs(?:[/?#]|$)/.test(href)
    ? `https://plaza.prts325.top${href}` : href;
}

export function startPath(article: Article) {
  const choose = bySlug.get('choose')!;
  const first = choose.sections.find(s => s.platforms?.some(p => p.key === article.start));
  return first ? docPath(choose, first.id, article.start) : docPath(article);
}

function mediaText(media: Media) {
  return [
    ...media.images?.map(image => image.caption) ?? [],
    ...media.videos?.flatMap(video => [video.title, video.part]) ?? [],
  ];
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s，。、,：:「」？?]/g, '');

function stepText(step: GuideStep) {
  return [step.title, step.action, step.expected, step.issue, ...mediaText(step)];
}

function result(article: Article, id: string, title: string, aliases: string[], body: (string | undefined)[],
  platform?: PlatformKey, faq = false) {
  return {
    href: docPath(article, id, platform), title, parent: id ? article.title : article.scope, faq,
    name: normalize(title), aliases: aliases.map(normalize), text: normalize(body.join(' ')),
  };
}

export function buildIndex(source: Article[]) {
  return source.flatMap(article => [
    result(article, '', article.title, article.aliases, [article.short, article.scope, article.intro]),
    ...article.sections.flatMap(section => [
      result(article, section.id, section.title, section.entries?.map(([label]) => label) ?? [], [
        section.text, section.note, section.warning, ...section.steps ?? [],
        ...section.guideSteps?.flatMap(stepText) ?? [], section.download ? '下载客户端' : '',
        ...section.entries?.flat() ?? [], ...section.links?.map(([label]) => label) ?? [], ...mediaText(section),
      ]),
      ...section.platforms?.map(p => result(article, section.id, `${section.title} · ${p.label}`, [p.label, p.key],
        [...p.checks, ...p.steps.flatMap(stepText)], p.key)) ?? [],
      ...section.questions?.map(q => result(article, q.id, q.title, q.aliases, [q.scope, q.answer, ...mediaText(q)], undefined, true)) ?? [],
    ]),
  ]);
}

const index = buildIndex(articles);

export function searchDocs(input: string, records = index) {
  const query = normalize(input);
  if (!query) return [];
  const score = (item: typeof index[number]) => {
    if (item.name === query || item.aliases.includes(query)) return item.faq ? 5 : 4;
    if (item.name.includes(query)) return 3;
    if (item.aliases.some(alias => alias.includes(query))) return 2;
    return item.text.includes(query) ? 1 : 0;
  };
  return records.map(item => ({ ...item, score: score(item) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score);
}
