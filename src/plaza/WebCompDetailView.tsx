// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Heart,
  Layers,
  Map as MapIcon,
  ShieldAlert,
  Sparkles,
  Star,
  Wrench,
  X,
} from 'lucide-react';
import type { MetaCompGuide } from '../data/strongholdData';
import { resolveCompSequence, type SeasonCatalog } from '../data/seasonCatalog';
import {
  evaluateCompUnderBans,
  getRecommendedPaceForRound,
  normalizeBanOperatorName,
  type BanPickState,
} from '../utils/tacticalLogic';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { equipmentNames, isCorrection, mentionedOperators, type GuideOperator } from '../mobile/guideContent';
import { GENERIC_LOADOUT_FALLBACK, loadoutSummary, summarizeBlockedReasons } from '../components/guidePresentation';
import { ESCAPE_PRIORITY, hasBlockingEscapeLayer, useEscapeLayer } from '../shared/escapeStack';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { OperatorDetails } from '../components/OperatorDetails';
import { TacticalOperatorCard } from '../components/TacticalOperatorCard';
import { StrategyBadge } from '../components/StrategyBadge';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { PlanAPortrait } from '../components/PlanACardParts';
import { DerivedText } from '../components/DerivedText';
import { CompCommentsPanel } from '../components/CompCommentsPanel';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { EquipIcon } from '../desktop/EquipIcon';
import {
  buildInfographicFilename,
  downloadPngBlob,
  renderLineupInfographic,
  type RenderedInfographicResult,
} from '../desktop/lineupInfographic';
import { useResolvedLineupImage } from '../desktop/lineupImageStore';
import { metaCompGuideToWorkshopLineup, type WorkshopFormation } from '../desktop/lineupWorkshopModel';
import { getConfiguredWorkshopMaps, WorkshopMapPreview } from '../desktop/WorkshopMapPreview';
import type { PlazaSession } from '../shared/plazaApi';
import { advanceMediaElementFallback } from '../shared/prtsEndpoints';
import { extractCompFeaturedEquips, extractCovenantDisplayName, isOfficialPlazaComp } from './WebCompCard';

function EquipmentText({ text }: { text: string }) {
  const pattern = new RegExp(
    `(${equipmentNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'g',
  );
  return (
    <>
      {text.split(pattern).map((part, index) =>
        equipmentNames.includes(part) ? <mark key={index}>{part}</mark> : part,
      )}
    </>
  );
}

function normalizeOpKey(name: string): string {
  const resolved = resolveOperatorAvatars(name);
  return resolved[0]?.cleanName || name.replace(/["“”'‘’「」『』]/g, '').trim();
}

function stripMarkdownBold(text: string): string {
  if (!text || !text.includes('**')) return text;
  return text.replace(/\*\*([^*\n]+?)\*\*/g, '$1').replace(/\*\*/g, '');
}

const CN_TIER_NUM = ['', '一', '二', '三', '四', '五', '六'];
const CN_COUNT_PATTERNS: Record<number, string> = {
  2: '(?:双|两|二|2)',
  3: '(?:三|3)',
  4: '(?:四|4)',
  5: '(?:五|5)',
  6: '(?:六|6)',
};

function normalizeTipTextKey(text: string): string {
  return text
    .replace(/\s+/g, '')
    .replace(/[：:]/g, ':')
    .replace(/[；;]/g, ';')
    .replace(/[，,]/g, ',')
    .replace(/[。．.]+$/g, '')
    .toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function segmentMentionsOp(segment: string, opName: string, opKey: string): boolean {
  if (!segment) return false;
  if (segment.includes(opName)) return true;
  if (opKey && segment.includes(opKey)) return true;
  const mentioned = mentionedOperators(segment);
  return mentioned.some(name => name === opName || (Boolean(opKey) && normalizeOpKey(name) === opKey));
}

function segmentCoversEquips(segment: string, equipCounts: Map<string, number>): boolean {
  const cleanSeg = segment.replace(/[【】[\]（）()「」『』\s]/g, '');
  for (const [eq, needed] of equipCounts) {
    const cleanEq = eq.replace(/[【】[\]（）()「」『』\s]/g, '');
    if (!cleanEq) continue;
    const hits = countOccurrences(cleanSeg, cleanEq);
    if (hits >= needed) continue;
    if (needed > 1 && hits >= 1) {
      const cntPat = CN_COUNT_PATTERNS[needed] ?? String(needed);
      const escEq = escapeRegExp(cleanEq);
      const multiRe = new RegExp(`(?:${cntPat}[件把个张套]?${escEq}|${escEq}[×xX\\*]${needed})`);
      if (multiRe.test(cleanSeg)) continue;
    }
    return false;
  }
  return true;
}

function extractOperatorSegments(summaryBody: string, knownOps: readonly { name: string; key: string }[]): Map<string, string> {
  const result = new Map<string, string>();
  const majorClauses = summaryBody.split(/[；;。\n]+/).map(s => s.trim()).filter(Boolean);
  for (const clause of majorClauses) {
    const matchedInClause = knownOps.filter(op => segmentMentionsOp(clause, op.name, op.key));
    if (matchedInClause.length <= 1) {
      for (const op of matchedInClause) {
        const prev = result.get(op.key) ?? '';
        result.set(op.key, prev ? `${prev}；${clause}` : clause);
      }
      continue;
    }
    const subClauses = clause.split(/[，,、]+/).map(s => s.trim()).filter(Boolean);
    let activeOpKey = '';
    for (const sub of subClauses) {
      const matchedInSub = knownOps.filter(op => segmentMentionsOp(sub, op.name, op.key));
      if (matchedInSub.length === 1) {
        activeOpKey = matchedInSub[0].key;
        const prev = result.get(activeOpKey) ?? '';
        result.set(activeOpKey, prev ? `${prev}、${sub}` : sub);
      } else if (matchedInSub.length > 1) {
        activeOpKey = '';
        for (const op of matchedInSub) {
          const prev = result.get(op.key) ?? '';
          result.set(op.key, prev ? `${prev}、${sub}` : sub);
        }
      } else if (activeOpKey) {
        const prev = result.get(activeOpKey) ?? '';
        result.set(activeOpKey, prev ? `${prev}、${sub}` : sub);
      }
    }
  }
  return result;
}

function deduplicateEquipmentTips(
  rawTips: readonly string[],
  phaseNames: readonly string[],
  knownStageOpNames: readonly string[],
  alreadyShownSummaries: readonly string[],
): string[] {
  const cleanedLines: string[] = [];
  const seenExact = new Set<string>(
    alreadyShownSummaries.map(s => normalizeTipTextKey(s)).filter(Boolean),
  );
  for (const raw of rawTips) {
    const line = stripMarkdownBold(raw).trim();
    if (!line) continue;
    const key = normalizeTipTextKey(line);
    if (seenExact.has(key)) continue;
    seenExact.add(key);
    cleanedLines.push(line);
  }

  const sortedPhaseNames = [...new Set(phaseNames.map(p => p.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);

  interface ParsedTip {
    line: string;
    kind: 'per-op' | 'stage-summary' | 'general';
    stage?: string;
    opName?: string;
    opKey?: string;
    equipCounts?: Map<string, number>;
    summaryBody?: string;
  }

  const parsed: ParsedTip[] = cleanedLines.map(line => {
    for (const phase of sortedPhaseNames) {
      const perOpRe = new RegExp(`^${escapeRegExp(phase)}\\s*·\\s*([^：:]+?)\\s*[：:]\\s*(.+)$`);
      const mPerOp = perOpRe.exec(line);
      if (mPerOp) {
        const opName = mPerOp[1].trim();
        const equipsStr = mPerOp[2].trim();
        if (opName && equipsStr && !/[；;。]/.test(opName) && !/[；;。：:]/.test(equipsStr)) {
          const equipCounts = new Map<string, number>();
          for (const tok of equipsStr.split(/[、,，+＋/／]+/).map(s => s.trim()).filter(Boolean)) {
            equipCounts.set(tok, (equipCounts.get(tok) ?? 0) + 1);
          }
          if (equipCounts.size > 0) {
            return {
              line,
              kind: 'per-op',
              stage: phase,
              opName,
              opKey: normalizeOpKey(opName) || opName,
              equipCounts,
            };
          }
        }
      }
      const summaryRe = new RegExp(`^(?:【${escapeRegExp(phase)}】|\\[${escapeRegExp(phase)}\\]|${escapeRegExp(phase)})\\s*[：:]\\s*(.+)$`);
      const mSummary = summaryRe.exec(line);
      if (mSummary) {
        return {
          line,
          kind: 'stage-summary',
          stage: phase,
          summaryBody: mSummary[1].trim(),
        };
      }
    }

    const fallbackPerOp = /^(.+?)\s+·\s+([^：:]+?)\s*[：:]\s*(.+)$/.exec(line);
    if (fallbackPerOp) {
      const stage = fallbackPerOp[1].trim();
      const opName = fallbackPerOp[2].trim();
      const equipsStr = fallbackPerOp[3].trim();
      if (stage && opName && equipsStr && !/[；;。]/.test(opName) && !/[；;。：:]/.test(equipsStr)) {
        const equipCounts = new Map<string, number>();
        for (const tok of equipsStr.split(/[、,，+＋/／]+/).map(s => s.trim()).filter(Boolean)) {
          equipCounts.set(tok, (equipCounts.get(tok) ?? 0) + 1);
        }
        if (equipCounts.size > 0) {
          return {
            line,
            kind: 'per-op',
            stage,
            opName,
            opKey: normalizeOpKey(opName) || opName,
            equipCounts,
          };
        }
      }
    }

    return { line, kind: 'general', summaryBody: line };
  });

  const stageSummaryBodies = new Map<string, string[]>();
  const generalSummaryBodies: string[] = [];
  const perOpDistinctEquipByOp = new Map<string, Set<string>>();
  const knownOpsMap = new Map<string, { name: string; key: string }>();

  for (const name of knownStageOpNames) {
    const clean = name.trim();
    if (!clean) continue;
    const key = normalizeOpKey(clean) || clean;
    if (!knownOpsMap.has(key)) knownOpsMap.set(key, { name: clean, key });
  }
  for (const item of parsed) {
    if (item.kind === 'per-op' && item.opName && item.opKey && item.equipCounts) {
      if (!knownOpsMap.has(item.opKey)) knownOpsMap.set(item.opKey, { name: item.opName, key: item.opKey });
      const sig = [...item.equipCounts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}*${v}`).join('|');
      const set = perOpDistinctEquipByOp.get(item.opKey) ?? new Set<string>();
      set.add(sig);
      perOpDistinctEquipByOp.set(item.opKey, set);
    } else if (item.kind === 'stage-summary' && item.stage && item.summaryBody) {
      const list = stageSummaryBodies.get(item.stage) ?? [];
      list.push(item.summaryBody);
      stageSummaryBodies.set(item.stage, list);
    } else if (item.kind === 'general' && item.summaryBody) {
      generalSummaryBodies.push(item.summaryBody);
    }
  }

  const knownOps = [...knownOpsMap.values()];
  const stageOpSegments = new Map<string, Map<string, string>>();
  for (const [stage, bodies] of stageSummaryBodies) {
    stageOpSegments.set(stage, extractOperatorSegments(bodies.join('；'), knownOps));
  }
  const generalOpSegments = generalSummaryBodies.length > 0
    ? extractOperatorSegments(generalSummaryBodies.join('；'), knownOps)
    : new Map<string, string>();

  return parsed
    .filter(item => {
      if (item.kind !== 'per-op' || !item.stage || !item.opKey || !item.equipCounts) return true;
      const sameStageSeg = stageOpSegments.get(item.stage)?.get(item.opKey);
      if (sameStageSeg && segmentCoversEquips(sameStageSeg, item.equipCounts)) {
        return false;
      }
      if ((perOpDistinctEquipByOp.get(item.opKey)?.size ?? 0) <= 1) {
        const generalSeg = generalOpSegments.get(item.opKey);
        if (generalSeg && segmentCoversEquips(generalSeg, item.equipCounts)) {
          return false;
        }
      }
      return true;
    })
    .map(item => item.line);
}

interface RoundTimelineRow {
  round: number;
  tier: number;
  displayText: string;
  fullText: string;
}

function splitDerivedPrefix(text: string): { derived: boolean; body: string } {
  const m = /^【推导】\s*/.exec(text);
  return m ? { derived: true, body: text.slice(m[0].length).trim() } : { derived: false, body: text.trim() };
}

function stripLeadingRoundOrPhase(body: string, round: number, phaseName: string): string {
  let out = body.trim();
  const roundPrefixRe = new RegExp(`^(?:R0?${round}|第?${round}回合)(?:\\s*[：:·\\-—|｜]\\s*|\\s+)`, 'i');
  const m1 = roundPrefixRe.exec(out);
  if (m1 && out.length - m1[0].length >= 4) {
    out = out.slice(m1[0].length).trim();
  }
  if (phaseName && phaseName.length >= 2) {
    const escapedPhase = phaseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const phaseRe = new RegExp(`^${escapedPhase}(?:\\s*[：:·\\-—|｜]\\s*|\\s+)`);
    const m2 = phaseRe.exec(out);
    if (m2 && out.length - m2[0].length >= 4) {
      out = out.slice(m2[0].length).trim();
    }
  }
  return out;
}

function stripSharedClausePrefix(text: string, peers: readonly string[]): string {
  if (!text || peers.length === 0) return text;
  let bestCut = 0;
  for (const peer of peers) {
    if (!peer || peer === text) continue;
    let common = 0;
    const limit = Math.min(text.length, peer.length);
    while (common < limit && text[common] === peer[common]) common++;
    if (common < 3) continue;
    const slice = text.slice(0, common);
    const strongDelim = /^(.{2,}?[：:·|｜]\s*)/.exec(slice);
    const softDelim = common >= 5 ? /^(.{4,}?[；;。，,\s]+)/.exec(slice) : null;
    const cut = Math.max(strongDelim?.[1].length ?? 0, softDelim?.[1].length ?? 0);
    if (cut > bestCut && text.length - cut >= 4) {
      bestCut = cut;
    }
  }
  return bestCut > 0 ? text.slice(bestCut).trim() : text;
}

function extractRoundSpecificClause(clauses: readonly string[], round: number): string | null {
  const exactRe = new RegExp(`(?:^|[^\\d~～\\-])(?:R0?${round}|第?${round}回合)(?!\\d|[~～\\-]\\d)`, 'i');
  const rangeStartRe = new RegExp(`(?:^|[^\\d])(?:R0?${round}|${round})[~～\\-]\\d`, 'i');
  for (const clause of clauses) {
    if (exactRe.test(clause)) return clause;
  }
  for (const clause of clauses) {
    if (rangeStartRe.test(clause)) return clause;
  }
  return null;
}

function mentionsOtherRound(text: string, round: number): boolean {
  const matches = text.matchAll(/(?:R0?(\d{1,2})|第?(\d{1,2})回合)/gi);
  for (const m of matches) {
    const num = Number(m[1] || m[2]);
    if (num >= 1 && num <= 15 && num !== round) return true;
  }
  return false;
}

function buildRoundTimelineRows(comp: MetaCompGuide): RoundTimelineRow[] {
  const rawEntries = Array.from({ length: 15 }, (_, idx) => {
    const round = idx + 1;
    const rPace = getRecommendedPaceForRound(comp, round);
    const fullText = stripMarkdownBold(rPace.currentAction || rPace.activePhaseName || '').trim();
    const { derived, body } = splitDerivedPrefix(fullText);
    const cleaned = stripLeadingRoundOrPhase(body || rPace.activePhaseName || '', round, rPace.activePhaseName);
    return {
      round,
      tier: rPace.recommendedTier,
      phaseName: rPace.activePhaseName,
      fullText,
      derived,
      cleaned,
    };
  });

  const phaseByName = new Map(comp.phases.map(p => [p.phaseName, p]));
  const phaseGroups = new Map<string, typeof rawEntries>();
  for (const entry of rawEntries) {
    const list = phaseGroups.get(entry.phaseName) ?? [];
    list.push(entry);
    phaseGroups.set(entry.phaseName, list);
  }

  const usedSummaryByPhase = new Map<string, Set<string>>();

  return rawEntries.map((entry, idx) => {
    const group = phaseGroups.get(entry.phaseName) ?? [entry];
    const distinctInGroup = [...new Set(group.map(g => g.cleaned).filter(Boolean))];
    const prev = idx > 0 ? rawEntries[idx - 1] : null;
    const isTierUp = prev !== null && entry.tier > prev.tier;
    const phase = phaseByName.get(entry.phaseName);
    let summary = entry.cleaned;

    if (distinctInGroup.length > 1) {
      summary = stripSharedClausePrefix(summary, distinctInGroup);
      summary = stripLeadingRoundOrPhase(summary, entry.round, entry.phaseName);
    } else if (group.length > 1) {
      const rawClauses: string[] = [];
      for (const line of phase?.keyActions ?? []) {
        const cleanLine = stripMarkdownBold(line).replace(/^【推导】\s*/, '').trim();
        if (!cleanLine) continue;
        for (const seg of cleanLine.split(/[。；;\n]+/)) {
          const t = seg.trim();
          if (t) rawClauses.push(t);
          for (const sub of t.split(/[，,]+/)) {
            const st = sub.trim();
            if (st && st !== t) rawClauses.push(st);
          }
        }
      }
      for (const seg of entry.cleaned.split(/[。；;\n]+/)) {
        const t = seg.trim();
        if (t && !rawClauses.includes(t)) rawClauses.push(t);
      }

      const used = usedSummaryByPhase.get(entry.phaseName) ?? new Set<string>();
      usedSummaryByPhase.set(entry.phaseName, used);

      const roundClause = extractRoundSpecificClause(rawClauses, entry.round);
      const isFirstInGroup = group[0].round === entry.round;

      if (roundClause && (!isFirstInGroup || roundClause.length < entry.cleaned.length)) {
        summary = stripLeadingRoundOrPhase(roundClause, entry.round, entry.phaseName);
      } else if (isFirstInGroup) {
        summary = entry.cleaned.split(/[。；;\n]/)[0]?.trim() || entry.cleaned;
      } else if (isTierUp) {
        const tierPat = new RegExp(`(?:升|上|拉|进|到|点)?(?:${entry.tier}|${CN_TIER_NUM[entry.tier] ?? ''})本`);
        const tierClause = rawClauses.find(c => tierPat.test(c) && !used.has(c) && !mentionsOtherRound(c, entry.round));
        if (tierClause) {
          summary = tierClause;
        } else {
          const extraLine = (phase?.keyActions ?? [])
            .map(l => stripMarkdownBold(l).replace(/^【推导】\s*/, '').trim())
            .find(l => l && l !== entry.cleaned && !used.has(l) && !mentionsOtherRound(l, entry.round));
          summary = extraLine
            ? `升${entry.tier}本 · ${extraLine}`
            : `升${entry.tier}本 · ${phase?.covenantTarget || entry.phaseName || summary}`;
        }
      } else {
        const extraAction = (phase?.keyActions ?? [])
          .map(l => stripMarkdownBold(l).replace(/^【推导】\s*/, '').trim())
          .find(l => l && l !== entry.cleaned && !used.has(l) && !mentionsOtherRound(l, entry.round));
        if (extraAction) {
          summary = extraAction;
        } else {
          const extraClause = entry.cleaned
            .split(/[。；;，,]+/)
            .map(s => s.trim())
            .find(s => s.length >= 4 && !used.has(s) && !mentionsOtherRound(s, entry.round));
          if (extraClause && extraClause !== entry.cleaned) {
            summary = extraClause;
          } else if (group[group.length - 1].round === entry.round && phase?.covenantTarget && !used.has(`阶段目标：${phase.covenantTarget}`)) {
            summary = `阶段目标：${phase.covenantTarget}`;
          } else {
            summary = `延续「${entry.phaseName || `${entry.tier}本`}」运营节奏`;
          }
        }
      }
      used.add(summary);
      const leadPiece = summary.split(/[，,]+/)[0]?.trim();
      if (leadPiece) used.add(leadPiece);
    }

    const displayText = entry.derived ? `【推导】${summary}` : summary;
    return {
      round: entry.round,
      tier: entry.tier,
      displayText,
      fullText: entry.fullText || summary,
    };
  });
}

export interface WebCompDetailViewProps {
  comp: MetaCompGuide;
  bans: BanPickState;
  catalog: SeasonCatalog;
  round: number;
  onRound(round: number): void;
  onBack(): void;
  onOpenImage(url: string, title: string): void;
  customMapPositions?: Record<string, WorkshopFormation[]>;
  onCopyShareCode(): void;
  onCloneToWorkshop?: () => void;
  onEditWorkshop?: () => void;
  isDesktopViewport: boolean;
  isFavorite: boolean;
  onToggleFavorite(): void;
  isLiked: boolean;
  onToggleLike(): void;
  plazaSession: PlazaSession | null;
  onRequireAuth(hint?: string): void;
  onCommentCountChange(compId: string, count: number): void;
}

export function WebCompDetailView({
  comp,
  bans,
  catalog,
  round,
  onRound,
  onBack,
  onOpenImage,
  customMapPositions,
  onCopyShareCode,
  onCloneToWorkshop,
  onEditWorkshop,
  isDesktopViewport,
  isFavorite,
  onToggleFavorite,
  isLiked,
  onToggleLike,
  plazaSession,
  onRequireAuth,
  onCommentCountChange,
}: WebCompDetailViewProps) {
  const [stageMode, setStageMode] = useState<'overview' | 'focus'>('overview');
  const [focusStageIdx, setFocusStageIdx] = useState(0);
  const [operatorDialog, setOperatorDialog] = useState<GuideOperator | null>(null);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [generatedInfo, setGeneratedInfo] = useState<RenderedInfographicResult | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [genError, setGenError] = useState('');

  const pace = getRecommendedPaceForRound(comp, round);
  const autoStageIdx = Math.max(0, comp.phases.findIndex(p => p.phaseName === pace.activePhaseName));
  const evaluation = useMemo(() => evaluateCompUnderBans(comp, bans), [bans, comp]);
  const configuredMaps = useMemo(() => getConfiguredWorkshopMaps(customMapPositions, catalog), [catalog, customMapPositions]);
  const resolvedStoredImage = useResolvedLineupImage(comp.imageUrl);
  const effectiveInfographicUrl = resolvedStoredImage || generatedInfo?.previewDataUrl || '';

  const bannedOpNormSet = useMemo(() => {
    const set = new Set<string>();
    for (const op of bans.bannedOperators) {
      const n1 = normalizeBanOperatorName(op);
      if (n1) set.add(n1);
      const n2 = normalizeOpKey(op);
      if (n2) set.add(n2);
    }
    return set;
  }, [bans.bannedOperators]);

  const isGuideOpBanned = useCallback((rawName: string): boolean => {
    if (bannedOpNormSet.size === 0) return false;
    const parts = rawName.split(/[/／]/).map(s => s.trim()).filter(Boolean);
    if (parts.length === 0) return false;
    return parts.every(part => {
      const k1 = normalizeBanOperatorName(part);
      const k2 = normalizeOpKey(part);
      return (Boolean(k1) && bannedOpNormSet.has(k1)) || (Boolean(k2) && bannedOpNormSet.has(k2));
    });
  }, [bannedOpNormSet]);

  const unitTiers = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of comp.phases) {
      for (const op of p.fieldOperators) {
        if (op.tier) map.set(op.name, op.tier);
      }
    }
    return map;
  }, [comp.phases]);

  const featuredEquips = useMemo(() => extractCompFeaturedEquips(comp, catalog.equips, 6), [catalog.equips, comp]);
  const leadOpName = comp.coverOps?.[0]
    || comp.phases.at(-1)?.fieldOperators[0]?.name
    || comp.phases[0]?.fieldOperators[0]?.name
    || '';

  const prepWarnings = useMemo(() => {
    const candidates = [
      comp.strategistTip,
      ...comp.equipmentTips,
      ...comp.phases.flatMap(p => p.keyActions),
    ];
    const hits = candidates.filter(
      line => line && (isCorrection(line) || /卸模组|下掉模组|拆模组|进图前|带[123]技能|切[123]技能/.test(line)),
    );
    return [...new Set(hits)].slice(0, 3);
  }, [comp]);

  const parsedCovs = useMemo(
    () => comp.covenants.map(raw => ({ raw, ...extractCovenantDisplayName(raw) })),
    [comp.covenants],
  );

  const coreOpKeys = useMemo(() => {
    const set = new Set<string>();
    for (const op of comp.coverOps ?? []) set.add(normalizeOpKey(op));
    for (const op of comp.banPolicy?.criticalOperators ?? []) set.add(normalizeOpKey(op));
    return set;
  }, [comp.banPolicy?.criticalOperators, comp.coverOps]);

  const focusedOps = mentionedOperators(pace.currentAction || comp.strategistTip);

  const hasActiveBans = bans.bannedCovenants.length > 0 || bans.bannedOperators.length > 0;
  const hasBannedOpInComp = useMemo(
    () =>
      bannedOpNormSet.size > 0
      && comp.phases.some(
        p => p.fieldOperators.some(op => isGuideOpBanned(op.name))
          || p.benchOperators.some(op => isGuideOpBanned(op.name)),
      ),
    [bannedOpNormSet.size, comp.phases, isGuideOpBanned],
  );
  const hasBannedCovInComp = useMemo(
    () => parsedCovs.some(cov => bans.bannedCovenants.some(name => cov.raw.includes(name))),
    [bans.bannedCovenants, parsedCovs],
  );
  const showBanAlert = evaluation.blockedReasons.length > 0 || (
    hasActiveBans && (
      evaluation.status !== 'optimal'
      || evaluation.score < 100
      || hasBannedOpInComp
      || hasBannedCovInComp
      || evaluation.pivotAdvice.startsWith('按需副盟约')
      || evaluation.pivotAdvice.startsWith('先切「本局禁用干员」')
    )
  );
  const banSummaryText = summarizeBlockedReasons(
    evaluation.blockedReasons,
    hasBannedOpInComp || hasBannedCovInComp
      ? '本局禁选命中了该阵容部分组件，请留意下方的替换策略。'
      : '核心组件未受直接影响，但仍请核对对策建议。',
  );
  const fullBlockedReasonsText = evaluation.blockedReasons.join('；');
  const currentRoundActionText = stripMarkdownBold(pace.currentAction || comp.strategistTip || pace.activePhaseName);
  const timelineRows = useMemo(() => buildRoundTimelineRows(comp), [comp]);
  const rawLoadout = stripMarkdownBold(loadoutSummary(comp)).trim();
  const cleanHighlight = stripMarkdownBold(comp.coreHighlight || '').trim();
  const hasSubstantialGuideBody = Boolean(cleanHighlight) || comp.equipmentTips.some(t => t.trim().length > 0);
  const showLoadoutLine = Boolean(rawLoadout) && !(rawLoadout === GENERIC_LOADOUT_FALLBACK && hasSubstantialGuideBody);
  const showHighlightLine = Boolean(cleanHighlight) && (!showLoadoutLine || cleanHighlight !== rawLoadout);
  const dedupedEquipmentTips = useMemo(() => {
    const phaseNames = comp.phases.map(p => p.phaseName);
    const stageOpNames = comp.phases.flatMap(p => [
      ...p.fieldOperators.map(op => op.name),
      ...p.benchOperators.map(op => op.name),
    ]);
    const shownHeaders = [
      ...(showLoadoutLine ? [rawLoadout] : []),
      ...(showHighlightLine ? [cleanHighlight] : []),
    ];
    return deduplicateEquipmentTips(comp.equipmentTips, phaseNames, stageOpNames, shownHeaders);
  }, [cleanHighlight, comp.equipmentTips, comp.phases, rawLoadout, showHighlightLine, showLoadoutLine]);

  const isLocalOnly = comp.sourceKind === 'custom' && !comp.cloudCompId;
  const isOfficialPlaza = comp.sourceKind === 'plaza' && isOfficialPlazaComp(comp);
  const seq = resolveCompSequence(comp.seasonId);

  useEffect(() => {
    setStageMode('overview');
    setFocusStageIdx(0);
    setOperatorDialog(null);
    setMobileSheetOpen(false);
    setGeneratedInfo(null);
    setGenError('');
  }, [comp.id]);

  // Unified Escape / Mouse4 dismissal stack (sheet closes before detail exits back to plaza)
  useEscapeLayer(mobileSheetOpen, ESCAPE_PRIORITY.POPOVER, () => setMobileSheetOpen(false));
  useEscapeLayer(true, ESCAPE_PRIORITY.GUIDE, onBack, { allowMouseBack: true });

  // Keyboard ArrowLeft / ArrowRight round stepping (ignoring form inputs & open dialogs)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target
        && (
          target.tagName === 'INPUT'
          || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT'
          || target.isContentEditable
        )
      ) {
        return;
      }
      if (operatorDialog || hasBlockingEscapeLayer(ESCAPE_PRIORITY.POPOVER)) return;
      e.preventDefault();
      if (e.key === 'ArrowLeft' && round > 1) onRound(round - 1);
      else if (e.key === 'ArrowRight' && round < 15) onRound(round + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onRound, operatorDialog, round]);

  useEffect(() => {
    if (stageMode === 'focus') {
      setFocusStageIdx(autoStageIdx);
    }
  }, [autoStageIdx, stageMode]);

  const handleGenerateInfographic = async () => {
    if (genBusy) return;
    setGenBusy(true);
    setGenError('');
    try {
      const rendered = await renderLineupInfographic(
        metaCompGuideToWorkshopLineup(comp, catalog, {
          targetSeasonId: comp.seasonId || (seq === 'seq0' ? 'seq0' : undefined),
        }),
      );
      setGeneratedInfo(rendered);
    } catch {
      setGenError('生成一图流失败，请稍后重试');
    } finally {
      setGenBusy(false);
    }
  };

  const phasesToRender = stageMode === 'overview'
    ? comp.phases.map((p, idx) => ({ phase: p, index: idx }))
    : [{ phase: comp.phases[focusStageIdx] ?? comp.phases[0], index: focusStageIdx }];

  return (
    <div className="wd-root">
      {/* Top Action Bar */}
      <div className="wd-topbar">
        <button type="button" className="d-button d-small" title="返回阵容广场 (Esc / 鼠标侧键)" onClick={onBack}>
          <ArrowLeft size={14} />
          <span>返回阵容广场</span>
        </button>

        <div className="wd-topbar-actions">
          {(comp.sourceKind !== 'custom' || comp.cloudCompId) && (
            <button
              type="button"
              className={`d-button d-small d-like-header-btn${isLiked ? ' is-liked' : ''}`}
              aria-pressed={isLiked}
              onClick={onToggleLike}
            >
              <Heart size={13} fill={isLiked ? 'currentColor' : 'none'} />
              <span>{comp.likeCount ?? 0}</span>
            </button>
          )}
          <button
            type="button"
            className={`d-button d-small d-fav-header-btn${isFavorite ? ' is-fav' : ''}`}
            aria-pressed={isFavorite}
            onClick={onToggleFavorite}
          >
            <Star size={13} fill={isFavorite ? 'currentColor' : 'none'} />
            <span>{isFavorite ? '已收藏' : '收藏'}</span>
          </button>
          <button
            type="button"
            className="d-button d-small"
            title="支持复制 13 字 PRTS# 短码（离线自动回退 PRTS1）"
            onClick={onCopyShareCode}
          >
            <Copy size={13} />
            <span>复制分享码</span>
          </button>
          {isDesktopViewport && (isLocalOnly && onEditWorkshop ? (
            <button type="button" className="d-button d-small d-primary" onClick={onEditWorkshop}>
              <Wrench size={13} />
              <span>编辑草稿并发布</span>
            </button>
          ) : onCloneToWorkshop ? (
            <button type="button" className="d-button d-small d-primary" onClick={onCloneToWorkshop}>
              <Wrench size={13} />
              <span>以此模板改阵</span>
            </button>
          ) : null)}
        </div>
      </div>

      {/* Ban Impact Alert (Top of Detail View) */}
      {showBanAlert && (
        <section
          className={`wd-ban-alert is-${evaluation.status}`}
          role="alert"
          aria-label="本局禁选影响评估"
        >
          <ShieldAlert size={17} className="wd-ban-alert-icon" aria-hidden="true" />
          <div className="wd-ban-alert-body">
            <div className="wd-ban-alert-head">
              <strong>本局禁选影响 · {evaluation.statusLabel}</strong>
              <span className="wd-ban-alert-summary">{banSummaryText}</span>
            </div>
            {fullBlockedReasonsText && fullBlockedReasonsText !== banSummaryText && (
              <p className="wd-ban-alert-detail">{fullBlockedReasonsText}</p>
            )}
            {evaluation.pivotAdvice && (
              <p className="wd-ban-pivot">
                <strong>对策建议：</strong>
                <span>{stripMarkdownBold(evaluation.pivotAdvice)}</span>
              </p>
            )}
          </div>
        </section>
      )}

      {/* Hero Header */}
      <header className="wd-hero">
        {leadOpName && (
          <PlanAPortrait
            name={leadOpName}
            wrapperClassName="wd-hero-art"
            imgClassName="wd-hero-img"
            fallbackClassName="wd-hero-fallback"
            loading="eager"
          />
        )}
        <div className="wd-hero-scrim" aria-hidden="true" />

        <div className="wd-hero-content">
          <div className="wd-hero-kicker">
            <span className={`wc-seq is-${seq}`}>{seq === 'seq1' ? '序列 I' : '序列 0'}</span>
            <span className={`wc-diff ${comp.difficulty === '新手轮椅' ? 'is-easy' : comp.difficulty === '高难上限' ? 'is-hard' : 'is-mid'}`}>
              {comp.difficulty}
            </span>
            <span className="wd-author-tag">
              {isOfficialPlaza
                ? 'PRTS 官方精选'
                : comp.authorNickname
                  ? `作者：@${comp.authorNickname}`
                  : 'PRTS 官方精选公式'}
            </span>
            <StrategyBadge text={comp.strategist} detailed={false} />
          </div>

          <h1 className="wd-title" title={comp.title}>{stripMarkdownBold(comp.title)}</h1>
          <p className="wd-subtitle">{stripMarkdownBold(comp.subtitle)}</p>
          {comp.strategistTip && comp.strategistTip !== comp.subtitle && (
            <p className="wd-strat-tip">策略家与定位提示：{stripMarkdownBold(comp.strategistTip)}</p>
          )}

          <div className="wd-hero-covs">
            {parsedCovs.map(cov => {
              const hit = bans.bannedCovenants.some(name => cov.raw.includes(name));
              return (
                <span
                  key={cov.raw}
                  className={`wd-cov-badge ${cov.isCore ? 'is-core' : 'is-sub'}${cov.isRequired ? ' is-req' : ''}${hit ? ' is-hit' : ''}`}
                  title={hit ? `${cov.raw}（本局已禁选）` : cov.raw}
                >
                  <CovenantEmblemSvg name={cov.name} size={15} />
                  {cov.count && <em>{cov.count}</em>}
                  <strong>{cov.name}</strong>
                  {cov.qual && <small>{cov.qual}</small>}
                </span>
              );
            })}
          </div>
        </div>
      </header>

      {/* Out-of-game prep & pitfall warning banner */}
      {prepWarnings.length > 0 && (
        <section className="wd-prep-warning" aria-label="局外准备与避坑提示">
          <div className="wd-prep-head">
            <AlertTriangle size={16} />
            <strong>局外准备 / 核心避坑提示（进图前先确认）</strong>
          </div>
          <ul>
            {prepWarnings.map((tip, i) => <li key={i}>{tip}</li>)}
          </ul>
        </section>
      )}

      {/* Responsive Two-Column Editorial Layout */}
      <div className="wd-body">
        {/* Left Main Column */}
        <div className="wd-main">
          {/* Stages Evolution */}
          <section className="wd-card d-panel" aria-label="阵容阶段演进">
            <div className="wd-sec-head">
              <div>
                <h2>阵容阶段演进（前期过渡 → 成型终场）</h2>
              </div>
              <div className="d-tabs" role="tablist" aria-label="阶段查看模式">
                <button
                  type="button"
                  aria-pressed={stageMode === 'overview'}
                  onClick={() => setStageMode('overview')}
                >
                  全阶段纵览 ({comp.phases.length})
                </button>
                <button
                  type="button"
                  aria-pressed={stageMode === 'focus'}
                  onClick={() => setStageMode('focus')}
                >
                  单阶段聚焦
                </button>
              </div>
            </div>

            {stageMode === 'focus' && (
              <div className="wd-stage-tabs">
                {comp.phases.map((p, idx) => (
                  <button
                    key={p.phaseName}
                    type="button"
                    aria-pressed={focusStageIdx === idx}
                    onClick={() => setFocusStageIdx(idx)}
                  >
                    <strong>{idx + 1} · {p.phaseName.replace(/^\d+\s*[·.、]\s*/, '')}</strong>
                    <small>{p.rounds} · {p.shopTier}</small>
                  </button>
                ))}
              </div>
            )}

            <div className="wd-stages-list">
              {phasesToRender.map(({ phase, index }) => {
                if (!phase) return null;
                const prevStageOps = index > 0
                  ? new Set(comp.phases[index - 1].fieldOperators.map(op => normalizeOpKey(op.name)))
                  : null;
                const isActiveRoundPhase = phase.phaseName === pace.activePhaseName;

                return (
                  <article
                    key={phase.phaseName}
                    className={`wd-stage-block${isActiveRoundPhase ? ' is-current-round' : ''}`}
                  >
                    <div className="wd-stage-head">
                      <div className="wd-stage-title-group">
                        <span className="wd-stage-index">阶段 0{index + 1}</span>
                        <h3>{phase.phaseName}</h3>
                        <span className="wd-stage-rounds">{phase.rounds}</span>
                        <span className="wd-stage-tier">{phase.shopTier}</span>
                        {isActiveRoundPhase && (
                          <span className="wd-stage-now">R{round} 所在阶段</span>
                        )}
                      </div>
                      <span className="wd-stage-cov">{phase.covenantTarget}</span>
                    </div>

                    <div className="wd-ops-grid d-field-ops">
                      {phase.fieldOperators.map((op, opIdx) => {
                        const key = normalizeOpKey(op.name);
                        const isNew = prevStageOps !== null && !prevStageOps.has(key);
                        const trimmedRole = op.role?.trim() ?? '';
                        const isCoreRole = trimmedRole === '核心';
                        const isCoreCarry = coreOpKeys.has(key) || isCoreRole;
                        const displayOp = isCoreCarry && (isCoreRole || trimmedRole === '上阵')
                          ? { ...op, role: '' }
                          : op;
                        return (
                          <div
                            key={`${op.name}-${opIdx}`}
                            className="wd-op-slot"
                            data-has-badges={(isNew || isCoreCarry) ? 'true' : undefined}
                          >
                            {(isNew || isCoreCarry) && (
                              <div className="wd-op-badges">
                                {isCoreCarry && <span className="wd-badge-core">核心</span>}
                                {isNew && <span className="wd-badge-new">新上阵</span>}
                              </div>
                            )}
                            <TacticalOperatorCard
                              compId={comp.id}
                              operator={displayOp}
                              className="wd-op-card"
                              eager={opIdx < 8}
                              focused={focusedOps.some(name => op.name.includes(name))}
                              isBanned={isGuideOpBanned(op.name)}
                              onClick={() => setOperatorDialog(op)}
                            />
                          </div>
                        );
                      })}
                    </div>

                    {phase.benchOperators.length > 0 && (
                      <div className="wd-bench-row">
                        <strong>整备区 / 挂件：</strong>
                        <div className="wd-bench-items">
                          {phase.benchOperators.map((op, bIdx) => {
                            const benchBanned = isGuideOpBanned(op.name);
                            return (
                              <button
                                key={`${op.name}-${bIdx}`}
                                type="button"
                                className={`wd-bench-chip${benchBanned ? ' is-banned' : ''}`}
                                title={benchBanned ? `${op.name}（本局已禁用）` : op.name}
                                onClick={() => setOperatorDialog({ ...op, role: '整备区' })}
                              >
                                <OperatorAvatar name={op.name} tier={op.tier} size="sm" showName={false} />
                                <span>{op.name}</span>
                                {benchBanned && <em className="wd-bench-banned-tag">已禁</em>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {phase.keyActions.length > 0 && (
                      <ul className="wd-actions-list">
                        {phase.keyActions.map((line, lIdx) => <li key={lIdx}>{stripMarkdownBold(line)}</li>)}
                      </ul>
                    )}
                  </article>
                );
              })}
            </div>
          </section>

          {/* Core Build & Equipments */}
          <section className="wd-card d-panel" aria-label="核心构筑与出装">
            <div className="wd-sec-head">
              <div>
                <h2>核心构筑与出装指南</h2>
              </div>
              {!featuredEquips.length && !comp.equipmentTips.some(tip => tip.trim()) && (
                <span className="d-muted" style={{ fontSize: 12 }}>未提供出装</span>
              )}
            </div>

            {featuredEquips.length > 0 && (
              <div className="wd-equips-showcase">
                {featuredEquips.map(eq => (
                  <div key={eq.name} className="wd-eq-card">
                    <EquipIcon trapId={eq.trapId} name={eq.name} size={32} />
                    <div className="wd-eq-info">
                      <strong>{eq.name}</strong>
                      <small>{eq.covenant ? `转职 · ${eq.covenant}` : eq.category}</small>
                      {eq.normalDesc && <span>{eq.normalDesc}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {(showLoadoutLine || showHighlightLine) && (
              <div className="wd-loadout-box">
                <strong>核心思路总结：</strong>
                {showLoadoutLine && (
                  <p><EquipmentText text={rawLoadout} /></p>
                )}
                {showHighlightLine && (
                  <p className={showLoadoutLine ? 'wd-core-highlight' : undefined}>
                    <EquipmentText text={cleanHighlight} />
                  </p>
                )}
              </div>
            )}

            {dedupedEquipmentTips.length > 0 && (
              <ul className="wd-actions-list">
                {dedupedEquipmentTips.map((tip, idx) => (
                  <li key={idx}><EquipmentText text={tip} /></li>
                ))}
              </ul>
            )}
          </section>

          {/* 2.5D Battlefield & Infographic */}
          <section className="wd-card d-panel" aria-label="战场站位与一图流">
            <div className="wd-sec-head">
              <div>
                <h2>战场站位与高清一图流</h2>
              </div>
              <div className="d-inline">
                {generatedInfo && (
                  <button
                    type="button"
                    className="d-button d-small d-primary"
                    onClick={() => downloadPngBlob(generatedInfo.pngBlob, buildInfographicFilename(comp.title))}
                  >
                    <Download size={13} />
                    <span>下载一图流 PNG</span>
                  </button>
                )}
                <button
                  type="button"
                  className={effectiveInfographicUrl ? 'd-button d-small wd-infographic-regen-btn' : 'd-button d-small d-primary'}
                  disabled={genBusy}
                  onClick={() => void handleGenerateInfographic()}
                >
                  <Sparkles size={13} />
                  <span>{genBusy ? '生成中…' : effectiveInfographicUrl ? '重新生成一图流' : '生成高清 PRTS 一图流'}</span>
                </button>
              </div>
            </div>

            {genError && <p role="alert" style={{ color: '#ff9c96', margin: 0 }}>{genError}</p>}

            {configuredMaps.length > 0 && customMapPositions && (
              <div className="wd-map-block">
                <div className="wd-subblock-title"><MapIcon size={14} />官方 2.5D 战场推荐站位</div>
                <WorkshopMapPreview
                  mapPositions={customMapPositions}
                  catalog={catalog}
                  unitTiers={unitTiers}
                />
              </div>
            )}

            {effectiveInfographicUrl ? (
              <button
                type="button"
                className="wd-infographic-preview"
                onClick={() => onOpenImage(effectiveInfographicUrl, comp.title)}
              >
                <img
                  src={effectiveInfographicUrl}
                  alt={`${comp.title} 一图流攻略`}
                  onError={e => { advanceMediaElementFallback(e.currentTarget, comp.imageUrl || effectiveInfographicUrl); }}
                />
                <span className="wd-img-hint">点击放大查看高清大图（右键可另存）</span>
              </button>
            ) : (
              <div className="wd-infographic-empty">
                <Layers size={22} />
                <div>
                  <strong>需要发群聊或手机离线对照？</strong>
                  <p>点击右上角「生成高清 PRTS 一图流」，前端本地 1 秒直接排版导出，无需等待服务器传图。</p>
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Right Sticky Round Commander */}
        <aside className="wd-aside">
          <section className="wd-commander d-panel" aria-label="逐回合跟打指挥台">
            <div className="wd-cmd-head">
              <div className="chamfer-box">
                <small>当前回合</small>
                <strong>{String(round).padStart(2, '0')} <span>/ 15</span></strong>
              </div>
              <div className="wd-cmd-meta">
                <span className="d-tier">推荐 {pace.recommendedTier} 本</span>
                <div className="d-inline">
                  <button
                    type="button"
                    className="d-button d-small"
                    disabled={round <= 1}
                    onClick={() => onRound(Math.max(1, round - 1))}
                    aria-label="上一回合"
                    title="上一回合 (←)"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    className="d-button d-small d-primary"
                    disabled={round >= 15}
                    onClick={() => onRound(Math.min(15, round + 1))}
                    title="下一回合 (→)"
                  >
                    <span>下一回合</span>
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            </div>

            <div className="wd-cmd-instruction">
              <small>R{round} · {pace.activePhaseName || '运营指令'}</small>
              <p><DerivedText text={currentRoundActionText} /></p>
            </div>

            <div className="wd-pace-list" aria-label="R1到R15完整回合轴">
              {timelineRows.map(row => {
                const isCur = row.round === round;
                return (
                  <button
                    key={row.round}
                    type="button"
                    className={`wd-pace-row${isCur ? ' is-active' : ''}`}
                    aria-pressed={isCur}
                    title={row.fullText}
                    onClick={() => onRound(row.round)}
                  >
                    <span className="wd-pace-r">R{row.round}</span>
                    <span className="wd-pace-lv">{row.tier}本</span>
                    <span className="wd-pace-text">
                      <DerivedText text={row.displayText} />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </aside>
      </div>

      {/* Full-Width Bottom Comments */}
      <section className="wd-comments-wrap d-panel" aria-label="阵容实战讨论区">
        {isLocalOnly ? (
          <div className="wd-local-draft-box">
            <div className="wd-local-draft-head">
              <div>
                <strong>阵容实战讨论区</strong>
                <span className="wd-local-badge">网页本地草稿 · 尚未公开</span>
              </div>
              {isDesktopViewport && (onEditWorkshop || onCloneToWorkshop) && (
                <button
                  type="button"
                  className="d-button d-small d-primary"
                  onClick={onEditWorkshop ?? onCloneToWorkshop}
                >
                  <Wrench size={13} />
                  <span>前往在线配阵发布到广场</span>
                </button>
              )}
            </div>
            <p className="wd-local-draft-note">
              当前为仅保存在浏览器本地的个人阵容草稿。点击「前往在线配阵发布到广场」并发布后，即可向全站玩家开放点赞、收藏与实战评论交流。
            </p>
          </div>
        ) : (
          <CompCommentsPanel
            compId={comp.cloudCompId || comp.id}
            session={plazaSession}
            onRequireAuth={onRequireAuth}
            onCommentCountChange={onCommentCountChange}
          />
        )}
      </section>

      {/* Mobile (<= 960px) Fixed Bottom Tactical Round Bar & Expandable Sheet */}
      {mobileSheetOpen && (
        <div
          className="wd-mobile-sheet-backdrop"
          aria-hidden="true"
          onClick={() => setMobileSheetOpen(false)}
        />
      )}

      {mobileSheetOpen && (
        <section
          className="wd-mobile-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="逐回合跟打指挥台与完整回合轴"
        >
          <div className="wd-mobile-sheet-head">
            <div className="wd-mobile-sheet-title">
              <strong>R{String(round).padStart(2, '0')}/15</strong>
              <span className="wd-mobile-bar-tier">推荐 {pace.recommendedTier} 本</span>
              {pace.activePhaseName && <small>{pace.activePhaseName}</small>}
            </div>
            <div className="wd-mobile-sheet-controls">
              <button
                type="button"
                className="wd-mobile-bar-step"
                disabled={round <= 1}
                aria-label="上一回合"
                onClick={() => onRound(Math.max(1, round - 1))}
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                className="wd-mobile-bar-step is-next"
                disabled={round >= 15}
                aria-label="下一回合"
                onClick={() => onRound(Math.min(15, round + 1))}
              >
                <ChevronRight size={15} />
              </button>
              <button
                type="button"
                className="wd-mobile-sheet-close"
                aria-label="收起回合指挥台"
                onClick={() => setMobileSheetOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
          </div>

          <div className="wd-mobile-sheet-body">
            <div className="wd-cmd-instruction">
              <small>R{round} · {pace.activePhaseName || '当前回合指令'}</small>
              <p><DerivedText text={currentRoundActionText} /></p>
            </div>

            {(comp.strategistTip || showBanAlert) && (
              <div className="wd-mobile-sheet-notes">
                {showBanAlert && evaluation.pivotAdvice && (
                  <p className="wd-mobile-sheet-pivot">
                    <strong>禁选对策：</strong>
                    <span>{stripMarkdownBold(evaluation.pivotAdvice)}</span>
                  </p>
                )}
                {comp.strategistTip && (
                  <p>
                    <strong>策略家（{comp.strategist || '任意'}）：</strong>
                    <span>{stripMarkdownBold(comp.strategistTip)}</span>
                  </p>
                )}
              </div>
            )}

            <div className="wd-mobile-sheet-pace" aria-label="R1到R15完整回合轴">
              {timelineRows.map(row => {
                const isCur = row.round === round;
                return (
                  <button
                    key={row.round}
                    type="button"
                    className={`wd-pace-row${isCur ? ' is-active' : ''}`}
                    aria-pressed={isCur}
                    title={row.fullText}
                    onClick={() => onRound(row.round)}
                  >
                    <span className="wd-pace-r">R{row.round}</span>
                    <span className="wd-pace-lv">{row.tier}本</span>
                    <span className="wd-pace-text">
                      <DerivedText text={row.displayText} />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      <div className="wd-mobile-bar" role="region" aria-label="逐回合快捷跟打条">
        <div className="wd-mobile-bar-top">
          <button
            type="button"
            className="wd-mobile-bar-trigger"
            aria-expanded={mobileSheetOpen}
            onClick={() => setMobileSheetOpen(v => !v)}
          >
            <strong className="wd-mobile-bar-round">R{String(round).padStart(2, '0')}<span>/15</span></strong>
            <span className="wd-mobile-bar-tier">推荐 {pace.recommendedTier} 本</span>
            <span className="wd-mobile-bar-expand">
              <span>{mobileSheetOpen ? '收起' : '回合轴'}</span>
              {mobileSheetOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </span>
          </button>
          <div className="wd-mobile-bar-steps">
            <button
              type="button"
              className="wd-mobile-bar-step"
              disabled={round <= 1}
              aria-label="上一回合"
              onClick={() => onRound(Math.max(1, round - 1))}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              className="wd-mobile-bar-step is-next"
              disabled={round >= 15}
              aria-label="下一回合"
              onClick={() => onRound(Math.min(15, round + 1))}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        <button
          type="button"
          className="wd-mobile-bar-summary"
          onClick={() => setMobileSheetOpen(true)}
          title="点击展开完整回合轴与运营说明"
        >
          <DerivedText text={currentRoundActionText} />
        </button>
      </div>

      {operatorDialog && (
        <DesktopDialog title={`${operatorDialog.name} · 干员与盟约详情`} onClose={() => setOperatorDialog(null)}>
          <OperatorDetails
            operator={operatorDialog}
            equipmentTips={comp.equipmentTips}
            compId={comp.id}
          />
        </DesktopDialog>
      )}
    </div>
  );
}
