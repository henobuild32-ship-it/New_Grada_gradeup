import {db} from '@/lib/db';
import {pushConfig, sendDevice} from './pushSender';

type Delivery = {
  notificationId: string; subscriptionId: string; attempts: number; endpoint: string;
  auth: string; p256dh: string; allowed: boolean; muted: string; type: string;
};

async function dispatch(job: Delivery) {
  const {notificationId,subscriptionId,attempts} = job;
  const where = {notificationId,subscriptionId,attempts};
  let muted = true;
  try {
    const types = JSON.parse(job.muted);
    muted = !Array.isArray(types) || types.includes('*') || types.includes(job.type);
  } catch { /* fail closed */ }
  const result = job.allowed && !muted ? await sendDevice(job,'gradeup-'+notificationId) : 'skip';
  if (result === 'expired') {
    await db.pushSubscription.deleteMany({where:{id:subscriptionId, endpoint:job.endpoint}});
  } else if (result === 'retry' && attempts < 8) {
    const delay = Math.min(3600, 15 * 2 ** (attempts-1));
    await db.pushDelivery.updateMany({where,data:{nextAt:new Date(Date.now()+delay*1000)}});
  } else {
    if (result === 'retry') console.warn('Push delivery exhausted after eight attempts');
    await db.pushDelivery.deleteMany({where});
  }
  return result;
}

// Claims are atomic across Vercel instances. A failed worker releases its lease automatically.
export async function drainPushQueue(budgetMs=12000) {
  const deadline=Date.now()+budgetMs;
  let processed=0;
  if (!pushConfig()) return {configured:false, processed};
  do {
    const jobs=await db.$queryRaw<Delivery[]>`
      WITH due AS (
        SELECT "notificationId","subscriptionId" FROM "PushDelivery"
        WHERE "nextAt" <= now() ORDER BY "nextAt" LIMIT 12 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE "PushDelivery" d SET "nextAt"=now()+interval '90 seconds', attempts=d.attempts+1
        FROM due WHERE d."notificationId"=due."notificationId" AND d."subscriptionId"=due."subscriptionId"
        RETURNING d.*
      )
      SELECT c.*,s.endpoint,s.auth,s.p256dh,n.type,coalesce(p."mutedTypes",'[]') AS muted,
        (c."createdAt">now()-interval '24 hours' AND s."authVersion"=u."authVersion" AND
         s."deletedAt" IS NULL AND coalesce(p.push,true) AND public.gradeup_push_recipient(n,u)) AS allowed
      FROM claimed c JOIN "PushSubscription" s ON s.id=c."subscriptionId"
      JOIN "User" u ON u.id=s."userId"
      JOIN "Notification" n ON n.id=c."notificationId"
      LEFT JOIN "NotificationPreference" p ON p."userId"=u.id`;
    await Promise.all(jobs.map(dispatch));
    processed+=jobs.length;
    if (jobs.length<12) break;
  } while(Date.now()<deadline);
  return {configured:true,processed};
}
