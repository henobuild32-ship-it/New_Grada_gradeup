'use client';

import {useState,useEffect,useCallback,useRef} from 'react';
import {useAppStore} from '@/lib/store';
import {Button} from '@/components/ui/button';
import {Bell} from 'lucide-react';
import {registerPushNotifications,detachDevice,testPush,supportMessage} from '@/services/notifications/pushRegistration';

export default function NotificationPermissionBanner({inbox=false}:{inbox?:boolean}) {
  const id=useAppStore(s=>s.user?.id);
  const [state,setState]=useState<'hidden'|'ready'|'active'|'blocked'|'busy'>('hidden');
  const [note,setNote]=useState('');
  const operating=useRef(false);
  const disabled='gradeup-push-off:'+id;
  const dismissed='gradeup-notifications-dismissed:'+id;
  const check=useCallback(async(interactive=false)=>{
    if(!id || operating.current)return;
    const error=supportMessage();
    if(error){setState(inbox?'blocked':'hidden');setNote(error);return;}
    if(!interactive){
      try {
        if(localStorage.getItem(disabled)){
          setState(inbox?'ready':'hidden');setNote('Alertes désactivées sur cet appareil.');return;
        }
        if(!inbox && Notification.permission!=='granted' && sessionStorage.getItem(dismissed)){setState('hidden');return;}
      } catch {}
      if(Notification.permission!=='granted'){setState('ready');return;}
      if(!navigator.onLine && !inbox){setState('hidden');return;}
    }
    operating.current=true;
    setState(interactive || inbox?'busy':'hidden');setNote('');
    try{
      if(Notification.permission!=='granted' && await Notification.requestPermission()!=='granted'){
        const message=supportMessage();
        setState(message?'blocked':'ready');setNote(message||'Autorisation non accordée.');return;
      }
      const waiting=window.setTimeout(()=>setNote('Le navigateur prépare votre abonnement. Vous pouvez continuer à utiliser GradeUp.'),5000);
      const result=await registerPushNotifications(id,interactive).finally(()=>window.clearTimeout(waiting));
      setNote('');
      if(!result.ok){
        let hidden=false;
        try {hidden=sessionStorage.getItem(dismissed)==='1';}catch{}
        setState(!inbox && !interactive && hidden?'hidden':'ready');setNote(result.message);return;
      }
      try {localStorage.removeItem(disabled);sessionStorage.removeItem(dismissed);}catch{}
      setState(inbox || interactive?'active':'hidden');
    } catch {setState('ready');setNote('Activation interrompue. Réessayez.');}
    finally{operating.current=false;}
  },[id,inbox,disabled,dismissed]);
  useEffect(()=>{
    const resume=()=>{if(!document.hidden)void check();};
    resume(); window.addEventListener('online',resume);
    document.addEventListener('visibilitychange',resume);
    return ()=>{window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',resume);};
  },[check]);
  async function manage(remove:boolean){
    if(operating.current)return;
    operating.current=true;setState('busy');setNote('');
    try{
      if(remove){
        localStorage.setItem(disabled,'1');
        await detachDevice();
        setState('ready');setNote('Alertes désactivées sur cet appareil.');
      }else{
        await testPush();setState('active');
        setNote('Test envoyé. Vérifiez la réception sur cet appareil.');
      }
    }catch(e){setState(remove?'ready':'active');setNote(e instanceof Error?e.message:'Réessayez.');}
    finally{operating.current=false;}
  }
  if(state==='hidden')return null;
  return <section aria-label="Notifications sur cet appareil" className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-blue-950 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-50">
    <div className="min-w-0 flex-1 basis-52">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><Bell className="size-4 shrink-0"/>{state==='active'?'Notifications activées':state==='busy'?'Vérification en cours…':'Notifications sur cet appareil'}</h3>
      <p role="status" className="mt-1 break-words text-xs leading-5">{note || (state==='active'?'Vous pouvez vérifier la réception avec une alerte de test.':'Recevez les alertes de votre école même quand GradeUp est fermé.')}</p>
    </div>
    <div className="flex max-w-full flex-wrap gap-2">
      {state==='ready' && <Button size="sm" onClick={()=>void check(true)}>{note?'Réessayer':'Activer maintenant'}</Button>}
      {state==='blocked' && <Button size="sm" onClick={()=>void check()}>Vérifier</Button>}
      {state==='active' && <Button size="sm" onClick={()=>void manage(false)}>Envoyer un test</Button>}
      {inbox && state==='active' && <Button size="sm" variant="ghost" onClick={()=>void manage(true)}>Désactiver</Button>}
      {!inbox && state!=='busy' && <Button size="sm" variant="ghost" onClick={()=>{try{sessionStorage.setItem(dismissed,'1');}catch{}setState('hidden');}}>{state==='active'?'Fermer':'Plus tard'}</Button>}
    </div>
  </section>;
}
