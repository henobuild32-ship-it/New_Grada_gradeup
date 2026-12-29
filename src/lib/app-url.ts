/** Ignore a development URL accidentally retained in the production settings. */
export function appUrl(){
  const fallback='https://gradeupcom.vercel.app';
  try {
    const url=new URL(process.env.NEXT_PUBLIC_APP_URL || fallback);
    if (url.hostname==='gradeup-trho.vercel.app') return fallback;
    if (url.protocol!=='https:' && process.env.NODE_ENV==='production') return fallback;
    return url.origin;
  } catch { return fallback; }
}
