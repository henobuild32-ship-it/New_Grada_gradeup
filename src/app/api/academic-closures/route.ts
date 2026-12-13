import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequest, AuthError } from '@/lib/auth/authenticate';
import {
  isPeriodClosureKey,
  laterPeriodClosures,
  missingPeriodClosures,
  PERIOD_CLOSURE_LABELS,
  PERIOD_CLOSURE_SEQUENCE,
} from '@/lib/period-closures';

const ALLOWED = new Set(['DAY', 'WEEK', 'MONTH', 'SEMESTER', 'TRIMESTER', 'YEAR', 'PERIOD']);

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    const { searchParams } = new URL(req.url);
    const schoolYearId = searchParams.get('schoolYearId');
    if (!schoolYearId) return NextResponse.json({ error: 'schoolYearId requis' }, { status: 400 });
    const closures = await db.academicClosure.findMany({ where: { schoolId: auth.schoolId, schoolYearId }, orderBy: { closedAt: 'desc' } });
    return NextResponse.json({ closures });
  } catch (error: unknown) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!['ADMIN', 'TEACHER'].includes(auth.role)) return NextResponse.json({ error: 'Action réservée aux administrateurs et enseignants.' }, { status: 403 });
    const { schoolYearId, scope, key } = await req.json();
    if (!schoolYearId || !ALLOWED.has(scope) || !key) return NextResponse.json({ error: 'schoolYearId, scope et key sont requis.' }, { status: 400 });
    const schoolYear = await db.schoolYear.findFirst({ where: { id: schoolYearId, schoolId: auth.schoolId }, select: { id: true } });
    if (!schoolYear) return NextResponse.json({ error: 'Année scolaire invalide.' }, { status: 400 });

    // Séquence imposée : P1 → P2 → 1er semestre → P3 → P4 → 2e semestre.
    if (scope === 'PERIOD') {
      if (!isPeriodClosureKey(key)) {
        return NextResponse.json(
          { error: `Étape de clôture inconnue. Étapes autorisées : ${PERIOD_CLOSURE_SEQUENCE.map((item) => PERIOD_CLOSURE_LABELS[item]).join(', ')}.` },
          { status: 400 }
        );
      }
      const existing = await db.academicClosure.findMany({
        where: { schoolId: auth.schoolId, schoolYearId, scope: 'PERIOD' },
        select: { scope: true, key: true },
      });
      const missing = missingPeriodClosures(existing, key);
      if (missing.length > 0) {
        return NextResponse.json(
          { error: `Clôture impossible : clôturez d'abord ${missing.map((item) => PERIOD_CLOSURE_LABELS[item]).join(', ')}.` },
          { status: 409 }
        );
      }
    }

    const closure = await db.academicClosure.upsert({
      where: { schoolId_schoolYearId_scope_key: { schoolId: auth.schoolId, schoolYearId, scope, key } },
      update: { closedById: auth.userId, closedAt: new Date() },
      create: { schoolId: auth.schoolId, schoolYearId, scope, key, closedById: auth.userId },
    });
    return NextResponse.json({ closure });
  } catch (error: unknown) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (auth.role !== 'ADMIN') return NextResponse.json({ error: 'Action réservée aux administrateurs.' }, { status: 403 });
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const schoolYearId = searchParams.get('schoolYearId');
    const scope = searchParams.get('scope');
    const key = searchParams.get('key');

    if (id) {
      const target = await db.academicClosure.findFirst({ where: { id, schoolId: auth.schoolId } });
      if (!target) return NextResponse.json({ error: 'Clôture introuvable.' }, { status: 404 });
      if (target.scope === 'PERIOD') {
        const guard = await periodReopenGuard(target.schoolYearId, target.schoolId, target.key);
        if (guard) return guard;
      }
      await db.academicClosure.deleteMany({ where: { id, schoolId: auth.schoolId } });
    } else if (schoolYearId && scope && key) {
      if (scope === 'PERIOD') {
        const guard = await periodReopenGuard(schoolYearId, auth.schoolId, key);
        if (guard) return guard;
      }
      await db.academicClosure.deleteMany({ where: { schoolId: auth.schoolId, schoolYearId, scope, key } });
    } else {
      return NextResponse.json({ error: 'id ou (schoolYearId, scope, key) requis' }, { status: 400 });
    }
    return NextResponse.json({ message: 'Clôture levée' });
  } catch (error: unknown) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

/** Interdit de rouvrir une étape si une étape suivante est déjà clôturée. */
async function periodReopenGuard(
  schoolYearId: string,
  schoolId: string,
  key: string
): Promise<NextResponse | null> {
  if (!isPeriodClosureKey(key)) return null;
  const closures = await db.academicClosure.findMany({
    where: { schoolId, schoolYearId, scope: 'PERIOD' },
    select: { scope: true, key: true },
  });
  const later = laterPeriodClosures(closures, key);
  if (later.length > 0) {
    return NextResponse.json(
      { error: `Réouverture impossible : rouvrez d'abord ${later.slice().reverse().map((item) => PERIOD_CLOSURE_LABELS[item]).join(', ')}.` },
      { status: 409 }
    );
  }
  return null;
}
