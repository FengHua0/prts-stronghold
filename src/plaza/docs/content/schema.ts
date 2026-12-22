export interface Media {
  images?: { src: `/assets/docs/${string}.webp`; caption: string; width: number; height: number }[];
  videos?: { title: string; duration: string; part: string; url: `https://www.bilibili.com/video/${string}` }[];
}

export interface Question extends Media {
  id: string;
  title: string;
  scope: string;
  aliases: string[];
  answer: string;
  target: `/docs/${string}`;
  featured?: boolean;
}

export type PlatformKey = NonNullable<Article['start']>;

export interface GuideStep {
  title: string;
  action: string;
  expected: string;
  issue: string;
  target: Question['target'];
  images?: Media['images'];
}

export interface PlatformGuide {
  key: PlatformKey;
  label: string;
  checks: string[];
  steps: GuideStep[];
}

export interface Section extends Media {
  id: string;
  title: string;
  text?: string;
  steps?: string[];
  download?: true;
  guideSteps?: GuideStep[];
  platforms?: PlatformGuide[];
  entries?: [label: string, explanation: string][];
  note?: string;
  warning?: string;
  links?: [label: string, href: string][];
  questions?: Question[];
}

export interface Article {
  slug: string;
  title: string;
  short?: string;
  scope: string;
  intro: string;
  aliases: string[];
  start?: 'windows' | 'android' | 'lite' | 'web';
  sections: Section[];
  related: string[];
}

export interface Chapter {
  title: string;
  articles: Article[];
}
