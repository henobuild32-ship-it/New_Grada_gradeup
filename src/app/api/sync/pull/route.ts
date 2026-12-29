import { NextRequest, NextResponse } from 'next/server';
import { gzipSync, constants as zlibConstants } from 'node:zlib';
import { db } from '@/lib/db';
import { authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';
import { SYNC_PULL_PAGE_SIZE } from '@/lib/sync/constants';

/**
 * GET /api/sync/pull?since=<ISO|epoch> — delta par entité, par rôle et
 * par établissement. Retourne les enregistrements modifiés depuis `since`
 * et un nouveau curseur (timestamp serveur).
 *
 * Filtrage par rôle : un élève ne tire que ses données, un parent celles
 * de ses enfants, un prof ses classes/cours, un admin tout l'établissement.
 */

const MAX_OFFSET = 1_000_000;

/**
 * Les réponses de synchro contiennent beaucoup de clés et de valeurs répétées.
 * Les serveurs de production les compressent souvent à la périphérie, mais le
 * serveur Next local ne le fait pas. Compresser ici réduit aussi les transferts
 * sur les réseaux mobiles lents. fetch() décompresse automatiquement côté client.
 */
function syncJson(request: NextRequest, payload: unknown, status = 200): NextResponse {
  // Send only the identity and timestamp of a removed record.
  if(payload && typeof payload==='object' && 'entities' in payload && payload.entities) {
    for(const rows of Object.values(payload.entities) as Record<string,unknown>[][])
      for(let i=0;i<rows.length;i++){
        const {id,schoolId,deletedAt,updatedAt,version}=rows[i];
        if(deletedAt) rows[i]={id,schoolId,deletedAt,updatedAt,version};
      }
  }
  const body = JSON.stringify(payload);
  const acceptsGzip = /(?:^|,)\s*gzip(?:\s*;|\s*,|\s*$)/i.test(request.headers.get('accept-encoding') ?? '');
  if (!acceptsGzip) {
    return NextResponse.json(payload, {
      status,
      headers: { 'vary': 'Accept-Encoding', 'cache-control': 'private, no-store' },
    });
  }

  const compressed = gzipSync(body, { level: zlibConstants.Z_BEST_SPEED });
  return new NextResponse(compressed, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-encoding': 'gzip',
      'vary': 'Accept-Encoding',
      'cache-control': 'private, no-store',
    },
  });
}

function parseSince(raw: string | null): Date | null {
  if (!raw) return null;
  const asNumber = Number(raw);
  if (!Number.isNaN(asNumber) && asNumber > 0) return new Date(asNumber);
  const asDate = new Date(raw);
  return Number.isNaN(asDate.getTime()) ? null : asDate;
}

async function childrenIds(parentId: string, schoolId: string): Promise<string[]> {
  const children = await db.user.findMany({
    where: { parentId, schoolId, role: 'STUDENT', deletedAt: null },
    select: { id: true },
  });
  return children.map((c) => c.id);
}

async function studentClassIds(studentIds: string[], schoolId: string): Promise<string[]> {
  if (studentIds.length === 0) return [];
  const enrollments = await db.enrolledClass.findMany({
    where: { userId: { in: studentIds }, class: { schoolId, deletedAt: null } },
    select: { classId: true },
  });
  return enrollments.map((e) => e.classId);
}

async function teacherClassIds(teacherId: string, schoolId: string): Promise<string[]> {
  const classes = await db.schoolClass.findMany({
    where: {
      schoolId,
      deletedAt: null,
      OR: [{ titulaireId: teacherId }, { courses: { some: { teacherId, schoolId } } }],
    },
    select: { id: true },
  });
  return classes.map((schoolClass) => schoolClass.id);
}

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateRequestActive(request);
    const { searchParams } = new URL(request.url);
    const since = parseSince(searchParams.get('since'));
    const requestedOffset = Number(searchParams.get('offset') ?? '0');
    if (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0 || requestedOffset > MAX_OFFSET) {
      return syncJson(request, { error: 'Décalage de synchronisation invalide.' }, 400);
    }
    const offset = requestedOffset;
    // Keep one upper bound for every page. Updates made during a long initial
    // pull will be picked up by the next delta instead of shifting page offsets.
    const cursor = parseSince(searchParams.get('snapshot')) ?? new Date();
    const pageArgs = { skip: offset, take: SYNC_PULL_PAGE_SIZE + (searchParams.has('entity') ? 1 : 0), orderBy: { id: 'asc' as const } };
    const eventPageArgs = { skip: offset, take: pageArgs.take, orderBy: [{ startsAt: 'asc' as const }, { id: 'asc' as const }] };
    const schoolId = auth.schoolId;
    const role = auth.role;
    const userId = auth.userId;
    const scopedStudentIds = role === 'PARENT' ? await childrenIds(userId, schoolId) : [userId];
    const scopedClassIds = role === 'ADMIN'
      ? []
      : role === 'TEACHER'
        ? await teacherClassIds(userId, schoolId)
        : await studentClassIds(scopedStudentIds, schoolId);
    /** Construit le scope Prisma : where schoolId + updatedAt + deletedAt + extra. */
    const where = (extra: Record<string, unknown> = {}) => ({
      schoolId,
      updatedAt: { ...(since ? { gt: since } : {}), lte: cursor },
      ...(since ? {} : {deletedAt:null}),
      ...extra,
    });

    const entities: Record<string, unknown[]> = {};
    const userSelect = { id:true,schoolId:true,fullName:true,role:true,gender:true,matricule:true,active:true,version:true,updatedAt:true,deletedAt:true };

    const requestedEntity = searchParams.get('entity');
    if (requestedEntity) {
      if (role !== 'ADMIN') {
        return syncJson(request, { error: 'La pagination par entité est réservée à l’administration.' }, 403);
      }
      switch (requestedEntity) {
        case 'users': entities.users = await db.user.findMany({ where: where(), select: { ...userSelect, parentCode: true }, ...pageArgs }); break;
        case 'classes': entities.classes = await db.schoolClass.findMany({ where: where(), ...pageArgs }); break;
        case 'courses': entities.courses = await db.course.findMany({ where: where(), ...pageArgs }); break;
        case 'grades': entities.grades = await db.grade.findMany({ where: where(), ...pageArgs }); break;
        case 'homework': entities.homework = await db.homework.findMany({ where: where(), ...pageArgs }); break;
        case 'attendance': entities.attendance = await db.attendance.findMany({ where: where(), ...pageArgs }); break;
        case 'submissions': entities.submissions = await db.submission.findMany({ where: { schoolId, submittedAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }); break;
        case 'lessons': entities.lessons = await db.lesson.findMany({ where: where(), ...pageArgs }); break;
        case 'bulletins': entities.bulletins = await db.bulletin.findMany({ where: where(), ...pageArgs }); break;
      case 'payments': return syncJson(request,{error:'Données réservées à la caisse.'},403);
        case 'messages': entities.messages = await db.message.findMany({ where: { schoolId, deletedAt: null, OR: [{ senderId: userId }, { recipientId: userId }], createdAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }); break;
        case 'notifications': entities.notifications = await db.notification.findMany({ where: { schoolId, deletedAt: null, OR: [{ userId }, { userId: null, targetRole:{in:['ALL','ADMIN']}, targetClassId:'' }], createdAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }); break;
        case 'schedules': entities.schedules = await db.courseSchedule.findMany({ where: where(), ...pageArgs }); break;
        case 'resources': entities.resources = await db.ressource.findMany({ where: where(), ...pageArgs }); break;
        case 'periods': entities.periods = await db.period.findMany({ where: where(), ...pageArgs }); break;
      case 'fees': return syncJson(request,{error:'Données réservées à la caisse.'},403);
      case 'installments': return syncJson(request,{error:'Données réservées à la caisse.'},403);
        case 'events': entities.events = await db.event.findMany({ where: where(), ...eventPageArgs }); break;
        case 'absenceJustifications': entities.absenceJustifications = await db.absenceJustification.findMany({ where: where(), ...pageArgs }); break;
        case 'gradeSnapshots': entities.gradeSnapshots = await db.gradeSnapshot.findMany({ where: { schoolId, createdAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }); break;
        default: return syncJson(request, { error: 'Entité de synchronisation inconnue.' }, 400);
      }
      const records = entities[requestedEntity] ?? [];
      entities[requestedEntity]=records.slice(0,SYNC_PULL_PAGE_SIZE);
      return syncJson(request, {
        cursor: cursor.toISOString(),
        entityPaging: true,
        hasMore: records.length > SYNC_PULL_PAGE_SIZE,
        entities,
        counts: Object.fromEntries(Object.entries(entities).map(([key, rows]) => [key, rows.length])),
      });
    }

    // L'administrateur synchronise plusieurs entités indépendantes. Les lire
    // en série ajoutait chaque temps SQL au suivant et ralentissait tout le
    // tableau de bord. Le lot garde les mêmes limites et le même périmètre école.
    if (role === 'ADMIN') {
      const [users, classes, courses, grades, homework, attendance, submissions, lessons, bulletins, payments, messages, notifications, schedules, resources, periods, fees, installments, events, absenceJustifications, gradeSnapshots] = await Promise.all([
        db.user.findMany({ where: where(), select: { ...userSelect, parentCode: true }, ...pageArgs }),
        db.schoolClass.findMany({ where: where(), ...pageArgs }),
        db.course.findMany({ where: where(), ...pageArgs }),
        db.grade.findMany({ where: where(), ...pageArgs }),
        db.homework.findMany({ where: where(), ...pageArgs }),
        db.attendance.findMany({ where: where(), ...pageArgs }),
        db.submission.findMany({ where: { schoolId, submittedAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }),
        db.lesson.findMany({ where: where(), ...pageArgs }),
        db.bulletin.findMany({ where: where(), ...pageArgs }),
        [],
        db.message.findMany({ where: { schoolId, deletedAt: null, OR: [{ senderId: userId }, { recipientId: userId }], createdAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }),
        db.notification.findMany({ where: { schoolId, deletedAt: null, OR: [{ userId }, { userId: null, targetRole:{in:['ALL','ADMIN']}, targetClassId:'' }], createdAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }),
        db.courseSchedule.findMany({ where: where(), ...pageArgs }),
        db.ressource.findMany({ where: where(), ...pageArgs }),
        db.period.findMany({ where: where(), ...pageArgs }),
        [],
        [],
        db.event.findMany({ where: where(), ...eventPageArgs }),
        db.absenceJustification.findMany({ where: where(), ...pageArgs }),
        db.gradeSnapshot.findMany({ where: { schoolId, createdAt: { ...(since ? { gt: since } : {}), lte: cursor } }, ...pageArgs }),
      ]);
      Object.assign(entities, { users, classes, courses, grades, homework, attendance, submissions, lessons, bulletins, payments, messages, notifications, schedules, resources, periods, fees, installments, events, absenceJustifications, gradeSnapshots });
      return syncJson(request, {
        cursor: cursor.toISOString(),
        hasMore: Object.values(entities).some((rows) => rows.length === SYNC_PULL_PAGE_SIZE),
        entityPaging: role === 'ADMIN',
        hasMoreEntities: Object.entries(entities)
          .filter(([, rows]) => rows.length === SYNC_PULL_PAGE_SIZE)
          .map(([entity]) => entity),
        entities,
        counts: Object.fromEntries(Object.entries(entities).map(([key, rows]) => [key, rows.length])),
      });
    }

    // Les cours sont lus une fois pour les écrans visibles et les modules qui
    // en dépendent (devoirs, leçons, horaires, remises). Les autres lectures
    // partent en parallèle pour éviter d'additionner les temps SQL.
    const familyYear = role === 'STUDENT' || role === 'PARENT'
      ? await db.schoolYear.findFirst({where:{schoolId,deletedAt:null,status:{in:['OPEN','LOCKED']}},orderBy:{createdAt:'desc'},select:{id:true}})
      : null;
    const courseFilter = role === 'TEACHER' ? { teacherId: userId } : { classId: { in: scopedClassIds } };
    const scopedCourseIdsPromise = db.course
      .findMany({ where: { schoolId, ...courseFilter }, select: { id: true } })
      .then((rows) => rows.map((course) => course.id));
    const coursesPromise = db.course.findMany({
      where: where(role === 'TEACHER' ? { teacherId: userId } : { classId: { in: scopedClassIds } }),
      ...pageArgs,
    });
    const teacherHomeworkIdsPromise = role === 'TEACHER'
      ? scopedCourseIdsPromise.then((courseIds) => db.homework.findMany({
          where: { courseId: { in: courseIds } },
          select: { id: true },
        }).then((rows) => rows.map((homework) => homework.id)))
      : Promise.resolve<string[]>([]);

    const subSince = { submittedAt: { ...(since ? { gt: since } : {}), lte: cursor } };
    const msgSince = { ...(since ? { gt: since } : {}), lte: cursor };
    const notifSince = { ...(since ? { gt: since } : {}), lte: cursor };
    const notificationAudience = {
      OR: [
        { userId },
        {
          userId: null,
          OR: [
            {targetRole:{in:['ALL',role]},targetClassId:''},
            {targetRole:{in:['CLASS',role]},targetClassId:{in:scopedClassIds}},
          ],
        },
      ],
    };
    const snapshotSince = { createdAt: { ...(since ? { gt: since } : {}), lte: cursor } };
    const eventScope = role === 'STUDENT' || role === 'PARENT' || role === 'TEACHER'
      ? { OR: [{ targetType: { not: 'CLASS' } }, { targetClassId: { in: scopedClassIds } }] }
      : {};
    const resourceScope = {
      isPublished: true,
      OR: [
        { visibility: 'PUBLIC', targetRole: { in: ['ALL', role] } },
        { visibility: 'SCHOOL', targetRole: { in: ['ALL', role] } },
        { visibility: 'CLASS', targetRole: { in: ['ALL', role] }, targetClassId: { in: scopedClassIds } },
        { visibility: 'PRIVATE', createdById: userId },
      ],
    };

    const [users, classes, courses, grades, homework, attendance, submissions, lessons, bulletins, payments, messages, notifications, schedules, resources, periods, fees, installments, events, absenceJustifications, gradeSnapshots] = await Promise.all([
      db.user.findMany({
        where: where(role === 'TEACHER'
          ? { OR: [{ id: userId }, { role: 'STUDENT', classEnrollments: { some: { classId: { in: scopedClassIds } } } }] }
          : role === 'PARENT'
            ? { id: { in: scopedStudentIds } }
            : { id: userId }),
        select: userSelect,
        ...pageArgs,
      }),
      db.schoolClass.findMany({ where: where({ id: { in: scopedClassIds } }), ...pageArgs }),
      coursesPromise,
      db.grade.findMany({ where: where(role === 'TEACHER' ? { teacherId: userId } : { studentId: { in: scopedStudentIds },status:'VALIDATED', schoolYearId:familyYear?.id ?? '' }), ...pageArgs }),
      role === 'TEACHER'
        ? db.homework.findMany({ where: where({ teacherId: userId }), ...pageArgs })
        : scopedCourseIdsPromise.then((courseIds) => db.homework.findMany({ where: where({ courseId: { in: courseIds } }), ...pageArgs })),
      db.attendance.findMany({ where: where(role === 'TEACHER' ? { teacherId: userId } : { studentId: { in: scopedStudentIds } }), ...pageArgs }),
      role === 'TEACHER'
        ? teacherHomeworkIdsPromise.then((homeworkIds) => db.submission.findMany({ where: { schoolId, homeworkId: { in: homeworkIds }, ...subSince }, ...pageArgs }))
        : db.submission.findMany({ where: { schoolId, studentId: { in: scopedStudentIds }, ...subSince }, ...pageArgs }),
      role === 'TEACHER'
        ? db.lesson.findMany({ where: where({ teacherId: userId }), ...pageArgs })
        : scopedCourseIdsPromise.then((courseIds) => db.lesson.findMany({ where: where({ courseId: { in: courseIds }, isPublished: true }), ...pageArgs })),
      db.bulletin.findMany({
        where: where(role === 'TEACHER'
          ? { classId: { in: scopedClassIds } }
          : { studentId: { in: scopedStudentIds }, status: 'PUBLISHED' }),
        ...pageArgs,
      }),
      role === 'PARENT'
        ? db.payment.findMany({ where: where({ studentId: { in: scopedStudentIds } }), ...pageArgs })
        : role === 'STUDENT'
          ? db.payment.findMany({ where: where({ studentId: userId }), ...pageArgs })
          : Promise.resolve([]),
      db.message.findMany({ where: { schoolId, deletedAt: null, OR: [{ senderId: userId }, { recipientId: userId }], createdAt: msgSince }, ...pageArgs }),
      db.notification.findMany({ where: { schoolId, deletedAt: null, ...notificationAudience, createdAt: notifSince }, ...pageArgs }),
      scopedCourseIdsPromise.then((courseIds) => db.courseSchedule.findMany({ where: where({ courseId: { in: courseIds } }), ...pageArgs })),
      db.ressource.findMany({ where: where(role === 'ADMIN' ? {} : resourceScope), ...pageArgs }),
      db.period.findMany({ where: where(), ...pageArgs }),
      role==='TEACHER' ? [] : db.fee.findMany({where:where(),...pageArgs}),
      role === 'PARENT'
        ? db.installment.findMany({ where: where({ studentId: { in: scopedStudentIds } }), ...pageArgs })
        : role === 'STUDENT'
          ? db.installment.findMany({ where: where({ studentId: userId }), ...pageArgs })
          : Promise.resolve([]),
      db.event.findMany({ where: where(eventScope), ...eventPageArgs }),
      db.absenceJustification.findMany({
        where: where(role === 'TEACHER'
          ? { OR: [{ student: { classEnrollments: { some: { classId: { in: scopedClassIds } } } } }, { explainedById: userId }] }
          : role === 'PARENT'
            ? { OR: [{ explainedById: userId }, { studentId: { in: scopedStudentIds } }] }
            : { studentId: userId }),
        ...pageArgs,
      }),
      role === 'TEACHER'
        ? db.gradeSnapshot.findMany({ where: { schoolId, student: { classEnrollments: { some: { classId: { in: scopedClassIds } } } }, ...snapshotSince }, ...pageArgs })
        : db.gradeSnapshot.findMany({ where: { schoolId, studentId: { in: scopedStudentIds }, ...snapshotSince }, ...pageArgs }),
    ]);
    Object.assign(entities, { users, classes, courses, grades, homework, attendance, submissions, lessons, bulletins, payments, messages, notifications, schedules, resources, periods, fees, installments, events, absenceJustifications, gradeSnapshots });

    return syncJson(request, {
      cursor: cursor.toISOString(),
      hasMore: Object.values(entities).some((rows) => rows.length === SYNC_PULL_PAGE_SIZE),
      entityPaging: false,
      ...(['STUDENT','PARENT'].includes(role) ? { schoolId, schoolYearId: familyYear?.id ?? '' } : {}),
      entities,
      counts: Object.fromEntries(Object.entries(entities).map(([k, v]) => [k, (v as unknown[]).length])),
    });
  } catch (error: unknown) {
    if (error instanceof AuthError) {
      return syncJson(request, { error: error.message }, error.status);
    }
    const message = error instanceof Error ? error.message : 'Erreur de synchronisation';
    return syncJson(request, { error: message }, 500);
  }
}
