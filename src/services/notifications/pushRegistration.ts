const path='/api/notifications/push/subscribe';
export type PushRegistrationResult = {ok:true} | {ok:false;message:string};
const pending=new Map<string, Promise<PushRegistrationResult>>();
let generation=0;
let confirmed: {userId:string;time:number}|undefined;
function bytes(key:string) {
  const base64=key.replace(/-/g,'+').replace(/_/g,'/');
  return Uint8Array.from(atob(base64+'='.repeat((4-base64.length%4)%4)),c=>c.charCodeAt(0));
}
async function timeout<T>(promise:Promise<T>,ms=10000):Promise<T>{
  let timer:number|undefined;
  try {
    return await Promise.race([promise,new Promise<never>((_,reject)=>{
      timer=window.setTimeout(()=>reject(new Error('Le service met trop de temps à répondre. Réessayez.')),ms);
    })]);
  } finally {window.clearTimeout(timer);}
}

async function api(method:string,body?:object) {
  const res=await fetch(path,{method,credentials:'include',cache:'no-store',signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data=await res.json().catch(()=>null);
  if(res.status===409 && data?.renew) return data;
  if(!res.ok || !data || (method!=='GET' && data.success!==true)) throw new Error(data?.error || 'Activation non confirmée par le serveur.');
  return data;
}
export function supportMessage() {
  if(!window.isSecureContext) return 'Ouvrez GradeUp en HTTPS pour activer les alertes.';
  if(!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1)
      ? 'Dans Safari, utilisez Partager puis Sur l’écran d’accueil. Ouvrez ensuite GradeUp depuis son icône.'
      : 'Utilisez un navigateur compatible avec les notifications ou installez GradeUp.';
  }
  if(Notification.permission==='denied')return 'Autorisez les notifications de GradeUp dans les paramètres du navigateur, puis revenez ici.';
  return '';
}
async function register(userId:string,version:number):Promise<PushRegistrationResult>{
  try {
    const problem=supportMessage();
    if(problem || Notification.permission!=='granted')throw new Error(problem||'Autorisez les notifications du navigateur.');
    if(!navigator.onLine)throw new Error('La vérification reprendra au retour de la connexion.');
    const worker=process.env.NODE_ENV==='production'?'/sw.js':'/dev-sw.js';
    const [config,registration]=await Promise.all([api('GET'),timeout((async()=>{
      let r=await navigator.serviceWorker.getRegistration('/');
      if(!r?.active || new URL(r.active.scriptURL).pathname!==worker){
        r=await navigator.serviceWorker.register(worker,{scope:'/',updateViaCache:'none'});
        await navigator.serviceWorker.ready;
      }
      return navigator.serviceWorker.ready;
    })(),20000)]);
    if(!config.enabled) throw new Error('Les alertes push sont désactivées dans vos préférences de compte.');
    const key=bytes(config.publicKey);
    let sub=await timeout(registration.pushManager.getSubscription());
    if(sub?.options.applicationServerKey){
      const current=new Uint8Array(sub.options.applicationServerKey);
      if(current.length!==key.length || !current.every((v,i)=>v===key[i])) {
        await timeout(sub.unsubscribe());sub=null;
      }
    }
    for(let attempt=0;attempt<2;attempt++){
      if(version!==generation)throw new Error('Session terminée.');
      if(!sub){
        const subscribing=registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
        try { sub=await timeout(subscribing,90000); }
        catch (error) {
          // Le fournisseur peut finaliser l’inscription après le délai du navigateur.
          sub=await timeout(registration.pushManager.getSubscription());
          if(!sub) throw error;
        }
      }
      if(version!==generation){await sub.unsubscribe();throw new Error('Session terminée.');}
      const saved=await api('POST',{userId,subscription:sub.toJSON(),publicKey:config.publicKey});
      if(saved.success && version===generation){confirmed={userId,time:Date.now()};return {ok:true};}
      await timeout(sub.unsubscribe());sub=null;
    }
    throw new Error('Impossible de renouveler cet abonnement.');
  }catch(e){
    return {ok:false,message:e instanceof DOMException?'Le navigateur a interrompu l’activation. Vérifiez les autorisations et la connexion.':e instanceof Error?e.message:'Activation interrompue.'};
  }
}
export function registerPushNotifications(userId:string,force=false){
  if(!force && confirmed?.userId===userId && Date.now()-confirmed.time<300000)return Promise.resolve<PushRegistrationResult>({ok:true});
  const current=pending.get(userId);
  if(current)return current;
  const request=register(userId,generation).finally(()=>pending.delete(userId));
  pending.set(userId,request);
  return request;
}
export async function detachDevice(logout=false) {
  generation++;
  confirmed=undefined;
  const disconnect=async()=>{
    const reg=await navigator.serviceWorker?.getRegistration('/');
    if(!reg)return;
    const alerts=typeof reg.getNotifications==='function'?await reg.getNotifications().catch(()=>[]):[];
    alerts.forEach(a=>a.close());
    const sub=await reg.pushManager?.getSubscription();
    if(sub)await sub.unsubscribe();
  };
  const results=await Promise.allSettled([timeout(disconnect(),4000),logout?Promise.resolve():api('DELETE')]);
  if(!logout && results.some(r=>r.status==='rejected')) throw new Error('Retrait incomplet. Vérifiez la connexion et réessayez.');
}
export async function testPush(){await api('PUT');}
