'use client';

import {useState,useEffect,useCallback,useRef} from 'react';
import {useAppStore} from '@/lib/store';
import {Button} from '@/components/ui/button';
import {toast} from 'sonner';
import Image from 'next/image';
import {Bell} from 'lucide-react';
import {preparePush,registerPushNotifications,detachDevice,testPush,supportMessage,showOpenAlert,openAlerts,openAlertsKey} from '@/services/notifications/pushRegistration';

export default function NotificationPermissionBanner({inbox=false}:{inbox?:boolean}) {
  const id=useAppStore(s=>s.user?.id);
  const [state,setState]=useState<'hidden'|'ready'|'active'|'blocked'|'busy'|'local'|'starting'>('hidden');
  const [note,setNote]=useState('');
  const operating=useRef(false);
  const dismissedDuringStart=useRef(false);
  const attempt=useRef(0);
  const disabled='gradeup-push-off:'+id;
  const dismissed='gradeup-notifications-dismissed:'+id;
  const check=useCallback(async(interactive=false)=>{
    if(!id || operating.current)return;
    if(!interactive && openAlerts(id)){setState(inbox?'local':'hidden');setNote('');return;}
    const error=supportMessage();
    if(error){setState(inbox?'blocked':'hidden');setNote(error);return;}
    if(!interactive){
      try {
        if(localStorage.getItem(disabled)){
          setState(inbox?'ready':'hidden');setNote('Alertes désactivées sur cet appareil.');return;
        }
        if(!inbox && Notification.permission!=='granted' && sessionStorage.getItem(dismissed)){setState('hidden');return;}
      } catch {}
      if(Notification.permission!=='granted'){preparePush(id);setState('ready');return;}
      if(!navigator.onLine && !inbox){setState('hidden');return;}
    }
    const run=++attempt.current;
    if(interactive)dismissedDuringStart.current=false;
    operating.current=true;
    setState(interactive || inbox?'busy':'hidden');setNote('');
    try{
      if(Notification.permission!=='granted' && await Notification.requestPermission()!=='granted'){
        const message=supportMessage();
        setState(message?'blocked':'ready');setNote(message||'Autorisation non accordée.');return;
      }
      if(run!==attempt.current || useAppStore.getState().user?.id!==id)return;
      if(interactive){
        try{localStorage.removeItem(disabled);localStorage.removeItem(openAlertsKey(id));}catch{}
      }
      if(interactive||inbox)setState('starting');
      const result=await registerPushNotifications(id,interactive);
      if(run!==attempt.current||useAppStore.getState().user?.id!==id)return;
      setNote('');
      if(!result.ok){
        let hidden=false;
        try {hidden=sessionStorage.getItem(dismissed)==='1';}catch{}
        setState(!inbox && (dismissedDuringStart.current||(!interactive&&hidden))?'hidden':'ready');setNote(result.message);return;
      }
      try {localStorage.removeItem(openAlertsKey(id));localStorage.removeItem(disabled);sessionStorage.removeItem(dismissed);}catch{}
      setState(inbox || (interactive&&!dismissedDuringStart.current)?'active':'hidden');
    } catch {setState('ready');setNote('Activation interrompue. Réessayez.');}
    finally{if(run===attempt.current)operating.current=false;}
  },[id,inbox,disabled,dismissed]);
  useEffect(()=>{
    const resume=()=>{if(!document.hidden)void check();};
    resume(); window.addEventListener('online',resume);
    document.addEventListener('visibilitychange',resume);
    return ()=>{window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',resume);};
  },[check]);
  async function local(test:boolean){
    if(!id)return;
    try{
      localStorage.setItem(openAlertsKey(id),'1');
      localStorage.removeItem(disabled);
      setState('local');
      setNote('');
      if(test){
        const shown=await showOpenAlert(id,'test',true);
        toast('GradeUp',{description:'Les alertes fonctionnent dans l’application ouverte.',icon:<Image src="/logo-gradeup-mark.png" alt="GradeUp" width={24} height={24}/>});
        setNote(shown?'Test affiché sur cet appareil.':'Test affiché dans GradeUp.');
      }
    }catch{setNote('Autorisez le stockage local pour enregistrer ce choix.');}
  }
  async function manage(remove:boolean){
    if(operating.current && !(remove && state==='starting'))return;
    attempt.current++;
    operating.current=true;setState('busy');setNote('');
    try{
      if(remove){
        localStorage.setItem(disabled,'1');
        if(id && openAlerts(id))localStorage.removeItem(openAlertsKey(id));
        else await detachDevice();
        setState('ready');setNote('Alertes désactivées sur cet appareil.');
      }else{
        const result=await testPush(id);
        setState('active');
        setNote(result==='received'?'Notification de test reçue sur cet appareil.':'Test envoyé. Vérifiez la réception sur cet appareil.');
      }
    }catch(e){
      const message=e instanceof Error?e.message:'Réessayez.';
      setState(remove || /expiré|Activez les notifications/.test(message)?'ready':'active');
      setNote(message);
    }
    finally{operating.current=false;}
  }
  async function testOpen(){
    if(!id)return;
    toast('GradeUp',{description:'Les alertes fonctionnent dans l’application ouverte.',icon:<Image src="/logo-gradeup-mark.png" alt="GradeUp" width={24} height={24}/>});
    await showOpenAlert(id,'test',true);
  }
  if(state==='hidden')return null;
  return <section aria-label="Notifications sur cet appareil" className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-blue-950 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-50">
    <div className="min-w-0 flex-1 basis-52">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><Bell className="size-4 shrink-0"/>{state==='starting'?'Alertes actives dans GradeUp ouvert':state==='local'?'Alertes dans GradeUp':state==='active'?'Notifications activées':state==='busy'?'Vérification en cours…':'Notifications sur cet appareil'}</h3>
      {state==='local'&&<p className="mt-1 text-xs leading-5">Les alertes apparaissent quand GradeUp est ouvert. Pour les recevoir après fermeture, activez les notifications dans un navigateur compatible.</p>}
      <p role="status" className="mt-1 break-words text-xs leading-5">{note || (state==='starting'?'Le navigateur prépare la réception après fermeture. Vous pouvez continuer à utiliser GradeUp.':state==='local'?'':state==='active'?'Vous pouvez vérifier la réception avec une alerte de test.':'Recevez les alertes de votre école même quand GradeUp est fermé.')}</p>
    </div>
    <div className="flex max-w-full flex-wrap gap-2 [&_button]:h-auto [&_button]:min-h-11 [&_button]:max-w-full [&_button]:whitespace-normal">
      {inbox && (state==='blocked'||(state==='ready'&&note)) && <Button variant="outline" size="sm" onClick={()=>void local(false)}>Activer dans GradeUp ouvert</Button>}
      {state==='starting'&&<>
        <Button size="sm" onClick={()=>void testOpen()}>Tester dans GradeUp</Button>
        {inbox&&<Button size="sm" variant="ghost" onClick={()=>void manage(true)}>Désactiver</Button>}
      </>}
      {state==='local'&&<>
        <Button size="sm" onClick={()=>void local(true)}>Envoyer un test</Button>
        <Button variant="outline" size="sm" onClick={()=>void check(true)}>Essayer en arrière-plan</Button>
        <Button variant="ghost" size="sm" onClick={()=>void manage(true)}>Désactiver</Button>
      </>}
      {state==='ready' && <Button size="sm" onClick={()=>void check(true)}>{note?'Réessayer':'Activer maintenant'}</Button>}
      {state==='blocked' && <Button size="sm" onClick={()=>void check()}>Vérifier</Button>}
      {state==='active' && <Button size="sm" onClick={()=>void manage(false)}>Envoyer un test</Button>}
      {inbox && state==='active' && <Button size="sm" variant="ghost" onClick={()=>void manage(true)}>Désactiver</Button>}
      {!inbox && state!=='busy' && <Button size="sm" variant="ghost" onClick={()=>{dismissedDuringStart.current=true;try{sessionStorage.setItem(dismissed,'1');}catch{}setState('hidden');}}>{state==='active'||state==='starting'?'Fermer':'Plus tard'}</Button>}
    </div>
  </section>;
}
