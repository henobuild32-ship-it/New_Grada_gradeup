CREATE TABLE "AttendanceReport" (
 "id" TEXT PRIMARY KEY, "schoolId" TEXT NOT NULL, "teacherId" TEXT NOT NULL,
 "courseId" TEXT NOT NULL, "date" TEXT NOT NULL, "snapshot" JSONB NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AttendanceReport_schoolId_createdAt_idx" ON "AttendanceReport"("schoolId","createdAt");
ALTER TABLE "AttendanceReport" ENABLE ROW LEVEL SECURITY;
