-- GradeUp authenticates with application cookies and accesses its tables via
-- Prisma. Supabase browser clients must never read school records directly.
-- Broadcast channels and the storage schema are independent of these grants.
BEGIN;
SET LOCAL lock_timeout = '8s';
DO $guard$
DECLARE
  tab text;
  client_role text;
BEGIN
  FOREACH tab IN ARRAY ARRAY[
    'School',
    'PublicReview',
    'SchoolYear',
    'User',
    'SchoolClass',
    'HumanitiesSection',
    'HumanitiesOption',
    'EnrolledClass',
    'Course',
    'Lesson',
    'Grade',
    'AcademicClosure',
    'SyncOperation',
    'Homework',
    'Attendance',
    'Submission',
    'Payment',
    'Message',
    'MessageReaction',
    'UserPresence',
    'Notification',
    'Announcement',
    'AnnouncementRead',
    'VideoConference',
    'Participant',
    'Recording',
    'NotificationReceipt',
    'PushDelivery',
    'PushSubscription',
    'AiConversation',
    'AiMemory',
    'AiSearchHistory',
    'PasswordReset',
    'Ressource',
    'Favori',
    'AiMessage',
    'AiDocument',
    'ReportCard',
    'ReportCounter',
    'CourseSchedule',
    'GradeHistory',
    'DeliberationDecision',
    'CalendrierScolaire',
    'Coefficient',
    'PassageHistorique',
    'EPSTCurriculum',
    'DetailedGrade',
    'presences',
    'live_locations',
    'CahierEvaluation',
    'CahierMark',
    'CotationTransmission',
    'TeacherDocument',
    'SchoolTimeSlot',
    'Bulletin',
    'SubjectRule',
    'GradingDecisionRule',
    'Period',
    'Fee',
    'Installment',
    'AbsenceJustification',
    'AuditLog',
    'ConfidentialAccessCode',
    'RateLimitBucket',
    'GradeSnapshot',
    'Conversation',
    'ConversationParticipant',
    'Event',
    'NotificationPreference',
    'AttendanceReport',
    '_prisma_migrations'
  ] LOOP
    IF to_regclass(format('public.%I',tab)) IS NULL THEN
      RAISE EXCEPTION 'Missing GradeUp table %', tab;
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',tab);
    FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT FROM pg_roles WHERE rolname=client_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',tab,client_role);
      END IF;
    END LOOP;
  END LOOP;
END
$guard$;
COMMIT;
