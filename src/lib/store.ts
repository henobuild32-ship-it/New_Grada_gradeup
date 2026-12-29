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

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      // Auth - do NOT override currentPage when setting user
      user: null,
      setUser: (user) => {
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
        let logoutPending=false;
        try{logoutPending=typeof window!=='undefined' && Boolean(localStorage.getItem('gradeup-logout-pending'));}catch{}
        if(logoutPending){
          set({user:null,currentPage:'auth',chatMessages:{}});
          try {
            const r=await fetch('/api/auth/logout',{method:'POST',signal:AbortSignal.timeout(5000)});
            if(r.ok)localStorage.removeItem('gradeup-logout-pending');
          }catch{}
          return;
        }
        const storedUser = useAppStore.getState().user;
        try {
          const res = await fetch('/api/auth/me', { credentials: 'include' });
          if (res.ok) {
            const data = await res.json();
            if (data.user) {
              set({ user: data.user });
              // Restore user's last page instead of showing auth screen
              const stored = useAppStore.getState().currentPage;
              if (!stored || stored === 'auth') {
                const dashMap: Record<string, string> = {
                  ADMIN: 'admin-dashboard',
                  TEACHER: 'teacher-dashboard',
                  STUDENT: 'student-dashboard',
                  PARENT: 'parent-dashboard',
                  CAISSIER: 'caisse',
                  LECTEUR: 'reader-dashboard',
                };
                set({ currentPage: (dashMap[data.user.role] || 'admin-dashboard') as any });
              }
              return;
            }
          }
          const refreshed = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
          if (refreshed.ok) {
            const data = await refreshed.json();
            if (data.user) {
              set({ user: data.user });
              const stored = useAppStore.getState().currentPage;
              if (!stored || stored === 'auth') {
                const dashMap: Record<string, string> = {
                  ADMIN: 'admin-dashboard',
                  TEACHER: 'teacher-dashboard',
                  STUDENT: 'student-dashboard',
                  PARENT: 'parent-dashboard',
                  CAISSIER: 'caisse',
                  LECTEUR: 'reader-dashboard',
                };
                set({ currentPage: (dashMap[data.user.role] || 'admin-dashboard') as any });
              }
            }
          } else if (refreshed.status === 401) {
            // Expired login: return to sign-in without purging local drafts/outbox.
            set({ user: null, currentPage: 'auth' });
          } else if (storedUser) {
            // A temporary server failure must not be mistaken for a logged-out user.
            set({ user: storedUser });
          }
        } catch {
          // Network/server failure is not proof that the login expired. Keep
          // the cached identity so the app remains usable while connectivity returns.
          if (storedUser) {
            set({ user: storedUser });
          }
        }
      },
      logout: async () => {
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
