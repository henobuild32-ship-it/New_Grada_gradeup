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

class RenewDevice extends Error{
  expired:boolean;
  constructor(message:string,expired:boolean){super(message);this.expired=expired;}
}

async function api(method:string,body?:object) {
  const res=await fetch(path,{method,credentials:'include',cache:'no-store',signal:AbortSignal.timeout(method==='PUT'?16000:10000),
    headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data=await res.json().catch(()=>null);
  if(method==='PUT' && res.status===409 && data?.renew)throw new RenewDevice(data.error,data.expired===true);
  if(method==='POST' && [400,409].includes(res.status) && data?.renew) return data;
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
function serialize(sub:PushSubscription) {
  const json=sub.toJSON();
  function key(name:'auth'|'p256dh'){
    const raw=sub.getKey?.(name);
    return raw?btoa(String.fromCharCode(...new Uint8Array(raw))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,''):json.keys?.[name];
  }
  return {endpoint:sub.endpoint||json.endpoint,keys:{auth:key('auth'),p256dh:key('p256dh')}};
}

export const openAlertsKey=(id:string)=>'gradeup-open-alerts:'+id;
export function openAlerts(id:string){
  try{return localStorage.getItem(openAlertsKey(id))==='1';}catch{return false;}
}
export async function showOpenAlert(id:string,tag:string,test=false){
  if((!openAlerts(id)&&!pushStarting(id))||!('Notification' in window)||Notification.permission!=='granted')return false;
  try{
    const worker=await navigator.serviceWorker?.getRegistration('/');
    if(!worker?.active||(!openAlerts(id)&&!pushStarting(id)))return false;
    await timeout(worker.showNotification('GradeUp',{
      body:test?'Les alertes sont actives quand GradeUp est ouvert.':'Nouvelle notification. Consultez votre espace GradeUp.',
      tag:'gradeup-open-'+tag,icon:'/logo-gradeup-mark.png',badge:'/logo-gradeup-mark.png'
    }),4000);
    return true;
  }catch{return false;}
}


type Config={publicKey:string;enabled:boolean};
let prepared:{user:string;expires:number;value:Promise<Config>}|undefined;

// Only prepare the authenticated settings. Never request permission or create a
// subscription before the user has granted access.
function configuration(user:string){
  if(prepared?.user===user&&prepared.expires>Date.now())return prepared.value;
  const value:Promise<Config>=api('GET');
  prepared={user,expires:Date.now()+30000,value};
  void value.catch(()=>{if(prepared?.value===value)prepared=undefined;});
  return value;
}
export function preparePush(user:string){
  if(navigator.onLine)void configuration(user);
}
async function readyWorker(){
  const expected=process.env.NODE_ENV==='production'?'/sw.js':'/dev-sw.js';
  const worker=await navigator.serviceWorker.getRegistration('/');
  if(worker?.active && new URL(worker.active.scriptURL).pathname===expected)return worker;
  if(!worker || ![worker.installing,worker.waiting].some(w=>w&&new URL(w.scriptURL).pathname===expected)){
    await navigator.serviceWorker.register(expected,{scope:'/',updateViaCache:'none'});
  }
  return navigator.serviceWorker.ready;
}

// This transient mode lasts only until the provider responds. Unlike the
// explicit "open app only" preference, it allows a retry on the next visit.
const starting=new Set<string>();
export function pushStarting(id:string){return starting.has(id);}
function assertCurrent(version:number){
  if(version!==generation)throw new Error('Activation annulée.');
}

async function register(userId:string,version:number):Promise<PushRegistrationResult>{
  try{
    const problem=supportMessage();
    if(problem || Notification.permission!=='granted')throw new Error(problem||'Autorisez les notifications du navigateur.');
    if(!navigator.onLine)throw new Error('La vérification reprendra au retour de la connexion.');
    const [config,registration]=await Promise.all([configuration(userId),timeout(readyWorker(),10000)]);
    assertCurrent(version);
    if(!config.enabled)throw new Error('Les alertes push sont désactivées dans vos préférences de compte.');
    const key=bytes(config.publicKey);
    const manager=registration.pushManager;
    let sub=await timeout(manager.getSubscription());
    assertCurrent(version);
    if(sub?.options?.applicationServerKey){
      const current=new Uint8Array(sub.options.applicationServerKey);
      if(current.length!==key.length || !current.every((v,i)=>v===key[i])){
        await timeout(sub.unsubscribe());
        sub=null;
      }
    }
    for(let attempt=0;attempt<2;attempt++){
      assertCurrent(version);
      if(!sub){
        // Chrome can take over a minute to provision a fresh profile. Keep
        // this work outside the interactive path, without duplicate retries.
        sub=await timeout(manager.subscribe({userVisibleOnly:true,applicationServerKey:key}),120000);
      }
      assertCurrent(version);
      const saved=await api('POST',{userId,subscription:serialize(sub),publicKey:config.publicKey});
      assertCurrent(version);
      if(saved.success){
        confirmed={userId,time:Date.now()};
        return {ok:true};
      }
      await timeout(sub.unsubscribe());
      sub=null;
    }
    throw new Error('Impossible de renouveler cet abonnement.');
  }catch(e){
    if(version===generation)prepared=undefined;
    return {ok:false,message:e instanceof DOMException?'Le navigateur a interrompu l’activation. Vérifiez les autorisations et la connexion.':e instanceof Error?e.message:'Activation interrompue.'};
  }
}
export function registerPushNotifications(userId:string,force=false){
  if(!force && confirmed?.userId===userId && Date.now()-confirmed.time<300000)return Promise.resolve<PushRegistrationResult>({ok:true});
  const current=pending.get(userId);
  if(current)return current;
  starting.add(userId);
  const request=register(userId,generation).finally(()=>{
    if(pending.get(userId)===request){
      pending.delete(userId);
      starting.delete(userId);
    }
  });
  pending.set(userId,request);
  return request;
}
export async function detachDevice(logout=false) {
  generation++;
  pending.clear();
  starting.clear();
  prepared=undefined;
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

// Correlate with this test only. A late HTTP failure does not invalidate an
// alert that the worker has already displayed on this device.
async function sendTest():Promise<'received'|'sent'>{
  const tag='gradeup-test-'+crypto.randomUUID();
  const worker=navigator.serviceWorker;
  let receive!:()=>void;
  const displayed=new Promise<'received'>(resolve=>{receive=()=>resolve('received');});
  const onMessage=(event:MessageEvent)=>{
    if(event.data?.type==='PUSH_NOTIFICATION_RECEIVED' && event.data.data?.tag===tag)receive();
  };
  worker.addEventListener('message',onMessage);
  try{
    const response=api('PUT',{tag}).then(()=>({sent:true as const}),error=>({sent:false as const,error}));
    const result=await Promise.race([displayed,response]);
    if(result==='received')return result;
    if(result.sent)return 'sent';
    // A worker activated during the test may not yet control this document.
    const registration=await worker.getRegistration('/');
    const notices=await registration?.getNotifications({tag}).catch(()=>[]);
    if(notices?.some(n=>n.tag===tag))return 'received';
    throw result.error;
  }finally{
    worker.removeEventListener('message',onMessage);
  }
}

export async function testPush(userId?:string):Promise<'received'|'sent'>{
  const version=generation;
  try{return await sendTest();}
  catch(error){
    if(!(error instanceof RenewDevice)||!userId)throw error;
    assertCurrent(version);
    confirmed=undefined;
    if(error.expired){
      const registration=await readyWorker();
      const sub=await timeout(registration.pushManager.getSubscription());
      assertCurrent(version);
      if(sub)await timeout(sub.unsubscribe());
    }
    assertCurrent(version);
    const result=await registerPushNotifications(userId,true);
    assertCurrent(version);
    if(!result.ok)throw new Error('Abonnement expiré. '+result.message);
    return sendTest();
  }
}
