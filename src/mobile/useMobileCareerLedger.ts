// 青逝痕 Tenkinoko 制作
import { useEffect, useMemo, useRef } from 'react';
import { extractCareerEntryFromMobileCapture } from '../desktop/careerLedger';
import { useCareerLedger } from '../desktop/useCareerLedger';
import type { MobileCaptureState } from './MobileCapturePanel';
import { mobileMatchState } from './mobileCaptureMatch';

export function useMobileCareerLedger(capture?: MobileCaptureState | null) {
  const anchor = useRef<{ serial: number; startedAt: number } | null>(null);
  const entry = useMemo(() => {
    if (!capture) return null;
    if (!anchor.current || anchor.current.serial !== capture.matchSerial) {
      anchor.current = { serial: capture.matchSerial, startedAt: capture.updatedAt > 0 ? capture.updatedAt : Date.now() };
    }
    return extractCareerEntryFromMobileCapture(capture, anchor.current.startedAt);
  }, [capture]);
  const key = entry?.matchKey;
  const careerLedger = useCareerLedger({
    activeMobileKey: capture && mobileMatchState(capture) !== 'outside' ? key : undefined,
  });
  const { upsertEntries } = careerLedger;
  useEffect(() => {
    if (entry) void upsertEntries([entry]);
  }, [entry, upsertEntries]);
  const availableMobileReportIds = useMemo(() => new Set(key ? [key] : []), [key]);
  return { careerLedger, availableMobileReportIds };
}
