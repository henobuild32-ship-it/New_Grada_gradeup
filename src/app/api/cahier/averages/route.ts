import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';
import { assertGradePeriodOpen } from '@/lib/academic-closures';
import { recomputeStudentPeriodGrade, periodToTrimester } from '@/lib/grade-service';
import { syncStudentReport } from '@/lib/grade-sync';
import { auditFromRequest } from '@/lib/api/audit';

/**
 * PUT /api/cahier/averages
 * Body: { schoolId, courseId, studentId, period, value }
 *
 * La colonne « Moyenne /20 » du cahier de cotation est modifiable :
 *   • `value` (0..20) remplace le calcul automatique pour la période donnée ;
 *   • `value: null` rétablit le calcul automatique à partir des points.
 *
 * Une période clôturée (séquence P1 → P2 → 1er semestre → P3 → P4 →
 * 2e semestre) refuse toute modification (423).
 */
export async function PUT(request: NextRequest) {
  try {
    const auth = await authenticateRequestActive(request);
    if (!['ADMIN', 'TEACHER'].includes(auth.role)) {
      return NextResponse.json({ error: 'Accès réservé aux professeurs et administrateurs.' }, { status: 403 });
    }
    const body = await request.json();
    const { schoolId, courseId, studentId, period, value } = body;

    if (!schoolId || !courseId || !studentId || !period || typeof period !== 'string') {
      return NextResponse.json({ error: 'schoolId, courseId, studentId et period sont requis.' }, { status: 400 });
    }
    if (schoolId !== auth.schoolId) {
      return NextResponse.json({ error: 'Établissement invalide.' }, { status: 403 });
    }

    const course = await db.course.findFirst({
      where: { id: courseId, schoolId, deletedAt: null },
      select: { id: true, teacherId: true, classId: true },
    });
    if (!course) {
      return NextResponse.json({ error: 'Cours introuvable dans cet établissement.' }, { status: 404 });
    }
    if (auth.role === 'TEACHER' && course.teacherId !== auth.userId) {
      return NextResponse.json({ error: 'Vous n’êtes pas le professeur de ce cours.' }, { status: 403 });
    }

    const student = await db.user.findFirst({
      where: {
        id: studentId,
        schoolId,
        role: 'STUDENT',
        active: true,
        deletedAt: null,
        classEnrollments: { some: { classId: course.classId } },
      },
      select: { id: true },
    });
    if (!student) {
      return NextResponse.json({ error: 'Cet élève n’est pas inscrit dans la classe de ce cours.' }, { status: 404 });
    }

    const isReset = value === null || value === undefined || value === '';
    let score = 0;
    if (!isReset) {
      score = Number(value);
      if (!Number.isFinite(score) || score < 0 || score > 20) {
        return NextResponse.json({ error: 'La moyenne doit être comprise entre 0 et 20.' }, { status: 400 });
      }
      score = Math.round(score * 10) / 10;
    }

    const activeYear = await db.schoolYear.findFirst({
      where: { schoolId, status: { not: 'CLOSED' }, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!activeYear) {
      return NextResponse.json({ error: 'Aucune année scolaire active n’est configurée pour cet établissement.' }, { status: 409 });
    }

    // Une période clôturée n'accepte aucune modification.
    try {
      await assertGradePeriodOpen({ schoolId, schoolYearId: activeYear.id, date: new Date(), trimester: period });
    } catch (error: unknown) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Période clôturée' }, { status: 423 });
    }

    const existing = await db.grade.findFirst({
      where: { schoolId, courseId, studentId, trimester: period, schoolYearId: activeYear.id, deletedAt: null },
    });

    if (isReset) {
      // Rétablissement du calcul automatique (seulement si une valeur
      // manuelle était en place).
      if (existing?.manualOverride) {
        await recomputeStudentPeriodGrade({ schoolId, schoolYearId: activeYear.id, courseId, studentId, period });
        void auditFromRequest(request, {
          schoolId,
          userId: auth.userId,
          action: 'UPDATE',
          entity: 'Grade',
          entityId: existing.id,
          before: { score: existing.score, manualOverride: true },
          after: { manualOverride: false },
        });
      }
      return NextResponse.json({ success: true, manualOverride: false });
    }

    const comment = 'Moyenne saisie manuellement';
    if (existing) {
      await db.grade.update({
        where: { id: existing.id },
        data: {
          score,
          maxScore: 20,
          manualOverride: true,
          comment,
          teacherId: course.teacherId,
          evaluationDate: new Date(),
          schoolYearId: activeYear.id,
        },
      });
      void auditFromRequest(request, {
        schoolId,
        userId: auth.userId,
        action: 'UPDATE',
        entity: 'Grade',
        entityId: existing.id,
        before: { score: existing.score, manualOverride: existing.manualOverride },
        after: { score, manualOverride: true },
      });
    } else {
      const created = await db.grade.create({
        data: {
          schoolId,
          courseId,
          studentId,
          teacherId: course.teacherId,
          score,
          maxScore: 20,
          trimester: period,
          period,
          comment,
          manualOverride: true,
          schoolYearId: activeYear.id,
          evaluationDate: new Date(),
        },
      });
      void auditFromRequest(request, {
        schoolId,
        userId: auth.userId,
        action: 'CREATE',
        entity: 'Grade',
        entityId: created.id,
        after: { score, manualOverride: true, trimester: period },
      });
    }

    syncStudentReport(schoolId, studentId, periodToTrimester(period)).catch(() => {});

    return NextResponse.json({ success: true, manualOverride: true, score });
  } catch (error: unknown) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const msg = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
