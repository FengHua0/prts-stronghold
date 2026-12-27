import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from 'react';
import { PlazaAuthModal } from '../components/PlazaAuthModal';
import { useActivityCenter } from '../shared/activityApi';
import { useAnnouncementCenter } from '../shared/announcementApi';
import { loadStoredPlazaSession } from '../shared/plazaApi';
import type { HomeBridge } from './homeAction';
import { MobileHotUpdateControl } from './MobileHotUpdateControl';

const AnnouncementCenterModal = lazy(() => import('../components/AnnouncementCenterModal'));
const ActivityCenterModal = lazy(() => import('../components/ActivityCenterModal'));

export function MobileHomePanels({ bridge, variant }: { bridge: HomeBridge; variant: 'full' | 'lite' }) {
  const [session, setSession] = useState(loadStoredPlazaSession);
  const [authHint, setAuthHint] = useState<string>();
  const [updating, setUpdating] = useState(false);
  const announcements = useAnnouncementCenter('android', session, setSession);
  const activity = useActivityCenter(session, setSession);
  const unread = !!announcements.badge;
  useEffect(() => {
    bridge.badges(unread, activity.hasBadge);
  }, [bridge, unread, activity.hasBadge]);

  const syncPanel = useEffectEvent(() => {
    const panel = bridge.panel();
    setAuthHint(undefined);
    setUpdating(panel === 'update');
    if (panel === 'announcement') announcements.show();
    else announcements.close();
    if (panel === 'activity') activity.openActivity();
    else activity.close();
  });
  useEffect(() => {
    const sync = () => syncPanel();
    window.addEventListener('prts-home-change', sync);
    sync();
    window.PRTSUpdate?.confirmHealthy?.();
    return () => window.removeEventListener('prts-home-change', sync);
  }, []);

  // 公告详情会在同一事件里先关公告再打开活动，等 React 提交后再决定是否返回首页。
  const centerOpen = announcements.open || activity.open;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !centerOpen && bridge.panel() && !updating) bridge.close(false);
    wasOpen.current = centerOpen;
  }, [bridge, centerOpen, updating]);

  return <div className="m-home-panels">
    {updating && <MobileHotUpdateControl variant={variant} overlay={false} headless home={bridge} />}
    <Suspense fallback={null}>
      {announcements.open && <AnnouncementCenterModal center={announcements} onOpenActivity={activity.openActivity} />}
      {activity.open && <ActivityCenterModal center={activity} onRequireAuth={setAuthHint} />}
    </Suspense>
    {authHint && <PlazaAuthModal open session={session} hint={authHint} onSessionChange={setSession}
      onClose={() => setAuthHint(undefined)} />}
  </div>;
}
