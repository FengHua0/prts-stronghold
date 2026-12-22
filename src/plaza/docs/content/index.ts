import { features } from './features';
import { questions } from './questions';
import type { Chapter } from './schema';
import { start } from './start';
import { support } from './support';
import { troubleshooting } from './troubleshooting';

export const chapters: Chapter[] = [
  { title: '快速开始', articles: start },
  { title: '功能手册', articles: features },
  { title: '常见问答', articles: [questions, ...troubleshooting] },
  { title: '更新与反馈', articles: support },
];
