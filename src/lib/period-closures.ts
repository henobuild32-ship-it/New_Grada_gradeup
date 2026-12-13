/**
 * period-closures.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Séquence imposée des clôtures (secondaire RDC) :
 *
 *   P1 → P2 → 1er semestre → P3 → P4 → 2e semestre
 *
 * Règles :
 *   • Clôturer une étape verrouille cette étape ET toutes celles qui l'ont
 *     précédée (on ne peut plus revenir en arrière) ;
 *   • On ne peut clôturer une étape que si toutes les précédentes le sont déjà ;
 *   • L'examen EX1 est verrouillé avec le 1er semestre, EX2 avec le 2e ;
 *   • Clôturer le 2e semestre clôture donc toute l'année (examens compris).
 *
 * Module PUR : aucune dépendance serveur, utilisé à la fois par l'API
 * (academic-closures) et par les composants côté client.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/** Les6 étapes de clôture, dans l'ordre imposé. */
export const PERIOD_CLOSURE_SEQUENCE = ['P1', 'P2', 'S1', 'P3', 'P4', 'S2'] as const;

export type PeriodClosureKey = (typeof PERIOD_CLOSURE_SEQUENCE)[number];

export const PERIOD_CLOSURE_LABELS: Record<PeriodClosureKey, string> = {
  P1: '1ère période',
  P2: '2ème période',
  S1: '1er semestre',
  P3: '3ème période',
  P4: '4ème période',
  S2: '2ème semestre',
};

/** Une clé de clôture est-elle une étape reconnue de la séquence ? */
export function isPeriodClosureKey(value: string | null | undefined): value is PeriodClosureKey {
  return !!value && (PERIOD_CLOSURE_SEQUENCE as readonly string[]).includes(value);
}

/**
 * Étape (indice dans la séquence) que verrouille une note / une période.
 * Retourne -1 quand la valeur n'appartient pas à la séquence (primaire…).
 * EX1 est verrouillé avec le 1er semestre, EX2 avec le 2e semestre.
 */
export function periodClosureStep(period: string | null | undefined): number {
  switch ((period || '').toUpperCase()) {
    case 'P1':
      return 0;
    case 'P2':
      return 1;
    case 'EX1':
    case 'S1':
      return 2;
    case 'P3':
      return 3;
    case 'P4':
      return 4;
    case 'EX2':
    case 'S2':
      return 5;
    default:
      return -1;
  }
}

export interface ClosureLike {
  scope: string;
  key: string;
}

/**
 * Étape de clôture qui bloque la période demandée (null si la période est
 * ouverte). Une étape plus ancienne ou égale bloque, une étape plus récente non :
 * clôturer P2 ne bloque pas P3, mais clôturer le 1er semestre bloque EX1.
 */
export function periodClosureBlocks(
  closures: ClosureLike[],
  period: string | null | undefined
): PeriodClosureKey | null {
  const step = periodClosureStep(period);
  if (step < 0) return null;
  let blocking: PeriodClosureKey | null = null;
  let blockingStep = Number.POSITIVE_INFINITY;
  for (const closure of closures) {
    if (closure.scope !== 'PERIOD' || !isPeriodClosureKey(closure.key)) continue;
    const closureStep = periodClosureStep(closure.key);
    if (closureStep >= step && closureStep < blockingStep) {
      blocking = closure.key;
      blockingStep = closureStep;
    }
  }
  return blocking;
}

/** Étapes manquantes avant de pouvoir clôturer `key` (contrôle séquentiel). */
export function missingPeriodClosures(
  closures: ClosureLike[],
  key: string
): PeriodClosureKey[] {
  const target = periodClosureStep(key);
  if (target < 0) return [];
  return PERIOD_CLOSURE_SEQUENCE.filter(
    (item) =>
      periodClosureStep(item) < target &&
      !closures.some((closure) => closure.scope === 'PERIOD' && closure.key === item)
  );
}

/** Étapes déjà clôturées après `key` (interdiction de rouvrir un ancrage). */
export function laterPeriodClosures(
  closures: ClosureLike[],
  key: string
): PeriodClosureKey[] {
  const target = periodClosureStep(key);
  if (target < 0) return [];
  return PERIOD_CLOSURE_SEQUENCE.filter(
    (item) =>
      periodClosureStep(item) > target &&
      closures.some((closure) => closure.scope === 'PERIOD' && closure.key === item)
  );
}
