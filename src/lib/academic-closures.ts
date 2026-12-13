import { db } from '@/lib/db';
import { periodClosureBlocks, PERIOD_CLOSURE_LABELS } from '@/lib/period-closures';

export type ClosureScope = 'DAY' | 'WEEK' | 'MONTH' | 'TRIMESTER' | 'SEMESTER' | 'YEAR' | 'PERIOD';

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function calendarWeek(date: Date): number {
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date.getTime() - start.getTime()) / 86400000) + 1) / 7);
}

export function closureKey(scope: ClosureScope, date: Date, trimester: string): string {
  const year = date.getUTCFullYear();
  if (scope === 'DAY') return isoDate(date);
  if (scope === 'WEEK') return `${year}-W${String(calendarWeek(date)).padStart(2, '0')}`;
  if (scope === 'MONTH') return `${year}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  if (scope === 'YEAR') return String(year);
  if (scope === 'SEMESTER') return trimester.startsWith('P') || trimester === 'EX1' ? '1' : '2';
  // PERIOD : la clé est portée par la clôture elle-même (P1, P2, S1, P3, P4, S2).
  return trimester;
}

/**
 * Toute écriture de note passe par ici.
 * Deux familles de clôtures sont vérifiées :
 *   1. la séquence P1 → P2 → 1er semestre → P3 → P4 → 2e semestre (scope PERIOD) ;
 *   2. les clôtures calendaires (jour / semaine / mois / trimestre / semestre /
 *      année) saisies dans le calendrier scolaire.
 */
export async function assertGradePeriodOpen(params: {
  schoolId: string;
  schoolYearId?: string | null;
  date: Date;
  trimester: string;
}): Promise<void> {
  const { schoolId, date, trimester } = params;
  const year = params.schoolYearId || (await db.schoolYear.findFirst({
    where: { schoolId, status: { not: 'CLOSED' } },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  }))?.id;
  if (!year) return;

  const scopes: ClosureScope[] = ['DAY', 'WEEK', 'MONTH', 'TRIMESTER', 'SEMESTER', 'YEAR', 'PERIOD'];
  const closures = await db.academicClosure.findMany({
    where: { schoolId, schoolYearId: year, scope: { in: scopes } },
    select: { scope: true, key: true },
  });

  // 1. Séquence des périodes / semestres du secondaire RDC.
  const blockingPeriod = periodClosureBlocks(closures, trimester);
  if (blockingPeriod) {
    const label = PERIOD_CLOSURE_LABELS[blockingPeriod];
    const article = blockingPeriod.startsWith('S') ? 'le' : 'la';
    throw new Error(
      `Cette note est bloquée : ${article} ${label} est clôturée${blockingPeriod === 'S2' ? ' (année scolaire entière)' : ''}.`
    );
  }

  // 2. Clôtures calendaires classiques.
  const blocked = closures.find(
    (item) => item.scope !== 'PERIOD' && item.key === closureKey(item.scope as ClosureScope, date, trimester)
  );
  if (blocked) {
    const labels: Record<string, string> = { DAY: 'jour', WEEK: 'semaine', MONTH: 'mois', TRIMESTER: 'trimestre', SEMESTER: 'semestre', YEAR: 'année' };
    throw new Error(`Cette note est bloquée : la période (${labels[blocked.scope] || blocked.scope}) est clôturée.`);
  }
}

export { calendarWeek };
