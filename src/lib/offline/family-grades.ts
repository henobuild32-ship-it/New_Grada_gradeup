'use client';

import { useCallback } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getLocalDB } from './db';
import { familyGradeKeys } from '@/lib/family-grades';
import { useEntityListState } from './hooks';
import type { GradeRecord } from './db';
import type { LocalRecord } from './types';

export function useFamilyGrades(schoolId: string, studentId: string, view: string) {
  const storageKey = 'gradeup.year.' + schoolId;
  const year = useLiveQuery(async () => (await getLocalDB().syncMeta.get(storageKey))?.value, [storageKey]);
  const extract = useCallback((data: unknown) => {
    const response = data as { schoolYearId?: string; grades?: Record<string, unknown>[] };
    if (typeof response?.schoolYearId === 'string') {
      void getLocalDB().syncMeta.put({key: storageKey, value: response.schoolYearId}).catch(() => undefined);
    }
    return Array.isArray(response?.grades) ? response.grades : [];
  }, [storageKey]);
  const filter = useCallback((row: LocalRecord) => {
    const grade = row as GradeRecord & {schoolYearId?: string};
    return grade.studentId === studentId && grade.status === 'VALIDATED'
      && typeof year === 'string' && grade.schoolYearId === year
      && familyGradeKeys(view).includes(String(grade.trimester ?? grade.period));
  }, [studentId, year, view]);
  const query = new URLSearchParams({schoolId, studentId, trimester:view, familyView:'1', limit:'1000'});
  return useEntityListState<GradeRecord>('grades', schoolId, {
    remoteUrl: schoolId && studentId ? '/api/grades?' + query : undefined,
    extract, filter,
  });
}
