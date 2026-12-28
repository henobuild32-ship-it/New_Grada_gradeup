import {officialGrades,officialYear} from '@/lib/business/official-grades';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequest, authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateRequestActive(request);
    if (auth.role !== 'ADMIN' && auth.role !== 'LECTEUR' && auth.role !== 'TEACHER') return NextResponse.json({ error: 'Accès refusé.' }, { status: 403 });
    const { searchParams } = new URL(request.url);
    const schoolId = auth.schoolId;
    const classId = searchParams.get('classId');

    const scope = searchParams.get('scope'); // 'global' pour le récapitulatif consolidé

    if (!schoolId) return NextResponse.json({ error: 'École introuvable' }, { status: 400 });

    const current=await db.schoolYear.findFirst({where:{schoolId,status:{in:['OPEN','LOCKED']},deletedAt:null},orderBy:{createdAt:'desc'}});
    if(!current)return NextResponse.json({classes:[],students:[],recap:null,diagnostics:null,message:'Configurez une année scolaire avant la délibération.'});
    const pupils = { user:{ schoolId, role:'STUDENT' as const, active:true, deletedAt:null } };
    const [start,end] = current.year.split('-');
    const teacherCourses = auth.role === 'TEACHER'
      ? await db.course.findMany({ where: { schoolId, teacherId: auth.userId, deletedAt: null }, select: { classId: true }, distinct: ['classId'] })
      : [];
    const classes = await db.schoolClass.findMany({
      where: { schoolId, deletedAt:null, ...(auth.role === 'TEACHER' ? { OR:[{titulaireId:auth.userId},{id:{in:teacherCourses.map(c=>c.classId)}}] } : {}) },
      include: {
        enrollments: { where:pupils, select: { userId: true, user: { select: { id: true, fullName: true, parentId: true } } } },
      },
      orderBy: { name: 'asc' },
    });

    if (classId && !classes.some((schoolClass) => schoolClass.id === classId)) {
      return NextResponse.json({ error: 'Classe introuvable dans votre établissement.' }, { status: 404 });
    }

    // Analyse détaillée d'une classe précise
    if (classId) {


      const enrolledStudents = await db.enrolledClass.findMany({
        where:{ classId,...pupils },
        include:{ user:{ select:{id:true,fullName:true,gender:true,postName:true,matricule:true,parentId:true,attendanceStudent:{where:{schoolId,deletedAt:null,course:{classId},date:{gte:start+'-09-01',lt:end+'-09-01'}}}} } },
      });

      const allGrades = await db.grade.findMany({
        where: { ...officialGrades(current.id),course:{classId}, studentId: { in: enrolledStudents.map((e) => e.userId) }, schoolId },
        include: { course: { select: { name: true } } },
      });

      const students = enrolledStudents.map((enrolled) => {
        const student = enrolled.user;
        const grades = allGrades.filter((g) => g.studentId === student.id);
        const subjectAverages = new Map<string, { total: number; count: number; maxScore: number }>();
        grades.forEach((g) => {
          const name = g.course.name;
          const existing = subjectAverages.get(name) || { total: 0, count: 0, maxScore: g.maxScore };
          existing.total += g.score;
          existing.count += 1;
          if (g.maxScore > existing.maxScore) existing.maxScore = g.maxScore;
          subjectAverages.set(name, existing);
        });

        const subjectResults: { name: string; average: number; maxScore: number }[] = [];
        let totalScore = 0;
        let totalMax = 0;
        subjectAverages.forEach((val, name) => {
          const avg = val.count > 0 ? val.total / val.count : 0;
          totalScore += avg;
          totalMax += val.maxScore;
          subjectResults.push({ name, average: avg, maxScore: val.maxScore });
        });

        const overallAverage = totalMax > 0 ? (totalScore / totalMax) * 20 : 0;

        const absences = student.attendanceStudent.filter((a) => a.status === 'absent');
        const justifiedAbsences = absences.filter((a) => a.reason && a.reason.length > 0);
        const unjustifiedAbsences = absences.filter((a) => !a.reason || a.reason.length === 0);

        const autoDecision = computeAutoDecision(overallAverage, unjustifiedAbsences.length);

        return {
          studentId: student.id,
          fullName: student.fullName,
          matricule: student.matricule,
          overallAverage: Math.round(overallAverage * 100) / 100,
          subjectResults,
          totalAbsences: absences.length,
          justifiedAbsences: justifiedAbsences.length,
          unjustifiedAbsences: unjustifiedAbsences.length,
          autoDecision,
          hasGrades: grades.length > 0,
          hasReportCard: false,
        };
      });

      return NextResponse.json({ analysis: { classId, studentCount: students.length }, students });
    }

    // Analyse par classe
    const studentIds = [...new Set(classes.flatMap((cls) => cls.enrollments.map((enroll) => enroll.userId)))];
    const allGrades = studentIds.length > 0 ? await db.grade.findMany({
      where: { schoolId, ...officialGrades(current.id), course:{classId:{in:classes.map(c=>c.id)}}, studentId: { in: studentIds } },
      select: { studentId: true, score: true, maxScore: true },
    }) : [];
    const gradeTotals = buildGradeTotals(allGrades);
    const classAnalysis = classes.map((cls) => {
      let passages = 0;
      let redoublements = 0;
      let finsCursus = 0;
      let enAttente = 0;
      let sansNotes = 0;

      for (const enroll of cls.enrollments) {
        const totals = gradeTotals.get(enroll.userId);
        if (!totals || totals.count === 0) {
          sansNotes++;
          enAttente++;
          continue;
        }
        const avg20 = totals.sumMax > 0 ? (totals.sumScore / totals.sumMax) * 20 : 0;
        if (avg20 >= 10) passages++;
        else if (avg20 < 9) redoublements++;
        else enAttente++;
      }

      return { classId: cls.id, className: cls.name, totalStudents: cls.enrollments.length, passages, redoublements, finsCursus, enAttente, sansNotes };
    });

    // Récapitulatif consolidé + diagnostics + transitions planifiées (scope global)
    if (scope === 'global' && auth.role !== 'TEACHER') {
      const existingDecisions = await db.deliberationDecision.findMany({
        where: { schoolId, academicYear:current.year, deletedAt:null },
        select: { studentId: true, classId: true, decision: true },
      });
      const recap = buildSchoolWideRecap(classes, gradeTotals, existingDecisions);
      const diagnostics = await buildDiagnostics(schoolId, classes, gradeTotals);
      return NextResponse.json({ classes:classAnalysis,recap,diagnostics,academicYear:current.year });
    }

    return NextResponse.json({ classes: classAnalysis });
  } catch (error: unknown) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function buildSchoolWideRecap(
  classes: Array<{ id: string; name: string; level: string; cycle: string; section: string; option: string; enrollments: Array<{ userId: string; user: { fullName: string } }> }>,
  gradeTotals: Map<string, GradeTotals>,
  existingDecisions: Array<{ studentId: string; classId: string; decision: string }>
) {
  const byClass: Record<string, { className: string; total: number; promoted: number; redoubling: number; leaving: number }> = {};
  const plannedTransitions: {
    studentId: string; fullName: string; currentClass: string;
    decision: string; targetClass: string | null;
  }[] = [];

  let total = 0;
  let promoted = 0;
  let redoubling = 0;
  let leaving = 0;
  const decisionIndex = indexDecisions(existingDecisions);

  for (const cls of classes) {
    byClass[cls.id] = { className: cls.name, total: 0, promoted: 0, redoubling: 0, leaving: 0 };
    for (const enroll of cls.enrollments) {
      const sid = enroll.userId;
      total++;
      byClass[cls.id].total++;

      const decision = resolveDecision(decisionIndex, sid, cls.id, gradeTotals);
      const norm = normalizeDecision(decision);

      if (norm === 'promoted') {
        promoted++;
        byClass[cls.id].promoted++;
        const next = getNextLevel(cls.level, cls.name, cls.cycle);
        plannedTransitions.push({
          studentId: sid,
          fullName: enroll.user.fullName,
          currentClass: cls.name,
          decision,
          targetClass: next ? classNameForTransition(next, cls.section, cls.option) : null,
        });
      } else if (norm === 'redoubling') {
        redoubling++;
        byClass[cls.id].redoubling++;
        plannedTransitions.push({
          studentId: sid, fullName: enroll.user.fullName, currentClass: cls.name,
          decision, targetClass: cls.name,
        });
      } else if (norm === 'leaving') {
        leaving++;
        byClass[cls.id].leaving++;
        plannedTransitions.push({
          studentId: sid, fullName: enroll.user.fullName, currentClass: cls.name,
          decision, targetClass: null,
        });
      } else {
        // en_deliberation / provisoire -> maintien en attendant délibération
        byClass[cls.id].redoubling++;
        redoubling++;
        plannedTransitions.push({
          studentId: sid, fullName: enroll.user.fullName, currentClass: cls.name,
          decision, targetClass: cls.name,
        });
      }
    }
  }

  return { total, promoted, redoubling, leaving, byClass };
}

async function buildDiagnostics(
  schoolId: string,
  classes: Array<{ id: string; name: string; enrollments: Array<{ userId: string }> }>,
  gradeTotals: Map<string, GradeTotals>
) {
  const reportCards = await db.reportCard.findMany({ where: { schoolId } });
  const studentsWithoutGrades = classes.reduce((count, cls) => count + cls.enrollments.filter((enroll) => !gradeTotals.has(enroll.userId)).length, 0);

  const unvalidatedBulletins = reportCards.filter((rc) => !['validated', 'published'].includes(rc.status)).length;

  const classesIncomplete: string[] = [];
  for (const cls of classes) {
    const withGrades = cls.enrollments.filter((enroll) => gradeTotals.has(enroll.userId)).length;
    if (cls.enrollments.length > 0 && withGrades < cls.enrollments.length) classesIncomplete.push(cls.name);
  }

  const anomalies: string[] = [];
  if (studentsWithoutGrades > 0)
    anomalies.push(`${studentsWithoutGrades} élève(s) sans aucune note enregistrée.`);
  if (unvalidatedBulletins > 0)
    anomalies.push(`${unvalidatedBulletins} bulletin(s) non validé(s).`);
  if (classesIncomplete.length > 0)
    anomalies.push(`Classes avec évaluations incomplètes : ${classesIncomplete.join(', ')}.`);

  return {
    studentsWithoutGrades,
    unvalidatedBulletins,
    classesIncomplete,
    anomalies,
    canClose: anomalies.length === 0,
  };
}

function getCurrentAcademicYear(): string {
  const y = new Date().getFullYear();
  return `${y}-${y + 1}`;
}

function computeAutoDecision(overallAverage: number, unjustifiedAbsences: number): string {
  if (overallAverage >= 10 && unjustifiedAbsences <= 10) return 'passage';
  if (overallAverage < 9) return 'redoublement';
  return 'en_deliberation';
}

type GradeTotals = { sumScore: number; sumMax: number; count: number };

function buildGradeTotals(grades: Array<{ studentId: string; score: number; maxScore: number }>) {
  const totals = new Map<string, GradeTotals>();
  for (const grade of grades) {
    const current = totals.get(grade.studentId) || { sumScore: 0, sumMax: 0, count: 0 };
    current.sumScore += grade.score;
    current.sumMax += grade.maxScore;
    current.count++;
    totals.set(grade.studentId, current);
  }
  return totals;
}

function decisionKey(studentId: string, classId: string) {
  return `${studentId}\0${classId}`;
}

function indexDecisions(decisions: Array<{ studentId: string; classId: string; decision: string }>) {
  const index = new Map<string, string>();
  for (const decision of decisions) {
    const key = decisionKey(decision.studentId, decision.classId);
    if (!index.has(key)) index.set(key, decision.decision);
  }
  return index;
}

// Résout la décision réelle : délibération enregistrée en priorité, sinon auto.
function resolveDecision(
  decisions: Map<string, string>,
  studentId: string,
  classId: string,
  gradeTotals: Map<string, GradeTotals>
): string {
  const recorded = decisions.get(decisionKey(studentId, classId));
  if (recorded) return recorded;
  const totals = gradeTotals.get(studentId);
  if (!totals || totals.count === 0) return 'en_deliberation';
  const avg20 = totals.sumMax > 0 ? (totals.sumScore / totals.sumMax) * 20 : 0;
  return computeAutoDecision(avg20, 0);
}

function normalizeDecision(decision: string): 'promoted' | 'redoubling' | 'leaving' | 'pending' {
  if (decision === 'passage' || decision === 'admis_apres_deliberation') return 'promoted';
  if (decision === 'redoublement' || decision === 'non_admis') return 'redoubling';
  if (decision === 'transfert' || decision === 'abandon' || decision === 'fin_cursus') return 'leaving';
  return 'pending';
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateRequest(request);
    if (auth.role !== 'ADMIN') return NextResponse.json({ error: 'Action réservée aux administrateurs.' }, { status: 403 });
    const body = await request.json();
    const { action, classId, decisions, newAcademicYear } = body;
    const schoolId = auth.schoolId;
    const adminId = auth.userId;

    if (!action || !schoolId || !adminId) {
      return NextResponse.json({ error: 'Missing fields: action, schoolId, adminId' }, { status: 400 });
    }

    if (action === 'lock-year') {
      // Verrouille réellement l'année scolaire active de l'école
      const now = new Date();
      const year = await db.schoolYear.findFirst({
        where: { schoolId, status: 'OPEN' },
        orderBy: { createdAt: 'desc' },
      });
      if (year) {
        await db.schoolYear.update({
          where: { id: year.id },
          data: { status: 'LOCKED', closedAt: now },
        });
      } else {
        return NextResponse.json({error:'Aucune année ouverte à verrouiller.'},{status:409});
      }
      await db.notification.create({
        data: {
          schoolId,
          title: 'Année scolaire verrouillée',
          message: `L'année scolaire a été verrouillée par l'administration. Les saisies de notes et de présences sont suspendues.`,
          type: 'SYSTEM',
          senderId: adminId,
        },
      });
      return NextResponse.json({ success: true, message: 'Année verrouillée' });
    }

    if (action === 'generate-classes' && decisions && newAcademicYear && classId) {
      const currentClass = await db.schoolClass.findFirst({ where: { id: classId,schoolId,deletedAt:null } });
      if (!currentClass) {
        return NextResponse.json({ error: 'Classe introuvable' }, { status: 404 });
      }

      const current = await officialYear(schoolId);
      const target = nextYear(current.year);
      if (!Array.isArray(decisions) || newAcademicYear!==target || !target) return NextResponse.json({error:'Année ou décisions incorrectes.'},{status:400});
      const members = await db.enrolledClass.findMany({where:{classId,user:{schoolId,active:true,role:'STUDENT',deletedAt:null}},select:{userId:true}});
      const ids=new Set(members.map(m=>m.userId));
      if(decisions.some(d=>!ids.has(d.studentId)) || new Set(decisions.map(d=>d.studentId)).size!==decisions.length) return NextResponse.json({error:'Liste des élèves invalide.'},{status:400});
      for (const decision of decisions) {
        const studentId = decision.studentId;
        const status = decision.status;
        const comment = decision.comment || '';

        await db.deliberationDecision.create({
          data: {
            schoolId,
            studentId,
            classId,
            academicYear: current.year,
            decision: status,
            validatedBy: adminId,
            comment,
          },
        });

        // La transition est appliquée une seule fois à la clôture globale.
      }

      await db.notification.create({
        data: {
          schoolId,
          title: 'Classes générées pour la nouvelle année',
          message: `Les classes pour l'année ${newAcademicYear} ont été créées.`,
          type: 'SYSTEM',
          senderId: adminId,
        },
      });

      return NextResponse.json({ success: true, message: 'Décisions enregistrées pour la clôture' });
    }

    // Clôture + transition SCHOOL-WIDE (atomique)
    if (action === 'close-year') {
      const year = await officialYear(schoolId);
      const targetYear = nextYear(year.year);
      if (!targetYear || newAcademicYear!==targetYear || year.status!=='LOCKED') return NextResponse.json({error:'Verrouillez l’année et choisissez l’année suivante : '+targetYear},{status:409});
      const result = await executeSchoolWideTransition(schoolId, adminId, targetYear, year);
      return NextResponse.json({ success: true, ...result });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error: unknown) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function nextYear(year:string) {
  const [a,b]=year.split('-').map(Number);
  return a+1===b ? b+'-'+(b+1) : '';
}
async function executeSchoolWideTransition(schoolId: string, adminId: string, newYear: string, year:{id:string;year:string}) {
  const classes = await db.schoolClass.findMany({
    where: { schoolId,deletedAt:null },
    include: { enrollments: { where:{user:{schoolId,role:'STUDENT',active:true,deletedAt:null}},include: { user: { select: { id: true, fullName: true, parentId: true } } } } },
  });

  const studentIds = classes.flatMap((c) => c.enrollments.map((e) => e.userId));
  const uniqueStudentIds = [...new Set(studentIds)];
  if(uniqueStudentIds.length!==studentIds.length) throw new Error('Corrigez les doubles inscriptions avant de clôturer.');
  const [allGrades, existingDecisions] = await Promise.all([
    uniqueStudentIds.length ? db.grade.findMany({
      where: { schoolId,...officialGrades(year.id), studentId: { in: uniqueStudentIds } },
      select: { studentId: true, score: true, maxScore: true },
    }) : Promise.resolve([]),
    db.deliberationDecision.findMany({
      where: { schoolId, academicYear: year.year, deletedAt: null },
      select: { studentId: true, classId: true, decision: true },
    }),
  ]);
  const gradeTotals = buildGradeTotals(allGrades);
  const decisionIndex = indexDecisions(existingDecisions);

  let promoted = 0;
  let redoubling = 0;
  let leaving = 0;
  const promotedStudents: Array<{ studentId: string; currentClassId: string; targetName: string }> = [];
  const redoublingIds: string[] = [];
  const leavingIds: string[] = [];
  const transitionNotices: Array<{ userId: string; parentId: string | null; fullName: string; label: string }> = [];
  const targetClasses = new Map<string, { name: string; level: string; cycle: string; section: string; option: string; fees: number }>();

  for (const cls of classes) {
    for (const enroll of cls.enrollments) {
      const sid = enroll.userId;
      const decision = resolveDecision(decisionIndex, sid, cls.id, gradeTotals);
      const norm = normalizeDecision(decision);

      if (norm === 'promoted') {
        const next = getNextLevel(cls.level, cls.name, cls.cycle);
        if (!next) {
          leavingIds.push(sid);
          leaving++;
          transitionNotices.push({ userId: sid, parentId: enroll.user.parentId, fullName: enroll.user.fullName, label: 'Fin de cursus (diplômé)' });
          continue;
        }
        const targetName = classNameForTransition(next, cls.section, cls.option);
        if (!targetClasses.has(targetName)) {
          targetClasses.set(targetName, {
            name: targetName,
            level: next.level,
            cycle: next.cycle,
            section: next.cycle === 'Humanites' ? cls.section : '',
            option: next.cycle === 'Humanites' ? cls.option : '',
            fees: cls.fees,
          });
        }
        promotedStudents.push({ studentId: sid, currentClassId: cls.id, targetName });
        promoted++;
        transitionNotices.push({ userId: sid, parentId: enroll.user.parentId, fullName: enroll.user.fullName, label: `Admis(e) en ${targetName}` });
      } else if (norm === 'redoubling') {
        redoublingIds.push(sid);
        redoubling++;
        transitionNotices.push({ userId: sid, parentId: enroll.user.parentId, fullName: enroll.user.fullName, label: 'Non admis(e) - redoublement' });
      } else if (norm === 'leaving') {
        leavingIds.push(sid);
        leaving++;
        transitionNotices.push({ userId: sid, parentId: enroll.user.parentId, fullName: enroll.user.fullName, label: 'Sortie de l\'établissement' });
      } else {
        // en délibération -> maintien en attendant décision définitive
        redoublingIds.push(sid);
        redoubling++;
        transitionNotices.push({ userId: sid, parentId: enroll.user.parentId, fullName: enroll.user.fullName, label: 'Maintien (délibération en attente)' });
      }
    }
  }

  const notificationsCreated=await db.$transaction(async (tx) => {
    const claim=await tx.schoolYear.updateMany({where:{id:year.id,schoolId,status:'LOCKED'},data:{status:'CLOSED'}});
    if(claim.count!==1) throw new Error('Année déjà clôturée.');
  const requestedTargetNames = [...targetClasses.keys()];
  if (requestedTargetNames.length > 0) {
    const existingTargets = await tx.schoolClass.findMany({ where: { schoolId, name: { in: requestedTargetNames } } });
    const existingNames = new Set(existingTargets.map((schoolClass) => schoolClass.name));
    const missingTargets = [...targetClasses.values()].filter((target) => !existingNames.has(target.name));
    if (missingTargets.length > 0) {
      await tx.schoolClass.createMany({ data: missingTargets.map((target) => ({ schoolId, ...target })), skipDuplicates: true });
    }
  }
  const targetClassesByName = requestedTargetNames.length > 0
    ? new Map((await tx.schoolClass.findMany({ where: { schoolId, name: { in: requestedTargetNames } }, select: { id: true, name: true } })).map((cls) => [cls.name, cls.id]))
    : new Map<string, string>();
  const enrollmentsToCreate = promotedStudents.map((student) => {
    const targetId = targetClassesByName.get(student.targetName);
    if (!targetId) throw new Error(`Impossible de créer la classe de transition ${student.targetName}.`);
    return { userId: student.studentId, classId: targetId };
  });

  const recipientIds = [...new Set(transitionNotices.flatMap((notice) => notice.parentId ? [notice.userId, notice.parentId] : [notice.userId]))];
  const preferences = recipientIds.length > 0 ? await tx.notificationPreference.findMany({
    where: { schoolId, userId: { in: recipientIds } },
    select: { userId: true, inApp: true, mutedTypes: true },
  }) : [];
  const preferenceByUser = new Map(preferences.map((preference) => {
    let mutedTypes: string[] = [];
    try { mutedTypes = JSON.parse(preference.mutedTypes || '[]'); } catch { /* Préférence illisible : notification conservée. */ }
    return [preference.userId, { inApp: preference.inApp, muted: mutedTypes.includes('SYSTEM') || mutedTypes.includes('*') }];
  }));
  const notificationRows: Array<{ schoolId: string; userId: string; senderId: string; title: string; message: string; type: string; priority: string; metadata: string; targetRole: string; targetClassId: string }> = [];
  const addNotice = (userId: string, title: string, message: string) => {
    const preference = preferenceByUser.get(userId);
    if (preference && (!preference.inApp || preference.muted)) return;
    notificationRows.push({
      schoolId, userId, senderId: adminId, title, message, type: 'SYSTEM', priority: 'HIGH',
      metadata: JSON.stringify({ logo: '/logo-gradeup.png' }), targetRole: 'ALL', targetClassId: '',
    });
  };
  for (const notice of transitionNotices) {
    addNotice(notice.userId, 'Résultat de fin d’année', `Votre situation pour ${newYear} : ${notice.label}.`);
    if (notice.parentId) addNotice(notice.parentId, `Résultat : ${notice.fullName}`, `Situation de fin d’année de ${notice.fullName} (${newYear}) : ${notice.label}.`);
  }

  const currentYear = year.year;
  const chunks = <T,>(rows: T[], size = 1000) => {
    const result: T[][] = [];
    for (let offset = 0; offset < rows.length; offset += size) result.push(rows.slice(offset, offset + size));
    return result;
  };
    await tx.school.update({where:{id:schoolId},data:{academicYear:newYear}});
    for (const ids of chunks(promotedStudents.map((student) => student.studentId))) {
      await tx.enrolledClass.deleteMany({ where: { userId: { in: ids }, classId: { in: classes.map((cls) => cls.id) } } });
    }
    for (const rows of chunks(enrollmentsToCreate)) {
      await tx.enrolledClass.createMany({ data: rows, skipDuplicates: true });
    }
    for (const ids of chunks(promotedStudents.map((student) => student.studentId))) {
      await tx.user.updateMany({ where: { schoolId, id: { in: ids } }, data: { academicYear: newYear } });
    }
    for (const ids of chunks(redoublingIds)) {
      await tx.user.updateMany({ where: { schoolId, id: { in: ids } }, data: { academicYear: newYear } });
    }
    for (const ids of chunks(leavingIds)) {
      await tx.user.updateMany({ where: { schoolId, id: { in: ids } }, data: { academicYear: newYear, active: false } });
    }
    for (const rows of chunks(notificationRows)) {
      await tx.notification.createMany({ data: rows });
    }
    await tx.schoolYear.upsert({
      where: { schoolId_year: { schoolId, year: currentYear } },
      create: { schoolId, year: currentYear, status: 'CLOSED', closedById: adminId, closedAt: new Date(), transitionData: { newYear, promoted, redoubling, leaving } },
      update: { status: 'CLOSED', closedById: adminId, closedAt: new Date(), transitionData: { newYear, promoted, redoubling, leaving } },
    });
    await tx.schoolYear.create({data:{schoolId,year:newYear,status:'OPEN'}});
  return notificationRows.length;
  }, { maxWait: 10_000, timeout: 180_000 });

  return { newYear, promoted, redoubling, leaving, notificationsCreated };
}

async function applyTransition(
  schoolId: string,
  adminId: string,
  studentId: string,
  classId: string,
  currentClass: { level: string; name: string; cycle: string; section: string; option: string; fees: number },
  status: string,
  newAcademicYear: string,
  comment: string
) {
  const norm = normalizeDecision(status);
  if (norm === 'promoted') {
    const next = getNextLevel(currentClass.level, currentClass.name, currentClass.cycle);
    if (next) {
      const nextName = classNameForTransition(next, currentClass.section, currentClass.option);
      let nextClass = await db.schoolClass.findFirst({ where: { schoolId, name: nextName, level: next.level, cycle: next.cycle } });
      if (!nextClass) nextClass = await db.schoolClass.create({
        data: {
          schoolId,
          name: nextName,
          level: next.level,
          cycle: next.cycle,
          section: next.cycle === 'Humanites' ? currentClass.section : '',
          option: next.cycle === 'Humanites' ? currentClass.option : '',
          fees: currentClass.fees,
        },
      });
      await db.enrolledClass.deleteMany({ where: { userId: studentId, classId } });
      await db.enrolledClass.upsert({
        where: { userId_classId: { userId: studentId, classId: nextClass.id } },
        create: { userId: studentId, classId: nextClass.id },
        update: {},
      });
    }
    await db.user.update({ where: { id: studentId }, data: { academicYear: newAcademicYear } });
  } else if (norm === 'leaving') {
    await db.user.update({ where: { id: studentId }, data: { academicYear: newAcademicYear, active: false } });
  } else {
    // redoubling / pending -> maintien
    await db.user.update({ where: { id: studentId }, data: { academicYear: newAcademicYear } });
  }

  const labelMap: Record<string, string> = {
    passage: 'Admis(e) en classe supérieure',
    admis_apres_deliberation: 'Admis(e) après délibération',
    redoublement: 'Non admis(e) - redoublement',
    non_admis: 'Non admis(e)',
    en_deliberation: 'En délibération (décision provisoire)',
    transfert: 'Transfert vers un autre établissement',
    abandon: 'Abandon scolaire',
    fin_cursus: 'Fin de cursus',
  };
  const statusLabel = labelMap[status] || status;

  await db.notification.create({
    data: {
      schoolId,
      userId: studentId,
      senderId: adminId,
      title: 'Résultat de fin d\'année',
      message: `Votre décision pour ${newAcademicYear} est : ${statusLabel}. ${comment ? `Note : ${comment}` : ''}`,
      type: 'SYSTEM',
      priority: 'HIGH',
    },
  });

  const childUser = await db.user.findUnique({ where: { id: studentId }, select: { parentId: true, fullName: true } });
  if (childUser?.parentId) {
    await db.notification.create({
      data: {
        schoolId,
        userId: childUser.parentId,
        senderId: adminId,
        title: `Résultat de fin d'année : ${childUser.fullName}`,
        message: `La décision pour votre enfant ${childUser.fullName} est : ${statusLabel}. ${comment ? `Note : ${comment}` : ''}`,
        type: 'SYSTEM',
        priority: 'HIGH',
      },
    });
  }
}

function getNextLevel(level: string, name: string, cycle = ''): { name: string; level: string; cycle: string } | null {
  if (/7|8/.test(name.slice(0,1)) || /eb|humanit|second/i.test(level+' '+cycle)) level='Secondaire';
  else if (/prim/i.test(level+' '+cycle)) level='Primaire';
  else if (/mater/i.test(level+' '+cycle)) level='Maternelle';
  else throw new Error('Niveau à configurer pour '+name);
  if (level === 'Primaire') {
    const currentNum = Number(name.trim().match(/^\d+/)?.[0] || 1);
    const nextNum = currentNum + 1;
    if (nextNum > 6) return { name: '7ème EB', level: 'Secondaire', cycle: 'EB' };
    return { name: `${nextNum}ème primaire`, level: 'Primaire', cycle: 'Primaire' };
  }
  if (level === 'Secondaire') {
    const currentNum = Number(name.trim().match(/^\d+/)?.[0] || 1);
    const normalizedCycle = cycle.toLowerCase();
    const isHumanites = /humanit/.test(normalizedCycle) || currentNum < 7;
    if (isHumanites) {
      if (currentNum >= 4) return null;
      const names: Record<number, string> = { 2: '2ème Humanités', 3: '3ème Humanités', 4: '4ème Humanités' };
      return { name: names[currentNum + 1] || `${currentNum + 1}ème`, level: 'Secondaire', cycle: 'Humanites' };
    }
    if (currentNum >= 8) return { name: '1ère Humanités', level: 'Secondaire', cycle: 'Humanites' };
    const nextNum = Math.max(7, currentNum + 1);
    return { name: `${nextNum}ème EB`, level: 'Secondaire', cycle: 'EB' };
  }
  return { name: '1ère', level: 'Primaire', cycle: 'Primaire' };
}

function classNameForTransition(
  next: { name: string; level: string; cycle: string },
  section: string,
  option: string
) {
  if (next.cycle !== 'Humanites' || !section) return next.name;
  return `${next.name} — ${section}${option ? ` · ${option}` : ''}`;
}

function getNextAcademicYear(): string {
  const y = new Date().getFullYear();
  return `${y + 1}-${y + 2}`;
}
