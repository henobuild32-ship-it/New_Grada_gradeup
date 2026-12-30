import {cardPriceCdf} from '@/lib/card-price';
import {cardPayment,paidCard,validCard} from '@/lib/card-validity';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';
import { ApiError, handleApiError } from '@/lib/api/errors';
import { auditFromRequest } from '@/lib/api/audit';
import { parseOrThrow, paymentSchema } from '@/lib/validation/entities';
import { assignReceiptNumber } from '@/lib/business/rules';

const STUDENT_CARD_PAYMENT_LABEL = 'Carte scolaire';
const IDEMPOTENCY_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function withoutIdempotencyKey<T extends { idempotencyKey?: string | null }>(payment: T) {
  const { idempotencyKey: _idempotencyKey, ...publicPayment } = payment;
  return publicPayment;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateRequestActive(request);
    if (!['CAISSIER', 'LECTEUR'].includes(auth.role)) {
      return NextResponse.json({ error: 'Accès non autorisé' }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    // Multi-tenant : l'école vient TOUJOURS de la session (query ignorée).
    const schoolId = auth.schoolId;
    const studentId = searchParams.get('studentId');
    const status = searchParams.get('status');
    const month = searchParams.get('month');
    const classId = searchParams.get('classId');

    const querySchoolId = searchParams.get('schoolId');
    if (querySchoolId && querySchoolId !== auth.schoolId) {
      return NextResponse.json({ error: 'schoolId invalide' }, { status: 400 });
    }

    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const where: Record<string, unknown> = { schoolId, deletedAt: null };
    const allowedStatuses = ['paid', 'pending', 'late', 'overdue', 'cancelled'];
    if (status && !allowedStatuses.includes(status)) {
      return NextResponse.json({ error: 'Statut de paiement invalide' }, { status: 400 });
    }

    if (studentId) {
      where.studentId = studentId;
    }
    if (status === 'late' || status === 'overdue') {
      where.OR = [
        { status: 'late' },
        { status: 'pending', createdAt: { lt: cutoff } },
      ];
    } else if (status === 'pending') {
      where.status = 'pending';
      where.createdAt = { gte: cutoff };
    } else if (status) {
      where.status = status;
    }
    if (month) where.month = month;
    if (classId) {
      // Filtrer aux paiements des élèves inscrits dans cette classe
      where.student = { classEnrollments: { some: { classId } } };
    }

    const payments = await db.payment.findMany({
      where,
      include: {
        student: {
          select: {
            id: true,
            fullName: true, matricule:true,
            role: true,
            classEnrollments: { select: { class: { select: { id: true, name: true } } }, take: 1 },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const linked=new Set((await db.installment.findMany({
      where:{schoolId,deletedAt:null,paymentId:{not:null},...(studentId?{studentId}:{})},
      select:{paymentId:true}
    })).map(t=>t.paymentId));
    // GET is read-only: overdue is derived from age and never mutates rows or
    // emits notifications. A scheduled job can persist reminders separately.
    return NextResponse.json({
      payments: payments.map(payment=>({
        ...withoutIdempotencyKey(payment),
        status:payment.status==='pending'&&payment.createdAt<cutoff?'late':payment.status,
        linkedInstallment:linked.has(payment.id)
      })),
    });
  } catch (err: unknown) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Erreur serveur';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateRequestActive(request);
    if (auth.role !== 'CAISSIER') {
      return NextResponse.json({ error: 'Action réservée au caissier ou à la caissière.', code: 'ROLE_FORBIDDEN' }, { status: 403 });
    }

    const body = await request.json();
    const parsed = parseOrThrow(paymentSchema, body);
    parsed.month = parsed.month?.trim();
    const schoolId = auth.schoolId; // forcé : jamais depuis le corps
    const idempotencyKey = request.headers.get('x-idempotency-key');
    if (idempotencyKey && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new ApiError('Clé de synchronisation invalide.', 400, 'INVALID_IDEMPOTENCY_KEY');
    }

    // Vérifier que l'élève appartient à l'école.
    const student = await db.user.findUnique({
      where: { id: parsed.studentId },
      select: { id: true, schoolId: true, parentId: true, fullName: true, cardId:true, cardIssuedDate:true, cardExpiryDate:true, role: true, active: true, deletedAt: true },
    });
    if (!student || student.role !== 'STUDENT' || !student.active || student.deletedAt || student.schoolId !== schoolId) {
      throw new ApiError('Élève introuvable dans votre établissement.', 404, 'STUDENT_NOT_FOUND');
    }

    // Une reprise réseau après perte de réponse renvoie le reçu initial au lieu
    // de créer un deuxième paiement. La clé est unique par établissement.
    if (idempotencyKey) {
      const existing = await db.payment.findFirst({ where: { schoolId, idempotencyKey, deletedAt: null } });
      if (existing) {
        const sameRequest = existing.studentId === parsed.studentId &&
          existing.amount === parsed.amount &&
          existing.status === (parsed.status || 'pending') &&
          (parsed.installmentId ? !!(await db.installment.findFirst({where:{schoolId,id:parsed.installmentId,paymentId:existing.id}})) : existing.month === (parsed.month || '')) &&
          existing.method === (parsed.method || 'cash') &&
          (!parsed.currency || existing.currency === parsed.currency);
        if (!sameRequest) throw new ApiError('Cette clé a déjà servi pour un autre paiement.', 409, 'IDEMPOTENCY_KEY_REUSED');
        return NextResponse.json({ payment: withoutIdempotencyKey(existing) }, { status: 200 });
      }
    }

    const school = await db.school.findUnique({ where: { id: schoolId }, select: { currency: true, academicYear:true } });
    const installment = parsed.installmentId
      ? await db.installment.findFirst({
          where: { id: parsed.installmentId, schoolId, studentId: parsed.studentId, deletedAt: null },
        })
      : null;
    if (parsed.installmentId && !installment) {
      throw new ApiError('Tranche introuvable pour cet élève.', 404, 'INSTALLMENT_NOT_FOUND');
    }
    if (installment && installment.status === 'PAID') {
      throw new ApiError('Cette tranche est déjà réglée.', 409, 'INSTALLMENT_ALREADY_PAID');
    }
    if (installment && parsed.status !== 'paid') {
      throw new ApiError('Une tranche ne peut être clôturée qu’avec un paiement confirmé.', 400, 'INSTALLMENT_REQUIRES_PAID');
    }
    if (installment && (Math.abs(parsed.amount - installment.amount) > 0.009 || (parsed.currency && parsed.currency !== installment.currency))) {
      throw new ApiError('Le montant et la devise doivent correspondre à la tranche sélectionnée.', 400, 'INSTALLMENT_AMOUNT_MISMATCH');
    }

    const currency = parsed.currency || installment?.currency || school?.currency || 'USD';
    if (installment && (parsed.month === STUDENT_CARD_PAYMENT_LABEL || installment.label.trim() === STUDENT_CARD_PAYMENT_LABEL)) {
      throw new ApiError('La carte se règle séparément des échéances.',400,'CARD_NOT_INSTALLMENT');
    }
    if (parsed.month === STUDENT_CARD_PAYMENT_LABEL) {
      if (student.role !== 'STUDENT') throw new ApiError('Le paiement de carte concerne uniquement un élève.', 400, 'CARD_PAYMENT_STUDENT_REQUIRED');
      if (body.cardConfirmed !== true || !school || parsed.status !== 'paid' || currency !== 'CDF' || parsed.amount !== cardPriceCdf()) {
        throw new ApiError('Le paiement de la carte doit correspondre exactement au prix configuré en CDF et être confirmé.', 400, 'CARD_PAYMENT_AMOUNT_MISMATCH');
      }
      const existingCardPayment = await db.payment.findFirst({
        where: { studentId:parsed.studentId,OR:[cardPayment(schoolId,school.academicYear),...(validCard(student)?[{...paidCard(schoolId),cardIssuedDate:student.cardIssuedDate}]:[])] },
        select: { id: true },
      });
      if (existingCardPayment) throw new ApiError('Le paiement de la carte est déjà enregistré pour cet élève.', 409, 'CARD_PAYMENT_ALREADY_RECORDED');
    }
    // Le contrôle de tranche et l'attribution du reçu sont protégés contre les
    // doubles clics/requêtes concurrentes; l'unicité du reçu est également
    // garantie par l'index unique en base.
    let payment: (Awaited<ReturnType<typeof db.payment.create>> & {
      student: { id: string; fullName: string; parentId: string | null };
    }) | null = null;
    let replayed = false;
    let receiptNumber = '';
    for (let attempt = 0; attempt < 5 && !payment; attempt++) {
      receiptNumber = await assignReceiptNumber(schoolId);
      try {
        payment = await db.$transaction(async (tx) => {
          if (parsed.month === STUDENT_CARD_PAYMENT_LABEL && school) {
            await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${student.id} AND "schoolId" = ${schoolId} FOR UPDATE`;
            const latest = await tx.user.findUniqueOrThrow({where:{id:student.id},select:{cardId:true,cardIssuedDate:true,cardExpiryDate:true}});
            const duplicate = await tx.payment.findFirst({
              where: {studentId:student.id,OR:[cardPayment(schoolId,school.academicYear),
                ...(validCard(latest)?[{...paidCard(schoolId),cardIssuedDate:latest.cardIssuedDate}]:[])]},
              select:{id:true,idempotencyKey:true},
            });
            if (duplicate && (!idempotencyKey || duplicate.idempotencyKey !== idempotencyKey))
              throw new ApiError('Le paiement de la carte est déjà enregistré pour cet élève.',409,'CARD_PAYMENT_ALREADY_RECORDED');
          }
          const created = await tx.payment.create({
            data: {
              schoolId,
              studentId: parsed.studentId,
              amount: parsed.amount,
              status: parsed.status || 'pending',
              month: parsed.month || installment?.label || '',
              method: parsed.method || 'cash',
              currency,
              receiptNumber,
              academicYear: parsed.month===STUDENT_CARD_PAYMENT_LABEL ? school?.academicYear||'' : parsed.academicYear || school?.academicYear || '',
              idempotencyKey: idempotencyKey || null,
            },
            include: {
              student: { select: { id: true, fullName: true, parentId: true } },
            },
          });
          if (installment) {
            const claimed = await tx.installment.updateMany({
              where: {
                id: installment.id,
                schoolId,
                studentId: parsed.studentId,
                status: installment.status,
                paymentId: installment.paymentId,
              },
              data: { status: 'PAID', paidAt: new Date(), paymentId: created.id },
            });
            if (claimed.count !== 1) throw new ApiError('Cette tranche vient d’être réglée par une autre opération.', 409, 'INSTALLMENT_ALREADY_PAID');
          }
          return created;
        });
      } catch (error) {
        const uniqueCollision = typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2002';
        if (uniqueCollision && idempotencyKey) {
          const existing = await db.payment.findFirst({ where: { schoolId, idempotencyKey, deletedAt: null }, include: { student: { select: { id: true, fullName: true, parentId: true } } } });
          if (existing) {
            const sameRequest = existing.studentId === parsed.studentId && existing.amount === parsed.amount && existing.status === (parsed.status || 'pending') && (parsed.installmentId ? !!(await db.installment.findFirst({where:{schoolId,id:parsed.installmentId,paymentId:existing.id}})) : existing.month === (parsed.month || '')) && existing.method === (parsed.method || 'cash') && existing.currency === currency;
            if (!sameRequest) throw new ApiError('Cette clé a déjà servi pour un autre paiement.', 409, 'IDEMPOTENCY_KEY_REUSED');
            payment = existing;
            replayed = true;
            break;
          }
        }
        if (!uniqueCollision || attempt === 4) throw error;
      }
    }
    if (!payment) throw new ApiError('Impossible d’attribuer un reçu unique. Réessayez.', 503, 'RECEIPT_NUMBER_UNAVAILABLE');

    if (replayed) return NextResponse.json({ payment: withoutIdempotencyKey(payment) }, { status: 200 });

    // Audit (paiement = action sensible).
    await auditFromRequest(request, {
      schoolId,
      userId: auth.userId,
      action: 'PAYMENT_CREATE',
      entity: 'Payment',
      entityId: payment.id,
      after: {
        studentId: payment.studentId,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status,
        receiptNumber: payment.receiptNumber,
      },
    });

    // Notify student and parent
    try {
      const { notifyUser } = await import('@/services/notifications/notificationEngine');
      const currencyLabel = payment.currency === 'CDF' ? 'FC' : payment.currency;
      const amountStr = `${payment.amount} ${currencyLabel}`;
      const monthStr = payment.month ? ` (${payment.month})` : '';

      // Student
      await notifyUser({
        schoolId,
        userId: payment.studentId,
        senderId: auth.userId,
        title: `💳 Reçu n° ${payment.receiptNumber ?? ''} : ${amountStr}`,
        message: `Paiement enregistré${monthStr}. Statut : ${payment.status === 'paid' ? 'confirmé' : 'non confirmé'}`,
        type: 'PAYMENT',
        priority: 'NORMAL',
        metadata: { paymentId: payment.id, amount: payment.amount },
      }).catch((e) => console.error('[Payment] Student notification error:', e));

      // Parent
      if (payment.student?.parentId) {
        await notifyUser({
          schoolId,
          userId: payment.student.parentId,
          senderId: auth.userId,
          title: `💳 Paiement (${payment.student.fullName})`,
          message: `Paiement de ${amountStr}${monthStr} enregistré (${payment.status === 'paid' ? 'confirmé' : 'non confirmé'}) — reçu ${payment.receiptNumber ?? ''}.`,
          type: 'PAYMENT',
          priority: 'NORMAL',
          metadata: { paymentId: payment.id, amount: payment.amount },
        }).catch((e) => console.error('[Payment] Parent notification error:', e));
      }
    } catch (e) {
      console.error('[Payment] Notification setup error:', e);
    }

    return NextResponse.json({ payment: withoutIdempotencyKey(payment) }, { status: 201 });
  } catch (err: unknown) {
    return handleApiError(err);
  }
}
