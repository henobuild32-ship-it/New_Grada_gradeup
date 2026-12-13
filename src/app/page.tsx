'use client';

'use client';

import { LandingPage, type LandingAction } from '@/components/landing/landing-page';

/** Le site public est une page de présentation indépendante de l'espace connecté. */
export default function HomePage() {
  const openApp = (_action: LandingAction) => {
    window.location.assign('/app?view=entry');
  };

  return <LandingPage onAction={openApp} />;
}
