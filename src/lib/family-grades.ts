import { isSecondaryClass } from './grade-cycle';

const labels: Record<string, string> = {
  P1: '1re période', P2: '2e période', P3: '3e période', P4: '4e période',
  S1: '1er semestre', S2: '2e semestre',
  '1': '1er trimestre', '2': '2e trimestre', '3': '3e trimestre',
};

export function familyGradeViews(group?: { cycle?: string; level?: string }) {
  const keys = isSecondaryClass(group)
    ? ['P1', 'P2', 'S1', 'P3', 'P4', 'S2']
    : ['P1', 'P2', 'P3', '1', 'P4', '2', '3'];
  return keys.map(key => ({ key, label: labels[key], title: labels[key] }));
}

export function familyGradeKeys(view: string): string[] {
  if (view === 'S1') return ['1', 'S1', 'P1', 'P2', 'EX1'];
  if (view === 'S2') return ['2', 'S2', 'P3', 'P4', 'EX2'];
  if (['1', '2', '3'].includes(view)) return [view, 'T' + view];
  return [view];
}
