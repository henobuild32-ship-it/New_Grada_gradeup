import webpush from 'web-push';
import { validSubscription } from './pushValidation';

const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:gradeupgradeup6@gmail.com';
export function pushConfig() {
  if (!publicKey || !privateKey) return null;
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    return { publicKey };
  } catch { return null; }
}

type Device = { createdAt?:Date; endpoint: string; auth: string; p256dh: string };
export async function sendDevice(device: Device, tag: string, test = false) {
  if (!pushConfig()) return 'retry';
  const subscription = {endpoint: device.endpoint, keys:{auth:device.auth,p256dh:device.p256dh}};
  if (!validSubscription(subscription)) return 'expired';
  // Sensitive content is displayed only after opening an authenticated session.
  const payload = JSON.stringify({
    title: 'GradeUp', tag, icon: '/logo-gradeup-mark.png', badge: '/logo-gradeup-mark.png',
    body: test ? 'Les notifications fonctionnent sur cet appareil.' : 'Vous avez une nouvelle notification. Ouvrez GradeUp pour la consulter.',
    data: {url:'/app'},
  });
  // A newly issued browser endpoint can briefly return 404 before it has
  // propagated. Retry only this explicit rejection, never an ambiguous timeout.
  const fresh=device.createdAt && Date.now()-device.createdAt.getTime()<120000;
  for(let attempt=0;attempt<2;attempt++){
    try{
      await webpush.sendNotification(subscription,payload,{TTL:test?60:3600,timeout:test?7000:12000});
      return 'sent';
    }catch(error){
      const status=(error as {statusCode?:number}).statusCode;
      if(status===404 && fresh && attempt===0){
        await new Promise(resolve=>setTimeout(resolve,1200));
        continue;
      }
      return status===404||status===410?'expired':'retry';
    }
  }
  return 'retry';
}
