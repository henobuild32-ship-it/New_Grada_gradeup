import { db } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';

export async function officialYear(schoolId: string, year?: string) {
  const row = await db.schoolYear.findFirst({
    where: { schoolId, deletedAt: null, ...(year ? { year } : { status: { in: ['OPEN', 'LOCKED'] } }) },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) throw new ApiError('Année scolaire introuvable.', 409, 'YEAR_NOT_FOUND');
  return row;
}

export function officialGrades(schoolYearId: string, term?: string) {
  const keys: Record<string,string[]> = { '1': ['1','T1','P1','P2','EX1'], '2': ['2','T2','P3','P4','EX2'], '3': ['3','T3'] };
  return { schoolYearId, status: 'VALIDATED', deletedAt: null,
    ...(term ? { trimester: { in: keys[term] ?? [term] } } : {}) };
}

export async function attendanceWindows(schoolId: string, year: {id:string; year:string}, term: number) {
  const periods = await db.period.findMany({where:{schoolId, schoolYearId: year.id, trimester:term, deletedAt:null}});
  if (periods.length) return periods.map(p=>({date:{gte:p.startDate.slice(0,10),lte:p.endDate.slice(0,10)}}));
  const [start,end] = year.year.split('-');
  const dates = [start+'-09-01',end+'-01-01',end+'-04-01',end+'-07-01',end+'-09-01'];
  return [{ date: {gte:dates[term-1],lt:dates[term]} }];
}
