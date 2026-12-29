import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { setAuthCookies, serializeUser } from '@/lib/auth/session';
import { verifyPassword } from '@/lib/password';
import { rateLimit, clientIp, rateLimitResponse, LOGIN_RATE_LIMIT } from '@/lib/api/rate-limit';

export async function POST(request: NextRequest) {
  try {
    // ====== Rate limiting (brute-force) : max 5 tentatives / 15 min par IP ======
    const rl = rateLimit(`login:${clientIp(request)}`, LOGIN_RATE_LIMIT.limit, LOGIN_RATE_LIMIT.windowMs);
    if (!rl.ok) {
      return NextResponse.json(rateLimitResponse(rl.retryAfterSeconds), {
        status: 429,
        headers: { 'Retry-After': String(rl.retryAfterSeconds) },
      });
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body.password !== 'string' || body.password.length > 128 || [body.email, body.inviteCode, body.fullName].some(field => field != null && typeof field !== 'string')) {
      return NextResponse.json({ error: 'Identifiants invalides.' }, { status: 400 });
    }
    const { inviteCode, fullName, password, email, isAdminLogin } = body;

    let user;
    let school;

    // ====== ADMIN LOGIN : par email de l'école + mot de passe ======
    if (isAdminLogin) {
      if (!email || !password) {
        return NextResponse.json(
          { error: 'Veuillez remplir votre email et mot de passe.' },
          { status: 400 }
        );
      }


      // La seule référence est le mot de passe actuel du compte administrateur.
      const address = { equals: email.trim(), mode: 'insensitive' as const };
      school = await db.school.findFirst({ where: { email: address, deletedAt: null } });
      const include = { school: true, classEnrollments: { include: { class: true } }, children: true };
      const scope = { role: 'ADMIN', deletedAt: null, school: { deletedAt: null } };
      const matches = await db.user.findMany({
        where: { ...scope, email: address, ...(school && { schoolId: school.id }) },
        include, take: 2,
      });
      // Une ancienne école peut utiliser une adresse distincte pour son unique administrateur.
      if (!matches.length && school) {
        matches.push(...await db.user.findMany({ where: { ...scope, schoolId: school.id }, include, take: 2 }));
      }
      if (matches.length !== 1 || !(await verifyPassword(password, matches[0].password))) {
        return NextResponse.json({ error: 'Adresse ou mot de passe incorrect.' }, { status: 401 });
      }
      user = matches[0];
      school = user.school;

    // ====== USER LOGIN : par code école + nom + mot de passe ======
    } else {
      if (!inviteCode || !password || (!email && !fullName)) {
        return NextResponse.json(
          { error: 'Veuillez remplir le code école, le mot de passe et au moins votre email ou votre nom complet.' },
          { status: 400 }
        );
      }

      // Trouver l'école par code d'invitation
      school = await db.school.findUnique({ where: { inviteCode: inviteCode.trim().toUpperCase() } });
      if (!school || school.deletedAt) {
        return NextResponse.json(
          { error: 'Code école invalide. Vérifiez le code fourni par votre administrateur.' },
          { status: 404 }
        );
      }

      // Chercher un utilisateur par email si fourni
      if (email && email.trim()) {
        const normalizedEmail = email.trim().toLowerCase();
        const candidate = await db.user.findFirst({
          where: { schoolId: school.id, active: true, deletedAt: null, email: { equals: normalizedEmail, mode: 'insensitive' } },
          include: {
            school: true,
            classEnrollments: { include: { class: true } },
            children: true,
          },
        });
        if (candidate && (await verifyPassword(password, candidate.password))) {
          user = candidate;
        } else if (candidate && !await verifyPassword(password, candidate.password)) {
          // Email trouvé mais mauvais mot de passe
          return NextResponse.json(
            { error: 'Mot de passe incorrect.' },
            { status: 401 }
          );
        }
      }

      // Si l'email n'a pas permis de trouver l'utilisateur, on tente avec le nom complet
      if (!user && fullName && fullName.trim()) {
        const allUsers = await db.user.findMany({
          where: {
            schoolId: school.id,
            active: true,
            deletedAt: null,
          },
          include: {
            school: true,
            classEnrollments: { include: { class: true } },
            children: true,
          },
        });

        const normalizedInput = fullName.trim().toLowerCase();
        const candidates = allUsers.filter(
          (u) => u.fullName.trim().toLowerCase() === normalizedInput
        );

        for (const candidate of candidates) {
          if (await verifyPassword(password, candidate.password)) {
            user = candidate;
            break;
          }
        }

        if (!user && candidates.length > 0) {
          // Utilisateur trouvé mais mauvais mot de passe
          return NextResponse.json(
            { error: 'Mot de passe incorrect.' },
            { status: 401 }
          );
        }
      }

      if (!user) {
        return NextResponse.json(
          { error: 'Identifiant introuvable. Vérifiez votre nom, email et code école.' },
          { status: 401 }
        );
      }
    }

    // Vérifier que le compte est actif
    if (!user.active) {
      return NextResponse.json(
        { error: 'Votre compte a été désactivé. Contactez l\'administrateur.' },
        { status: 403 }
      );
    }

    // Vérifier le statut d'abonnement de l'école
    // L'admin peut toujours se connecter même si abonnement expiré
    if (user.role !== 'ADMIN') {
      const status = school!.subscriptionStatus;
      const expiry = school!.subscriptionExpiry;
      if (status === 'suspended') {
        return NextResponse.json(
          { error: 'L\'accès à cet établissement est actuellement suspendu. Contactez votre administrateur.' },
          { status: 403 }
        );
      }
      // Seulement bloquer si EXPLICITEMENT 'expired', ignorer la date expirée pour les utilisateurs normaux
      if (status === 'expired') {
        return NextResponse.json(
          { error: 'L\'abonnement de cet établissement a expiré. Contactez votre administrateur.' },
          { status: 403 }
        );
      }
    }

    const resolvedSchool = (user as any).school || school!;
    const response = NextResponse.json({
      user: serializeUser(user, resolvedSchool),
    });
    setAuthCookies(response, user, resolvedSchool);
    return response;
  } catch (error: unknown) {
    console.error('[LOGIN ERROR]', error instanceof Error ? error.name : 'Erreur');
    return NextResponse.json({ error: 'Connexion indisponible. Réessayez dans quelques instants.' }, { status: 500 });
  }
}
