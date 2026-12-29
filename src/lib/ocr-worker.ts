import {copyFile,mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorker} from 'tesseract.js';

// The two packaged languages live in separate modules. Tesseract needs one directory.
export async function createGradeUpWorker(){
  const dir=await mkdtemp(join(tmpdir(),'gradeup-ocr-'));
  const langs=['fra','eng'];
  try {
    for (const code of langs){
      const file=code+'.traineddata.gz';
      await copyFile(join(process.cwd(),'node_modules','@tesseract.js-data',code,'4.0.0_best_int',file),join(dir,file));
    }
    // Un démarrage incomplet du worker ne doit pas bloquer la requête jusqu’au délai Vercel.
    const loading = createWorker(langs,undefined,{langPath:dir,cacheMethod:'none',logger:()=>undefined,errorHandler:()=>undefined});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        loading,
        new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('Le service OCR ne démarre pas. Réessayez avec une seule page.')),15000);
        }),
      ]);
    } catch(error) {
      void loading.then(worker=>worker.terminate()).catch(()=>undefined);
      throw error;
    } finally {clearTimeout(timer);}
  } finally {
    await Promise.all(langs.map(code=>unlink(join(dir,code+'.traineddata.gz')).catch(()=>undefined)));
    await rmdir(dir).catch(()=>undefined);
  }
}
