import {cardPriceCdf} from '@/lib/card-price';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';


export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateRequestActive(request);
    if (!['ADMIN', 'CAISSIER', 'LECTEUR'].includes(auth.role)) return NextResponse.json({ error: 'Accès non autorisé.' }, { status: 403 });
    const school = await db.school.findFirst({ where: { id: auth.schoolId, deletedAt: null }, select: { id:true } });
    if (!school) return NextResponse.json({ error: 'École introuvable.' }, { status: 404 });
    return NextResponse.json({ priceCdf: cardPriceCdf(), currency: 'CDF' });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Impossible de charger le prix des cartes.' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    await authenticateRequestActive(request);
    return NextResponse.json({ error: 'Le tarif des cartes est fixé par le créateur de GradeUp.' }, { status:403 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Impossible d’enregistrer le prix des cartes.' }, { status: 500 });
  }
}
