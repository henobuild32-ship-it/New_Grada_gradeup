'use client';

import { useState, useEffect } from 'react';
import { useAppStore } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Bell, ShieldCheck, Sparkles } from 'lucide-react';
import { registerPushNotifications } from '@/services/notifications/pushRegistration';
import { toast } from 'sonner';

export default function NotificationPermissionBanner() {
  const { user } = useAppStore();
  const [showBanner, setShowBanner] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  useEffect(() => {
    if (!user || typeof window === 'undefined') return;

    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      setShowBanner(false);
      return;
    }

    // L'autorisation navigateur est persistante : une permission déjà accordée
    // ne doit jamais faire réapparaître la demande d'activation à la navigation.
    if (Notification.permission === 'granted' || Notification.permission === 'denied') {
      setShowBanner(false);
      return;
    }

    let dismissed = false;
    try {
      dismissed = sessionStorage.getItem(`gradeup-notifications-dismissed:${user.id}`) === '1';
    } catch {
      // Le stockage privé peut être bloqué : le bouton reste utilisable.
    }
    setShowBanner(!dismissed);
  }, [user?.id]);

  const handleEnable = async () => {
    if (!user || loading) return;
    setLoading(true);
    try {
      if (!('Notification' in window)) {
        toast.error('Notifications indisponibles', { description: 'Ce navigateur ne prend pas en charge les notifications.' });
        return;
      }
      if (Notification.permission === 'denied') {
        toast.error('Notifications bloquées par le navigateur', {
          description: 'Autorisez GradeUp dans les paramètres du navigateur, puis réessayez.',
        });
        setShowBanner(false);
        return;
      }

      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        if (permission === 'denied') setShowBanner(false);
        toast.info('Autorisation non accordée', { description: 'Vous pourrez réessayer depuis les paramètres du navigateur.' });
        return;
      }

      const result = await registerPushNotifications(user.id);
      if (result.ok) {
        setShowBanner(false);
        setPushError(null);
        try {
          sessionStorage.removeItem(`gradeup-notifications-dismissed:${user.id}`);
        } catch {
          // La permission navigateur reste la source de vérité.
        }
        toast.success('Notifications activées', {
          description: 'Cet appareil recevra les alertes GradeUp.',
        });
      } else {
        setShowBanner(true);
        setPushError(result.message);
        toast.error('Activation incomplète', { description: result.message });
      }
    } catch {
      toast.error('Activation impossible', { description: 'Vérifiez la connexion et réessayez.' });
    } finally {
      setLoading(false);
    }
  };

  const handleDismiss = () => {
    if (user) {
      try {
        sessionStorage.setItem(`gradeup-notifications-dismissed:${user.id}`, '1');
      } catch {
        // Le masquage reste effectif jusqu'au prochain montage.
      }
    }
    setShowBanner(false);
  };

  if (!showBanner) return null;

  const isDenied = typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'denied';

  return (
    <div className="mb-4 rounded-2xl bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 p-4 text-white shadow-xl shadow-blue-500/20 border border-blue-400/30 animate-fade-in relative overflow-hidden">
      <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDAiIGhlaWdodD0iNDAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGNpcmNsZSBjeD0iMiIgY3k9IjIiIHI9IjEiIGZpbGw9InJnYmEoMjU1LDI1NSwyNTUsMC4wOCkiLz48L3N2Zz4=')] opacity-50 pointer-events-none" />
      <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-white/20 backdrop-blur-md shrink-0 mt-0.5 sm:mt-0">
            <Bell className="w-5 h-5 text-white animate-bounce" />
          </div>
          <div>
            <h4 className="text-sm font-bold flex items-center gap-1.5">
              <span>{isDenied ? 'Notifications bloquées' : 'Activez les notifications en temps réel'}</span>
              {!isDenied && <Sparkles className="w-4 h-4 text-amber-300" />}
            </h4>
            <p className="text-xs text-blue-100 mt-0.5 leading-relaxed">
              {isDenied
                ? 'Les notifications sont bloquées. Activez-les dans les paramètres de votre navigateur pour recevoir les alertes.'
                : pushError || 'Ne manquez plus les nouveaux cours, devoirs, notes, absences et messages importants.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center w-full sm:w-auto">
          <Button
            onClick={handleDismiss}
            variant="ghost"
            size="sm"
            className="text-xs text-blue-100 hover:text-white hover:bg-white/10"
          >
            {isDenied ? 'Fermer' : 'Plus tard'}
          </Button>
          {!isDenied && (
            <Button
              onClick={handleEnable}
              disabled={loading}
              size="sm"
              className="bg-white text-blue-700 hover:bg-blue-50 font-bold text-xs shadow-md"
            >
              <ShieldCheck className="w-4 h-4 mr-1.5 text-blue-600" />
              {loading ? 'Activation…' : 'Activer maintenant'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
