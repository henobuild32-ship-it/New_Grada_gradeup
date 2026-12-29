import { after } from 'next/server';
import { cache } from 'react';

async function run() {
  try {
    const {drainPushQueue}=await import('./retry-queue');
    await drainPushQueue();
  } catch { console.error('Push processing interrupted. Pending deliveries remain in PostgreSQL.'); }
}

export const schedulePush = cache(() => {
  try { after(run); } catch { /* Non HTTP scripts leave the work to the next worker. */ }
});

let nextCheck = 0;
export function resumePush() {
  if (Date.now()<nextCheck) return;
  nextCheck=Date.now()+15000;
  schedulePush();
}
