// 青逝痕 Tenkinoko 制作
import { memo, useEffect, useRef, useState } from 'react';
import { ExternalLink, Zap } from 'lucide-react';
import {
  fetchLiveSponsors,
  getSponsorEntriesSignature,
  readCachedLiveSponsors,
  reportSiteVisit,
  RESOLVED_SPONSOR_ENTRIES,
  type ResolvedSponsorEntry,
} from './plazaSponsors';

const MARQUEE_SPEED_PX_PER_SEC = 42;
const MARQUEE_REPEAT_COPIES = 3;

function SponsorSparkSeparator() {
  return (
    <svg
      className="wp-sponsor-sep"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 1v22M1 12h22M4.2 4.2l15.6 15.6M4.2 19.8 19.8 4.2" />
    </svg>
  );
}

function SponsorTierSigil({ tier, isTopSponsor }: { tier: ResolvedSponsorEntry['tier']; isTopSponsor?: boolean }) {
  if (isTopSponsor || tier === 'apex') {
    return (
      <svg
        className="wp-sponsor-sigil is-apex"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M2.5 18.5 4.8 7.2 9.4 11.4 12 4 14.6 11.4 19.2 7.2 21.5 18.5H2.5ZM4 20.2h16v1.8H4z" />
      </svg>
    );
  }
  if (tier === 'originium') {
    return (
      <svg
        className="wp-sponsor-sigil is-originium"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M12 1.5 14.9 9.1 22.5 12 14.9 14.9 12 22.5 9.1 14.9 1.5 12 9.1 9.1Z" />
      </svg>
    );
  }
  if (tier === 'amber') {
    return (
      <svg
        className="wp-sponsor-sigil is-amber"
        width="11"
        height="11"
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M8 1 15 8 8 15 1 8Z" />
      </svg>
    );
  }
  return null;
}

export interface PlazaSponsorMarqueeProps {
  afdianUrl: string;
  motionEnabled: boolean;
  onSiteVisits: (count: number) => void;
  entries?: readonly ResolvedSponsorEntry[];
}

export const PlazaSponsorMarquee = memo(function PlazaSponsorMarquee({
  afdianUrl,
  motionEnabled,
  onSiteVisits,
  entries: externalEntries,
}: PlazaSponsorMarqueeProps) {
  const [liveEntries, setLiveEntries] = useState<readonly ResolvedSponsorEntry[]>(() => {
    if (externalEntries) return externalEntries;
    return readCachedLiveSponsors() ?? RESOLVED_SPONSOR_ENTRIES;
  });
  const entries = externalEntries ?? liveEntries;
  const unitRef = useRef<HTMLDivElement>(null);
  const [unitWidth, setUnitWidth] = useState<number>(0);
  const [prefersReduced, setPrefersReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (externalEntries) return undefined;
    const controller = new AbortController();
    void fetchLiveSponsors({ signal: controller.signal }).then(result => {
      if (!result || controller.signal.aborted) return;
      if (result.siteVisits !== undefined) {
        void reportSiteVisit(result.apiBase, result.siteVisits, onSiteVisits);
      }
      if (result.entries.length === 0) return;
      setLiveEntries(prev => (
        getSponsorEntriesSignature(prev) === getSponsorEntriesSignature(result.entries)
          ? prev
          : result.entries
      ));
    });
    return () => controller.abort();
  }, [externalEntries, onSiteVisits]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setPrefersReduced(mq.matches);
    onChange();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  const isAnimated = motionEnabled && !prefersReduced && entries.length > 0;

  useEffect(() => {
    const el = unitRef.current;
    if (!el || !isAnimated) return;

    const measure = () => {
      const next = el.getBoundingClientRect().width;
      if (next > 0) {
        setUnitWidth(prev => (Math.abs(prev - next) > 0.5 ? next : prev));
      }
    };

    measure();
    const raf = window.requestAnimationFrame(measure);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(el);
    }
    window.addEventListener('resize', measure, { passive: true });
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      void document.fonts.ready.then(measure);
    }

    return () => {
      window.cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [isAnimated, entries]);

  if (!entries.length) return null;

  const durationSec = unitWidth > 0
    ? Math.max(18, Math.round((unitWidth / MARQUEE_SPEED_PX_PER_SEC) * 10) / 10)
    : 32;

  const renderUnit = (copyIdx: number) => (
    <div
      key={copyIdx}
      ref={copyIdx === 0 ? unitRef : undefined}
      className="wp-sponsor-unit"
      aria-hidden={copyIdx > 0 ? true : undefined}
    >
      {entries.map((entry, idx) => (
        <span key={`${copyIdx}-${entry.id}`} className="wp-sponsor-slot">
          <span
            className={`wp-sponsor-item is-tier-${entry.tier}${entry.isTopSponsor ? ' is-top-sponsor' : ''}${entry.isEarly ? ' is-early' : ''}`}
            title={entry.tooltip}
          >
            <SponsorTierSigil tier={entry.tier} isTopSponsor={entry.isTopSponsor} />
            {entry.isTopSponsor && (
              <span className="wp-sponsor-rank" aria-label="最高额榜首">TOP 1</span>
            )}
            <span className="wp-sponsor-name" data-text={entry.name}>
              {entry.name}
            </span>
            <span className="wp-sponsor-amount">{entry.amountText}</span>
          </span>
          {(isAnimated || idx < entries.length - 1) && <SponsorSparkSeparator />}
        </span>
      ))}
    </div>
  );

  return (
    <section
      className={`wp-sponsor-marquee-band${isAnimated ? ' is-animated' : ' is-static'}`}
      aria-label={`公益赞助特别鸣谢名单，共 ${entries.length} 位支持者`}
    >
      <div className="wp-sponsor-marquee-inner">
        <div className="wp-sponsor-marquee-head">
          <div className="wp-sponsor-marquee-anchor">
            <span className="wp-sponsor-anchor-dot" aria-hidden="true" />
            <Zap size={12} className="wp-sponsor-anchor-icon" aria-hidden="true" />
            <strong className="wp-sponsor-anchor-title">特别鸣谢</strong>
            <span className="wp-sponsor-anchor-count">{entries.length} 位赞助者</span>
          </div>

          <a
            className="wp-sponsor-marquee-cta wp-sponsor-cta-mobile"
            href={afdianUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="前往爱发电支持 PRTS 公益站"
          >
            <span>为公益站充电</span>
            <ExternalLink size={11} aria-hidden="true" />
          </a>
        </div>

        <div className="wp-sponsor-viewport">
          <div
            className="wp-sponsor-track"
            data-ready={isAnimated && unitWidth > 0 ? 'true' : 'false'}
            style={
              isAnimated && unitWidth > 0
                ? {
                    ['--wp-marquee-distance' as string]: `${unitWidth}px`,
                    ['--wp-marquee-duration' as string]: `${durationSec}s`,
                  }
                : undefined
            }
          >
            {isAnimated
              ? Array.from({ length: MARQUEE_REPEAT_COPIES }, (_, i) => renderUnit(i))
              : renderUnit(0)}
          </div>
        </div>

        <a
          className="wp-sponsor-marquee-cta wp-sponsor-cta-desktop"
          href={afdianUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="前往爱发电支持 PRTS 公益站"
        >
          <span>去发电</span>
          <ExternalLink size={11} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
});
