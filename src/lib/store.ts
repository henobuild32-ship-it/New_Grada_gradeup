import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { UserInfo, PageView, ChatMessage } from './types';

interface AppState {
  // Auth
  user: UserInfo | null;
  setUser: (user: UserInfo | null) => void;
  
  // Navigation
  currentPage: PageView;
  setCurrentPage: (page: PageView) => void;

  // Active meeting (Grada Vio)
  activeMeetingId: string | null;
  setActiveMeeting: (id: string | null) => void;

  // Session (JWT in HTTP-only cookie; user kept in memory only)
  hydrateSession: () => Promise<void>;
  logout: () => Promise<void>;
  
  // Chat
  chatMessages: Record<string, ChatMessage[]>;
  addChatMessage: (key: string, message: ChatMessage) => void;
  clearChatMessages: (key: string) => void;
  
  // Sidebar
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}

// Ignore stale profile/refresh responses when login, logout or a more recent
// session check has superseded the request.
let sessionRevision = 0;
export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      // Auth - do NOT override currentPage when setting user
      user: null,
      setUser: (user) => {
        sessionRevision++;
        if(user && typeof window!=='undefined')try{localStorage.removeItem('gradeup-logout-pending');}catch{}
        set({user});
      },
      
      // Navigation
      currentPage: 'auth' as PageView,
      setCurrentPage: (currentPage) => set({ currentPage }),

      // Active meeting
      activeMeetingId: null,
      setActiveMeeting: (activeMeetingId) => set({ activeMeetingId }),

      // Session
      hydrateSession: async () => {
        const revision = ++sessionRevision;
        let logoutPending=false;
        try{logoutPending=typeof window!=='undefined' && Boolean(localStorage.getItem('gradeup-logout-pending'));}catch{}
        if(logoutPending){
          set({user:null,currentPage:'auth',chatMessages:{}});
          try {
            const r=await fetch('/api/auth/logout',{method:'POST',signal:AbortSignal.timeout(5000)});
            if(revision === sessionRevision && r.ok)localStorage.removeItem('gradeup-logout-pending');
          }catch{}
          return;
        }
        try {
          const response = await fetch('/api/auth/me', { credentials:'include' });
          const profile = response.ok ? await response.json() : null;
          if (revision !== sessionRevision) return;
          let user: UserInfo | undefined = profile?.user;
          if (!user) {
            const refreshed = await fetch('/api/auth/refresh', { method:'POST', credentials:'include' });
            if (revision !== sessionRevision) return;
            if (refreshed.status === 401) {
              // Keep drafts and the outbox for the next login.
              set({ user:null, currentPage:'auth' });
              return;
            }
            if (!refreshed.ok) return;
            user = (await refreshed.json()).user;
          }
          if (!user || revision !== sessionRevision) return;
          const previous = useAppStore.getState();
          const changed = previous.user?.id !== user.id;
          const dashboards: Record<string, PageView> = {
            ADMIN:'admin-dashboard', TEACHER:'teacher-dashboard', STUDENT:'student-dashboard',
            PARENT:'parent-dashboard', CAISSIER:'caisse', LECTEUR:'reader-dashboard',
          };
          set({
            user,
            ...(changed ? { activeMeetingId:null, chatMessages:{} } : {}),
            ...(!previous.currentPage || previous.currentPage === 'auth' || changed
              ? { currentPage: dashboards[user.role] || 'admin-dashboard' } : {}),
          });
        } catch {
          // A network outage must not erase the existing offline identity.
        }
      },
      logout: async () => {
        sessionRevision++;
        try{localStorage.setItem('gradeup-logout-pending','1');}catch{}
        try {
          const {detachDevice}=await import('@/services/notifications/pushRegistration');
          await detachDevice(true);
        } catch { /* Logout also revokes the device server-side. */ }
        try {
          const r=await fetch('/api/auth/logout', { method: 'POST',keepalive:true,signal:AbortSignal.timeout(5000) });
          if(r.ok)localStorage.removeItem('gradeup-logout-pending');
        } catch {
          /* ignore */
        }
        // Sécurité hors ligne : purge TOUTES les données locales (Dexie) à la
        // déconnexion pour ne rien laisser d'un autre utilisateur.
        try {
          const { wipeAllLocalData } = await import('./offline/storage');
          await wipeAllLocalData();
        } catch {
          /* IndexedDB indisponible : ignore */
        }
        // Détacher l'external_id OneSignal au logout (empêche les push ciblés restaurs)
        try {
          if (typeof window !== 'undefined' && (window as any).OneSignal?.logout) {
            await (window as any).OneSignal.logout();
          }
        } catch {
          /* non bloquant */
        }
        set({ user: null, activeMeetingId: null, currentPage: 'auth',chatMessages:{} });
      },
      
      // Chat
      chatMessages: {},
      addChatMessage: (key, message) =>
        set((state) => ({
          chatMessages: {
            ...state.chatMessages,
            [key]: [...(state.chatMessages[key] || []), message],
          },
        })),
      clearChatMessages: (key) =>
        set((state) => ({
          chatMessages: { ...state.chatMessages, [key]: [] },
        })),
      
      // Sidebar
      sidebarOpen: true,
      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
    }),
    {
      name: 'gradeup-storage',
      partialize: (state) => ({
        user: state.user,
        currentPage: state.currentPage,
        sidebarOpen: state.sidebarOpen,
        chatMessages: state.chatMessages,
      }),
    }
  )
);
