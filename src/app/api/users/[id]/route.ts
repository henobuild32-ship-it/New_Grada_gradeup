import { setAuthCookies } from '@/lib/auth/session';
import {paidCard,cardPayment} from '@/lib/card-validity';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive } from '@/lib/auth/authenticate';
import { notifyUser } from '@/services/notifications/notificationEngine';
import { hashPassword, verifyPassword } from '@/lib/password';
import { assertSchool } from '@/lib/api/rbac';
import { handleApiError } from '@/lib/api/errors';
import { auditFromRequest } from '@/lib/api/audit';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequestActive(request);
    if (auth.role === 'LECTEUR') {
      return NextResponse.json({ error: 'Le compte Lecteur est en consultation seule.' }, { status: 403 });
    }
    const { id } = await params;

    // Un élève ne voit que son propre profil
    if (auth.role === 'STUDENT' && id !== auth.userId) {
      return NextResponse.json({ error: 'Accès non autorisé' }, { status: 403 });
    }

    // Parent can only view their own profile or their children
    if (auth.role === 'PARENT' && id !== auth.userId) {
      const child = await db.user.findUnique({
        where: { id },
        select: { parentId: true },
      });
      if (!child || child.parentId !== auth.userId) {
        return NextResponse.json({ error: 'Accès non autorisé' }, { status: 403 });
      }
    }

    const user = await db.user.findUnique({
      where: { id },
      include: {
        school: true,
        classEnrollments: {
          include: { class: true },
        },
        children: {omit:{password:true}},
        parent: {omit:{password:true}},
      },
    });

    if (!user) {
      return NextResponse.json({ error: 'Utilisateur introuvable' }, { status: 404 });
    }

    if (user.schoolId !== auth.schoolId) {
      return NextResponse.json({ error: 'Accès non autorisé' }, { status: 403 });
    }

    const {password: _password,...safe}=user;
    const confirmed=user.role!=='STUDENT'||!user.school.studentCardPriceCdf||await db.payment.count({where:{...(user.cardId?{...paidCard(auth.schoolId),cardIssuedDate:user.cardIssuedDate}:cardPayment(auth.schoolId,user.school.academicYear)),studentId:user.id}})>0;
    return NextResponse.json({user:{...safe,cardPaymentConfirmed:confirmed}});
  } catch (err: unknown) {
    return handleApiError(err);
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequestActive(request);
    if (auth.role === 'LECTEUR') {
      return NextResponse.json({ error: 'Le compte Lecteur est en consultation seule.' }, { status: 403 });
    }
    const { id } = await params;

    const isSelf = id === auth.userId;
    const isAdmin = auth.role === 'ADMIN';

    // Seul l'utilisateur lui-même ou un admin peut modifier le profil
    if (!isSelf && !isAdmin) {
      return NextResponse.json({ error: 'Vous ne pouvez modifier que votre propre profil' }, { status: 403 });
    }

    const body = await request.json();
    const { classId, fullName, email, password, newPassword, oldPassword, role, photoUrl, parentId, isTitulaire, titulaireClassIds, gender, birthDate, specialty, qualification, phone, matricule, postName, address, parentPhone } = body;

    const existing = await db.user.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Multi-tenant : même école uniquement
    assertSchool(auth, existing.schoolId);

    const nextEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const changingEmail = email !== undefined && nextEmail !== existing.email.trim().toLowerCase();
    if (changingEmail) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail) || nextEmail.length > 254)
        return NextResponse.json({error:'Adresse e-mail invalide.'},{status:400});
      if (isSelf && (typeof body.emailPassword !== 'string' || !await verifyPassword(body.emailPassword, existing.password)))
        return NextResponse.json({error:'Confirmez le changement d’adresse avec votre mot de passe actuel dans votre profil.'},{status:403});
      const conflict = await db.user.findFirst({
        where:{id:{not:id},active:true,deletedAt:null,email:{equals:nextEmail,mode:'insensitive'},
          OR:[{schoolId:auth.schoolId},{role:existing.role === 'ADMIN' ? 'ADMIN' : {not:'ADMIN'}}]},
        select:{id:true},
      });
      if (conflict) return NextResponse.json({error:'Cette adresse ne peut pas être utilisée pour ce compte.'},{status:409});
    }

    // Gender must be M or F
    if (gender !== undefined && gender !== 'M' && gender !== 'F') {
      return NextResponse.json({ error: 'Le sexe doit être M ou F.' }, { status: 400 });
    }

    // Password change: validate old password
    const changingPassword = newPassword !== undefined || (isAdmin && password !== undefined);
    if (changingPassword && (typeof (newPassword ?? password) !== 'string' || (newPassword ?? password).length < 8 || (newPassword ?? password).length > 128)) {
      return NextResponse.json({ error: 'Utilisez entre 8 et 128 caractères.' }, { status: 400 });
    }
    if (newPassword !== undefined) {
      if (!oldPassword) {
        return NextResponse.json(
          { error: 'L\'ancien mot de passe est requis.' },
          { status: 400 }
        );
      }
      if (!(await verifyPassword(oldPassword, existing.password))) {
        return NextResponse.json(
          { error: 'L\'ancien mot de passe est incorrect.' },
          { status: 401 }
        );
      }

    }

    const roleChanged = isAdmin && role !== undefined && role !== existing.role;
    if (roleChanged && (existing.role === 'LECTEUR' || existing.role === 'CAISSIER' || role === 'LECTEUR' || role === 'CAISSIER')) {
      return NextResponse.json({ error: 'Le rôle Lecteur ou Caissier est géré par son code de confidentialité et ne peut pas être modifié ici.' }, { status: 409 });
    }

    const student = isAdmin && (role ?? existing.role) === 'STUDENT';
    if (student && classId !== undefined && (!classId || typeof classId !== 'string' ||
      !await db.schoolClass.count({where:{id:classId,schoolId:auth.schoolId,deletedAt:null}}))) {
      return NextResponse.json({error:'Classe introuvable dans cette école.'},{status:400});
    }
    if (isAdmin && parentId && (!student || typeof parentId !== 'string' ||
      !await db.user.count({where:{id:parentId,schoolId:auth.schoolId,role:'PARENT',active:true,deletedAt:null}}))) {
      return NextResponse.json({error:'Parent introuvable dans cette école.'},{status:400});
    }
    const user = await db.user.update({
      where: { id },
      data: {
        ...(student && classId && {classEnrollments:{
          deleteMany:{classId:{not:classId}},
          connectOrCreate:{where:{userId_classId:{userId:id,classId}},create:{classId}},
        }}),
        ...(fullName !== undefined && { fullName }),
        ...(photoUrl !== undefined && { photoUrl }),
        ...(gender !== undefined && { gender }),
        ...(birthDate !== undefined && { birthDate }),
        ...(specialty !== undefined && { specialty }),
        ...(qualification !== undefined && { qualification }),
        ...(phone !== undefined && { phone }),
        ...(postName !== undefined && { postName }),
        ...(address !== undefined && { address }),
        ...(parentPhone !== undefined && { parentPhone }),
        ...((changingPassword || changingEmail || roleChanged) && {authVersion:{increment:1}}),
        ...(newPassword !== undefined && { password: await hashPassword(newPassword) }),
        ...(changingEmail && { email: nextEmail }),
        ...(isAdmin && password !== undefined && newPassword === undefined && { password: await hashPassword(password) }),
        ...(isAdmin && role !== undefined && { role }),
        ...(isAdmin && parentId !== undefined && { parentId: parentId || null }),
        ...(isAdmin && isTitulaire !== undefined && { isTitulaire }),
        ...(isAdmin && matricule !== undefined && { matricule }),
      },
      include: {
        school: true,
        classEnrollments: {
          include: { class: true },
        },
        titulaireClasses: true,
      },
    });

    // Synchroniser le titulariat : un professeur peut être titulaire de plusieurs classes
    // (relie SchoolClass.titulaireId à cet utilisateur) — réservé à l'ADMIN
    if (isAdmin && user.role === 'TEACHER' && titulaireClassIds !== undefined) {
      const targetClasses = Array.isArray(titulaireClassIds) ? titulaireClassIds.filter(Boolean) : [];
      if (targetClasses.length > 0) {
        // Vérifier que toutes les classes appartiennent à la même école
        const classes = await db.schoolClass.findMany({
          where: { id: { in: targetClasses }, schoolId: user.schoolId },
          select: { id: true },
        });
        const validIds = classes.map((c) => c.id);
        await db.schoolClass.updateMany({
          where: { titulaireId: user.id },
          data: { titulaireId: null },
        });
        await db.schoolClass.updateMany({
          where: { id: { in: validIds } },
          data: { titulaireId: user.id },
        });
      } else {
        await db.schoolClass.updateMany({
          where: { titulaireId: user.id },
          data: { titulaireId: null },
        });
      }
    }

    // Audit d'un changement de rôle (action sensible)
    if (roleChanged) {
      await auditFromRequest(request, {
        schoolId: auth.schoolId,
        userId: auth.userId,
        action: 'USER_ROLE_CHANGE',
        entity: 'User',
        entityId: id,
        before: { role: existing.role },
        after: { role },
      });
    }

    // Notify the user in real-time that their profile was updated
    try { await notifyUser({
      schoolId: user.schoolId,
      userId: user.id,
      title: 'Profil Modifié 👤',
      message: 'Votre profil GradeUp a été mis à jour avec succès.',
      type: 'PROFILE',
      priority: 'LOW',
      metadata: { userId: user.id },
    }); } catch (e) { console.error('[Users] Notification failed (non-blocking):', e); }

    const {password: _password,...safe}=user;
    const confirmed=user.role!=='STUDENT'||!user.school.studentCardPriceCdf||await db.payment.count({where:{...(user.cardId?{...paidCard(auth.schoolId),cardIssuedDate:user.cardIssuedDate}:cardPayment(auth.schoolId,user.school.academicYear)),studentId:user.id}})>0;
    const response = NextResponse.json({user:{...safe,cardPaymentConfirmed:confirmed}});
    if (isSelf && (changingPassword || changingEmail) && !roleChanged) setAuthCookies(response, user, user.school);
    return response;
  } catch (err: unknown) {
    return handleApiError(err);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequestActive(request);
    if (auth.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Seul un administrateur peut supprimer des utilisateurs' }, { status: 403 });
    }

    const { id } = await params;

    const existing = await db.user.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Utilisateur introuvable' }, { status: 404 });
    }

    // Multi-tenant : un admin ne supprime que des comptes de sa propre école
    assertSchool(auth, existing.schoolId);

    await db.enrolledClass.deleteMany({ where: { userId: id } });
    await db.user.delete({ where: { id } });

    return NextResponse.json({ message: 'Utilisateur supprimé avec succès' });
  } catch (err: unknown) {
    return handleApiError(err);
  }
}
