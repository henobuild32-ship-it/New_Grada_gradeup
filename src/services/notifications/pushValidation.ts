// Browser push services only. Never send a server request to an arbitrary URL.
export function validPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/') return false;
    return ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com',
      'web.push.apple.com', 'wns.windows.com'].includes(url.hostname)
      || url.hostname.endsWith('.push.apple.com') || url.hostname.endsWith('.notify.windows.com') || url.hostname.endsWith('.wns.windows.com');
  } catch { return false; }
}

export function validSubscription(input: unknown): input is { endpoint: string; keys: { auth: string; p256dh: string } } {
  if (!input || typeof input !== 'object') return false;
  const {endpoint, keys} = input as {endpoint?: unknown; keys?: Record<string, unknown>};
  if (!validPushEndpoint(endpoint) || typeof keys?.auth !== 'string' || typeof keys.p256dh !== 'string') return false;
  return /^[\w-]{22}$/.test(keys.auth) && /^[\w-]{87}$/.test(keys.p256dh)
    && Buffer.from(keys.p256dh, 'base64url')[0] === 4;
}


function key(raw:unknown,size:number) {
  if(typeof raw!=='string'||raw.length>90||! /^[A-Za-z0-9_+/-]+={0,2}$/.test(raw))return '';
  const bytes=Buffer.from(raw,'base64url');
  const canonical=bytes.toString('base64url');
  if(bytes.length!==size || canonical!==raw.replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_'))return '';
  return canonical;
}

export function normalizeSubscription(input:unknown){
  if(!input||typeof input!=='object')return null;
  const {endpoint,keys}=input as {endpoint?:unknown;keys?:Record<string,unknown>};
  const normalized={endpoint,keys:{auth:key(keys?.auth,16),p256dh:key(keys?.p256dh,65)}};
  return validSubscription(normalized)?normalized:null;
}
