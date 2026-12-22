import { chapters } from './content';
import type { Article, Media } from './content/schema';

export const articles = chapters.flatMap(chapter => chapter.articles);
export const bySlug = new Map(articles.map(article => [article.slug, article]));

export function docPath(article: Article, id?: string) {
  return `/docs/${article.slug}${id ? '#' + id : ''}`;
}

function mediaText(media: Media) {
  return [
    ...media.images?.map(image => image.caption) ?? [],
    ...media.videos?.flatMap(video => [video.title, video.part]) ?? [],
  ];
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s，。、,：:「」？?]/g, '');

function result(article: Article, id: string, title: string, aliases: string[], body: (string | undefined)[]) {
  return {
    href: docPath(article, id), title, parent: id ? article.title : article.scope,
    name: normalize(title), aliases: aliases.map(normalize), text: normalize(body.join(' ')),
  };
}

export function buildIndex(source: Article[]) {
  return source.flatMap(article => [
    result(article, '', article.title, article.aliases, [article.scope, article.intro]),
    ...article.sections.flatMap(section => [
      result(article, section.id, section.title, [], [
        section.text, section.note, section.warning, ...section.steps ?? [],
        ...section.entries?.flat() ?? [], ...section.links?.map(([label]) => label) ?? [], ...mediaText(section),
      ]),
      ...section.questions?.map(q => result(article, q.id, q.title, q.aliases, [q.scope, q.answer, ...mediaText(q)])) ?? [],
    ]),
  ]);
}

const index = buildIndex(articles);

export function searchDocs(input: string, records = index) {
  const query = normalize(input);
  if (!query) return [];
  const score = (item: typeof index[number]) => {
    if (item.name === query || item.aliases.includes(query)) return 4;
    if (item.name.includes(query)) return 3;
    if (item.aliases.some(alias => alias.includes(query))) return 2;
    return item.text.includes(query) ? 1 : 0;
  };
  return records.map(item => ({ ...item, score: score(item) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score);
}
