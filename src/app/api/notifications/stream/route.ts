import { NextRequest } from 'next/server';
import { notificationEmitter } from '@/services/notifications/notificationEmitter';
import { authenticateRequestActive, AuthError, type AuthUser } from '@/lib/auth/authenticate';
import {getNotificationPrefs} from '@/services/notifications/preferences';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const userId = searchParams.get('userId');
  const role = searchParams.get('role');
  const schoolId = searchParams.get('schoolId');

  if (!schoolId) {
    return new Response('schoolId is required', { status: 400 });
  }

  let auth: AuthUser;
  try {
    auth = await authenticateRequestActive(request);
  } catch (error) {
    if (error instanceof AuthError) return new Response(error.message, { status: error.status });
    return new Response('Session invalide', { status: 401 });
  }
  if (auth.userId !== userId || auth.schoolId !== schoolId || auth.role !== role) {
    return new Response('Session invalide', { status: 401 });
  }

  const prefs = await getNotificationPrefs(auth.userId);
  const classIds = new Set<string>();
  if (auth.role === 'STUDENT') {
    const enrollments = await db.enrolledClass.findMany({
      where: {
        userId: auth.userId,
        class: { schoolId: auth.schoolId, deletedAt: null },
      },
      select: { classId: true },
    });
    for (const item of enrollments) classIds.add(item.classId);
  } else if (auth.role === 'TEACHER') {
    const [courses, titulaireClasses] = await Promise.all([
      db.course.findMany({
        where: {
          schoolId: auth.schoolId,
          teacherId: auth.userId,
          deletedAt: null,
        },
        select: { classId: true },
        distinct: ['classId'],
      }),
      db.schoolClass.findMany({
        where: {
          schoolId: auth.schoolId,
          titulaireId: auth.userId,
          deletedAt: null,
        },
        select: { id: true },
      }),
    ]);
    for (const item of courses) classIds.add(item.classId);
    for (const item of titulaireClasses) classIds.add(item.id);
  } else if (auth.role === 'PARENT') {
    const childrenEnrollments = await db.enrolledClass.findMany({
      where: {
        class: { schoolId: auth.schoolId, deletedAt: null },
        user: {
          schoolId: auth.schoolId,
          parentId: auth.userId,
          role: 'STUDENT',active:true,
          deletedAt: null,
        },
      },
      select: { classId: true },
    });
    for (const item of childrenEnrollments) classIds.add(item.classId);
  }

  let cleanup:()=>void=()=>{};
    const responseStream = new ReadableStream({
      cancel(){cleanup()},
    start(controller) {
      const encoder = new TextEncoder();

      // Helper function to write SSE events
      const sendEvent = (data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch (error) {
          cleanup();
        }
      };

      // Send initial connection payload (keepalive / handshake)
      sendEvent({ heartbeat: true, timestamp: new Date().toISOString() });

      // Live notification event handler
      const onNotification = (notification: {
        id?: string;
        type?: string;
        schoolId?: string;
        userId?: string | null;
        targetRole?: string | null;
        targetClassId?: string | null;
      }) => {
        // Multi-tenant check
        if (notification.schoolId !== schoolId || !prefs.inApp || prefs.mutedTypes.includes('*') || prefs.mutedTypes.includes(notification.type || 'INFO')) return;

        // Recipient filtering rules:
        // 1. Direct recipient
        const isDirectRecipient = notification.userId && notification.userId === userId;


        // 2. Broadcast role target (e.g. STUDENT, PARENT, TEACHER)
        const isRoleTarget = notification.targetRole === role &&
          (!notification.targetClassId || notification.targetClassId === '' || classIds.has(notification.targetClassId));

        // 3. Broadcast class target (restricted to class memberships)
        const isClassTarget =
          notification.targetRole === 'CLASS' &&
          typeof notification.targetClassId === 'string' &&
          classIds.has(notification.targetClassId);

        // 4. School-wide broadcast
        const isGlobalBroadcast = (!notification.userId || notification.userId === '') && 
                                  (!notification.targetRole || notification.targetRole === 'ALL');

        if (isDirectRecipient || (!notification.userId && (isRoleTarget || isClassTarget || (isGlobalBroadcast && !notification.targetClassId)))) {
          sendEvent(notification);
        }
      };

      // Register the event listener on the singleton emitter
      notificationEmitter.on('notification', onNotification);

      // Setup a heartbeat interval to keep connection alive (prevent Caddy / Cloudflare / Vercel timeouts)
      const heartbeatInterval = setInterval(() => {
        sendEvent({ heartbeat: true });
      }, 15000);

      // Clean up when the client aborts/closes the SSE stream
      let closed=false;
        const deadline=setTimeout(()=>cleanup(),55000);
        cleanup=()=>{
          if(closed)return;
          closed=true;
          clearTimeout(deadline);
          request.signal.removeEventListener('abort',cleanup);
        clearInterval(heartbeatInterval);
        notificationEmitter.off('notification', onNotification);
        try {
          controller.close();
        } catch {
          // ignore already closed stream errors
        }
      };
        if(request.signal.aborted)cleanup();
        else request.signal.addEventListener('abort',cleanup,{once:true});
      },
    });
    return new Response(responseStream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no', // Disable buffering on Nginx proxies for instant delivery
    },
  });
}
