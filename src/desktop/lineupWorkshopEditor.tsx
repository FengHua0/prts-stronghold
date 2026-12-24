import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveCompSequence, SEQUENCE_OPTIONS, type CompSequenceId } from '../data/seasonMeta';
import { createWorkshopLineupCopy, suggestedCopyTitle } from '../shared/lineupCopy';
import { DesktopDialog } from './DesktopDialog';
import { hasInlineLineupImage, migrateSingleLineup } from './lineupImageStore';
import { validateWorkshopLineup, type WorkshopLineup } from './lineupWorkshopModel';
import { saveWorkshopDraft, saveWorkshopEditorLineup } from './lineupWorkshopStorage';

type LineupEdit = (prev: WorkshopLineup) => WorkshopLineup;
type ImageTask = (isCurrent: () => boolean) => Promise<void>;

export function WorkshopSaveAsDialog({ title, inputClass, onSave, onClose }: {
  title: string;
  inputClass: string;
  onSave(title: string): void;
  onClose(): void;
}) {
  const [name, setName] = useState(() => suggestedCopyTitle(title));
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.select(); }, []);
  return (
    <DesktopDialog title="另存为" onClose={onClose}>
      <form onSubmit={event => { event.preventDefault(); onSave(name.trim()); }}>
        <label>
          副本名称
          <input ref={field} className={inputClass} style={{ width: '100%', marginBlock: 10 }}
            maxLength={28} value={name} onChange={event => setName(event.target.value)} />
        </label>
        <div className="d-inline" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="d-button" onClick={onClose}>取消</button>
          <button type="submit" className="d-button d-primary" disabled={name.trim().length < 2}>保存副本</button>
        </div>
      </form>
    </DesktopDialog>
  );
}

export function WorkshopLibrarySequence({ value, onChange }: {
  value: CompSequenceId;
  onChange(value: CompSequenceId): void;
}) {
  return (
    <div className="d-tabs d-sequence-tabs" role="group" aria-label="本地阵容序列">
      {SEQUENCE_OPTIONS.map(option => (
        <button type="button" key={option.id} aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}>{option.label}</button>
      ))}
    </div>
  );
}

export function useWorkshopEditor(
  initial: WorkshopLineup,
  restoredAt: string,
  saved: WorkshopLineup[],
  delay: number,
) {
  const [lineup, setLineup] = useState(initial);
  const [draftStatus, setDraftStatus] = useState<'idle' | 'dirty' | 'saved' | 'error'>(restoredAt ? 'saved' : 'idle');
  const [draftTime, setDraftTime] = useState(restoredAt);
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(() => {
    if (!restoredAt) return false;
    const item = saved.find(row => row.id === initial.id);
    return !item || JSON.stringify({ ...initial, updatedAt: item.updatedAt }) !== JSON.stringify(item);
  });
  const latest = useRef(initial);
  const timer = useRef<number | null>(null);
  const session = useRef(0);
  const imageRequest = useRef(0);
  const [imageBusy, setImageBusy] = useState(false);

  const flushDraft = useCallback(() => {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
    const ok = saveWorkshopDraft(latest.current);
    setDraftStatus(ok ? 'saved' : 'error');
    if (ok) setDraftTime(new Date().toISOString());
  }, []);

  const update = useCallback((next: WorkshopLineup, unsaved: boolean, persisted = false) => {
    latest.current = next;
    setLineup(next);
    setHasUnsavedEdits(unsaved);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = persisted ? null : window.setTimeout(flushDraft, delay);
    setDraftStatus(persisted ? 'saved' : 'dirty');
    if (persisted) setDraftTime(new Date().toISOString());
  }, [delay, flushDraft]);

  const applyEdit = useCallback((edit: LineupEdit) => {
    const next = edit(latest.current);
    if (next !== latest.current) update(next, true);
  }, [update]);

  const replaceLineup = useCallback((next: WorkshopLineup, mode: 'load' | 'copy' | 'saved' = 'load') => {
    if (mode === 'copy' && !saveWorkshopDraft(next)) return false;
    // 即使切回同一 ID，旧的读图、生成和存图任务也已经失效。
    session.current++;
    imageRequest.current++;
    setImageBusy(false);
    update(next, mode === 'copy', mode !== 'load');
    return true;
  }, [update]);

  const runImageTask = useCallback(async (task: ImageTask, onError: (error: unknown) => void) => {
    const request = ++imageRequest.current;
    const isCurrent = () => request === imageRequest.current;
    setImageBusy(true);
    try {
      await task(isCurrent);
    } catch (error) {
      if (isCurrent()) onError(error);
    } finally {
      if (isCurrent()) setImageBusy(false);
    }
  }, []);

  const inline = hasInlineLineupImage(lineup);
  useEffect(() => {
    if (!inline) return;
    void runImageTask(async isCurrent => {
      const result = await migrateSingleLineup(latest.current);
      if (!isCurrent()) return;
      const current = latest.current;
      update({ ...current, summary: { ...current.summary, referenceImageUrl: result.lineup.summary.referenceImageUrl } }, hasUnsavedEdits);
    }, () => setDraftStatus('error'));
  }, [inline, lineup.id, lineup.summary.referenceImageUrl, hasUnsavedEdits, runImageTask, update]);

  useEffect(() => {
    const onVisibility = () => { if (document.hidden) flushDraft(); };
    window.addEventListener('beforeunload', flushDraft);
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      session.current++;
      imageRequest.current++;
      window.removeEventListener('beforeunload', flushDraft);
      window.removeEventListener('pagehide', flushDraft);
      document.removeEventListener('visibilitychange', onVisibility);
      flushDraft();
    };
  }, [flushDraft]);

  const saveLocal = useCallback((normalized: WorkshopLineup, copyTitle?: string) => {
    const candidate = copyTitle === undefined ? normalized : createWorkshopLineupCopy(normalized, copyTitle);
    const validation = validateWorkshopLineup(candidate);
    if (!validation.valid) return { ok: false, issues: validation.issues } as const;
    if (!saveWorkshopEditorLineup(candidate)) return { ok: false } as const;
    replaceLineup(candidate, 'saved');
    return { ok: true, lineup: candidate } as const;
  }, [replaceLineup]);

  const [librarySequence, setLibrarySequence] = useState(() => resolveCompSequence(initial.seasonId));
  const bySequence = useMemo(() => {
    const lists: Record<CompSequenceId, WorkshopLineup[]> = { seq0: [], seq1: [] };
    for (const item of saved) lists[resolveCompSequence(item.seasonId)].push(item);
    return lists;
  }, [saved]);
  return {
    lineup, applyEdit, replaceLineup, hasUnsavedEdits, saveLocal, flushDraft, draftStatus, draftTime,
    runImageTask, imageBusy, inline, session, library: bySequence[librarySequence], librarySequence, setLibrarySequence,
    currentCount: bySequence[resolveCompSequence(lineup.seasonId)].length,
  };
}
