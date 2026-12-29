BEGIN;
-- Existing devices must be confirmed by their next signed-in session.
ALTER TABLE "PushSubscription" ADD COLUMN "authVersion" INTEGER;
CREATE TABLE "PushDelivery" (
  "notificationId" TEXT NOT NULL REFERENCES "Notification"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "subscriptionId" TEXT NOT NULL REFERENCES "PushSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("notificationId","subscriptionId")
);
CREATE INDEX "PushDelivery_nextAt_idx" ON "PushDelivery"("nextAt");
CREATE INDEX "PushDelivery_subscriptionId_idx" ON "PushDelivery"("subscriptionId");
CREATE TABLE "NotificationReceipt" (
  "notificationId" TEXT NOT NULL REFERENCES "Notification"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "readAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("notificationId","userId")
);
CREATE INDEX "NotificationReceipt_userId_idx" ON "NotificationReceipt"("userId");
ALTER TABLE "PushDelivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NotificationReceipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PushSubscription" ENABLE ROW LEVEL SECURITY;

-- A private recipient always takes precedence over the default ALL role.
CREATE FUNCTION public.gradeup_push_recipient(n public."Notification", u public."User")
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT u."schoolId"=n."schoolId" AND u.active AND u."deletedAt" IS NULL AND n."deletedAt" IS NULL
 AND CASE WHEN n."userId" IS NOT NULL THEN u.id=n."userId"
 WHEN n."targetClassId"='' THEN n."targetRole" IN ('ALL',u.role)
 ELSE n."targetRole" IN ('CLASS',u.role) AND EXISTS (
   SELECT 1 FROM "SchoolClass" c WHERE c.id=n."targetClassId" AND c."schoolId"=u."schoolId"
   AND c."deletedAt" IS NULL AND (
     (u.role='STUDENT' AND EXISTS (SELECT 1 FROM "EnrolledClass" e WHERE e."classId"=c.id AND e."userId"=u.id))
     OR (u.role='TEACHER' AND (c."titulaireId"=u.id OR EXISTS (
       SELECT 1 FROM "Course" p WHERE p."teacherId"=u.id AND p."classId"=c.id AND p."schoolId"=u."schoolId" AND p."deletedAt" IS NULL)))
     OR (u.role='PARENT' AND EXISTS (
       SELECT 1 FROM "EnrolledClass" e JOIN "User" s ON s.id=e."userId" WHERE e."classId"=c.id
       AND s."parentId"=u.id AND s."schoolId"=u."schoolId" AND s.role='STUDENT' AND s.active AND s."deletedAt" IS NULL))
   )
 ) END
$$;
CREATE FUNCTION public.gradeup_enqueue_push() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 INSERT INTO "PushDelivery" ("notificationId","subscriptionId")
 SELECT n.id, s.id FROM inserted_notifications n
 JOIN "User" u ON u."schoolId"=n."schoolId" AND (n."userId" IS NULL OR n."userId"=u.id)
 JOIN "PushSubscription" s ON s."userId"=u.id AND s."authVersion"=u."authVersion" AND s."deletedAt" IS NULL
 LEFT JOIN "NotificationPreference" pref ON pref."userId"=u.id
 WHERE coalesce(pref.push,true) AND gradeup_push_recipient(n,u)
 ON CONFLICT DO NOTHING;
 RETURN NULL;
END
$$;
CREATE TRIGGER gradeup_notification_outbox AFTER INSERT ON "Notification"
REFERENCING NEW TABLE AS inserted_notifications FOR EACH STATEMENT EXECUTE FUNCTION public.gradeup_enqueue_push();
REVOKE ALL ON FUNCTION public.gradeup_push_recipient(public."Notification", public."User") FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gradeup_enqueue_push() FROM PUBLIC;
COMMIT;
