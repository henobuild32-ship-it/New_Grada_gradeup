import type { NotificationInfo } from '@/lib/types';

export interface RealtimeNotification extends NotificationInfo {
  title?: string;
  type?: string;
  priority?: string;
  metadata?: unknown;
}

export interface SubscribeParams {
  userId: string;
  role: string;
  schoolId: string;
  onNotification: (notification: RealtimeNotification) => void;
}

/**
 * Opens the session-scoped notification stream. The server verifies the JWT
 * and filters by role, user and class before any notification reaches the UI.
 */
export function subscribeToNotifications({
  userId,
  role,
  schoolId,
  onNotification,
}: SubscribeParams): () => void {
  if (typeof window === 'undefined') return () => {};

  const query = new URLSearchParams({ userId, role, schoolId });
  let eventSource = typeof EventSource==='undefined'?null:new EventSource(`/api/notifications/stream?${query.toString()}`);
  const seenIds = new Set<string>();
  let lastSeenAt = new Date().toISOString();

  const deliver = (notification: RealtimeNotification) => {
    if (!notification.id || seenIds.has(notification.id)) return;
    seenIds.add(notification.id);
    if (notification.createdAt && new Date(notification.createdAt).getTime() > new Date(lastSeenAt).getTime()) {
      lastSeenAt = new Date(notification.createdAt).toISOString();
    }
    onNotification(notification);
    window.dispatchEvent(new CustomEvent('gradeup-notification', { detail: notification }));
  };

  if(eventSource) eventSource.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data) as RealtimeNotification | { heartbeat?: boolean };
      if ('heartbeat' in data && data.heartbeat) return;
      if (!('id' in data) || !data.id) return;

      deliver(data);
    } catch (error) {
      console.error('[NotificationListener] Error parsing SSE payload:', error);
    }
  };

  if(eventSource) eventSource.onerror = () => {
    // EventSource reconnects automatically while this component remains mounted.
    console.warn('[NotificationListener] Session notification stream disconnected; reconnecting.');
  };

  // Server-sent events are immediate on a single server process. Polling the
  // persisted inbox also catches inserts made by another Vercel function
  // instance, and covers browsers that have temporarily lost the SSE stream.
  let polling = false;
  let closed = false;
  const poll = async () => {
    if (closed || polling || document.visibilityState === 'hidden') return;
    polling = true;
    try {
      const params = new URLSearchParams({ since: lastSeenAt });
      const response = await fetch(`/api/notifications?${params.toString()}`, { cache: 'no-store' });
      if (closed || !response.ok) return;
      const payload = await response.json() as { notifications?: RealtimeNotification[] } | RealtimeNotification[];
      const notifications = Array.isArray(payload) ? payload : payload.notifications ?? [];
      if(closed)return;
      notifications
        .filter((notification) => Boolean(notification.id))
        .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
        .forEach(deliver);
    } catch {
      // The stream reconnects automatically; the next poll retries the inbox.
    } finally {
      polling = false;
    }
  };
  const pollInterval = window.setInterval(poll, 15_000);
  const resume=()=>{
    if(document.hidden){eventSource?.close();return}
    if(eventSource && eventSource.readyState===EventSource.CLOSED){
      const next=new EventSource('/api/notifications/stream?'+query.toString())
      next.onmessage=eventSource.onmessage;next.onerror=eventSource.onerror;eventSource=next;
    }
    void poll();
  }
  const close=()=>eventSource?.close();
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('pagehide',close);
  window.addEventListener('pageshow',resume);
  window.addEventListener('online', resume);

  return () => {
    closed=true;
    eventSource?.close();
    window.clearInterval(pollInterval);
    document.removeEventListener('visibilitychange',resume);
    window.removeEventListener('pagehide',close);
    window.removeEventListener('pageshow',resume);
    window.removeEventListener('online', resume);
  };
}
