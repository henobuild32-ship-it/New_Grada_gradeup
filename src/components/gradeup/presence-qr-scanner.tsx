'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Loader2, QrCode, WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

import {queueOrFetch} from '@/lib/offline-sync';
interface ScanResult { success: boolean; duplicate?: boolean; user?: { id: string; fullName: string; role: string }; error?: string }
interface Detector { detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>> }
type DetectorWindow = Window & { BarcodeDetector?: new (options: { formats: string[] }) => Detector };

export default function PresenceQrScanner({courseId, onRecorded}:{schoolId:string;courseId?:string;onRecorded:(id?:string)=>void}){
  const [code, setCode] = useState('');

  const [online, setOnline] = useState(true);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [working, setWorking] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanBusyRef = useRef(false);

  const onResult=useRef(onRecorded);
  useEffect(()=>{onResult.current=onRecorded},[onRecorded]);
  const submitCode=useCallback(async(raw:string)=>{
    if(!raw.trim()||working)return;
    setWorking(true);
    try{
      const res=await queueOrFetch('/api/presence/scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:raw.trim(),courseId,scannedAt:Date.now(),replaySafe:true})});
      if(!res){toast.info('Scan enregistré hors ligne. Validation au retour du réseau.');setCode('');return}
      const data:ScanResult=await res.json();
      if(!res.ok)throw Error(data.error||'Pointage non confirmé.');
      setCode('');
      if(data.duplicate)toast.info('Présence déjà enregistrée.');
      else toast.success(data.user?.fullName+' • Présence enregistrée');
      onResult.current(data.user?.id);
    }catch(e){toast.error(e instanceof Error?e.message:'Erreur de pointage')}finally{setWorking(false)}
  },[courseId,working]);
  useEffect(()=>{const update=()=>setOnline(navigator.onLine);update();window.addEventListener('online',update);window.addEventListener('offline',update);return()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update)}},[]);
  useEffect(() => {
    if (!cameraOpen) return;
    let cancelled = false;
    let frame = 0;
    const start = async () => {
      const DetectorCtor = (window as DetectorWindow).BarcodeDetector;

      if (!navigator.mediaDevices?.getUserMedia) { setCameraError('La caméra n’est pas accessible dans ce navigateur.'); return; }
      try {
        const canvas=document.createElement('canvas');
        const fallback=async(video:HTMLVideoElement)=>{
          const jsQR=(await import('jsqr')).default;
          const w=canvas.width=Math.min(video.videoWidth,800),h=canvas.height=Math.round(w*video.videoHeight/video.videoWidth);
          const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
          ctx.drawImage(video,0,0,w,h);
          const qr=jsQR(ctx.getImageData(0,0,w,h).data,w,h);
          return qr?[{rawValue:qr.data}]:[];
        };
        const detector=DetectorCtor?new DetectorCtor({formats:['qr_code']}):null;
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (cancelled) { stream.getTracks().forEach((track) => track.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
        const scan = async () => {
          const video = videoRef.current;
          if (!cancelled && video && video.readyState >= 2 && !scanBusyRef.current) {
            scanBusyRef.current = true;
            try {
            const found = detector?await detector.detect(video).catch(()=>fallback(video)):await fallback(video);
              if (found[0]?.rawValue) {
                setCameraOpen(false);
                await submitCode(found[0].rawValue);
                return;
              }
            } catch { /* frame non lisible; la boucle réessaiera */ }
            finally { scanBusyRef.current = false; }
          }
          if (!cancelled) frame = window.setTimeout(() => void scan(), 250);
        };
        void scan();
      } catch (error) {
        setCameraError(error instanceof Error ? error.message : 'Autorisation caméra refusée.');
      }
    };
    void start();
    return () => {
      cancelled = true;
      window.clearTimeout(frame);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [cameraOpen, submitCode]);

  return <Card>
    <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><QrCode className="size-5" />Pointage par QR</CardTitle><CardDescription>{courseId?'Scannez les cartes des élèves de ce cours.':'Scannez une carte scolaire ou professionnelle.'} Un seul pointage par jour et par cours.</CardDescription></CardHeader>
    <CardContent className="space-y-3">
      {!online && <div role="status" className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"><WifiOff className="size-4" />Hors ligne : les scans seront envoyés à la reconnexion.</div>}
      <div className="flex flex-col gap-2 sm:flex-row"><Input value={code} onChange={(event) => setCode(event.target.value)} placeholder="Coller ou saisir le code de la carte" className="min-h-11" onKeyDown={(event) => { if (event.key === 'Enter') void submitCode(code); }} /><Button className="min-h-11" onClick={() => void submitCode(code)} disabled={working || !code.trim()}>{working ? <Loader2 className="mr-2 size-4 animate-spin" /> : <CheckCircle2 className="mr-2 size-4" />}Pointer</Button><Button variant="outline" className="min-h-11" onClick={() => { setCameraError(''); setCameraOpen((open) => !open); }}>{cameraOpen ? 'Fermer caméra' : <><Camera className="mr-2 size-4" />Scanner</>}</Button></div>
      {cameraOpen && <div className="space-y-2"><video ref={videoRef} playsInline muted className="mx-auto max-h-72 w-full rounded-xl bg-black object-cover" />{cameraError && <p role="alert" className="flex items-start gap-2 text-sm text-amber-800"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{cameraError}</p>}</div>}

    </CardContent>
  </Card>;
}
