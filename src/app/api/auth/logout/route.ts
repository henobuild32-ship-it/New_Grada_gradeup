import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ACCESS_COOKIE,REFRESH_COOKIE,verifyAccessToken,verifyRefreshToken } from '@/lib/auth/jwt';
import { clearAuthCookies } from '@/lib/auth/session';

export const runtime = 'nodejs';

export async function POST(_req: NextRequest) {
  try {
    const response = NextResponse.json({ ok: true });
    clearAuthCookies(response);
    const device=_req.cookies.get('gradeup_push_device')?.value;
    response.cookies.delete('gradeup_push_device');
    const user=verifyAccessToken(_req.cookies.get(ACCESS_COOKIE)?.value||'') ?? verifyRefreshToken(_req.cookies.get(REFRESH_COOKIE)?.value||'');
    if (device && user) await db.pushSubscription.deleteMany({where:{id:device,userId:user.sub}}).catch(()=>undefined);
    return response;
  } catch (error) {
    console.error('Error in /api/auth/logout:', error);
    return NextResponse.json({ error: 'Erreur interne.' }, { status: 500 });
  }
}
