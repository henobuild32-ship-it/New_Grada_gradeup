'use client';

import { useCallback, useState } from 'react';
import { useAppStore } from '@/lib/store';
import type { UserInfo, GradeInfo } from '@/lib/types';
import { useEntityListState } from '@/lib/offline/hooks';
import { useParentChildren } from '@/lib/offline/parent-children';
import { usePersistedChildSelection } from '@/lib/offline/child-selection';
import type { GradeRecord } from '@/lib/offline/db';
import type { LocalRecord } from '@/lib/offline/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  TrendingUp, BookOpen, Award, BarChart3, AlertTriangle, RefreshCw,
} from 'lucide-react';

function extractGrades(data: unknown): Record<string, unknown>[] {
  if (typeof data !== 'object' || data === null || !('grades' in data)) return [];
  const grades = (data as { grades?: unknown }).grades;
  return Array.isArray(grades)
    ? grades.filter((grade): grade is Record<string, unknown> => typeof grade === 'object' && grade !== null)
    : [];
}

function gradeMatchesTrimester(grade: GradeRecord, trimester: string): boolean {
  const term = String(grade.trimester ?? grade.period ?? '');
  // Un semestre regroupe ses deux périodes + l'examen correspondant.
  if (trimester === 'S1') return ['1', 'P1', 'P2', 'EX1'].includes(term);
  if (trimester === 'S2') return ['2', 'P3', 'P4', 'EX2'].includes(term);
  if (trimester === '1') return ['1', 'P1', 'P2', 'EX1'].includes(term);
  if (trimester === '2') return ['2', 'P3', 'P4', 'EX2'].includes(term);
  return term === trimester;
}

// Même ordre que l'onglet "Notes" de l'élève : P1 → P2 → 1er semestre →
// P3 → P4 → 2e semestre (aucun 3e trimestre au secondaire RDC).
const PERIOD_VIEWS: { value: string; label: string }[] = [
  { value: 'P1', label: '1ère période' },
  { value: 'P2', label: '2ème période' },
  { value: 'S1', label: '1er semestre' },
  { value: 'P3', label: '3ème période' },
  { value: 'P4', label: '4ème période' },
  { value: 'S2', label: '2ème semestre' },
];

function viewToApiTrimester(value: string): string {
  if (value === 'S1') return '1';
  if (value === 'S2') return '2';
  return value;
}

export default function ParentGrades() {
  const { user } = useAppStore();
  const [trimester, setTrimester] = useState('P1');
  const schoolId = user?.schoolId || '';
  const childrenState = useParentChildren(user?.role === 'PARENT' ? user.id : undefined, schoolId);
  const children = childrenState.data as unknown as UserInfo[];
  const { selectedChildId, selectChild } = usePersistedChildSelection(user?.id ?? '', children.map((child) => child.id));
  const gradeFilter = useCallback(
    (record: LocalRecord) => {
      const grade = record as GradeRecord;
      return grade.studentId === selectedChildId && gradeMatchesTrimester(grade, trimester);
    },
    [selectedChildId, trimester]
  );
  const gradeState = useEntityListState<GradeRecord>('grades', schoolId, {
    remoteUrl: selectedChildId
      ? `/api/grades?schoolId=${encodeURIComponent(schoolId)}&studentId=${encodeURIComponent(selectedChildId)}&trimester=${encodeURIComponent(viewToApiTrimester(trimester))}`
      : undefined,
    extract: extractGrades,
    filter: gradeFilter,
  });
  const grades = gradeState.data as unknown as GradeInfo[];
  const loading = gradeState.loading;
  const loadingChildren = childrenState.loading;

  const selectedChild = children.find((child) => child.id === selectedChildId);

  const gradesByCourse = (Array.isArray(grades) ? grades : []).reduce<Record<string, GradeInfo[]>>((acc, grade) => {
    const key = grade.courseId;
    if (!acc[key]) acc[key] = [];
    acc[key].push(grade);
    return acc;
  }, {});

  const courseAverages = Object.entries(gradesByCourse).map(([courseId, courseGrades]) => {
    const validGrades = courseGrades.filter(g => g.maxScore > 0);
    const avg = validGrades.length > 0
      ? validGrades.reduce((sum, g) => sum + (g.score / g.maxScore) * 20, 0) / validGrades.length
      : 0;
    const courseName = courseGrades[0]?.course?.name || 'Cours inconnu';
    const coeff = courseGrades[0]?.effectiveCoefficient ?? courseGrades[0]?.course?.coefficient ?? 1;
    return { courseId, courseName, average: avg, coeff, grades: courseGrades };
  }).sort((a, b) => b.average - a.average);

  // Moyenne générale pondérée par les coefficients effectifs (cohérente avec le bulletin)
  const overallAverage = courseAverages.length > 0
    ? courseAverages.reduce((sum, e) => sum + e.average * e.coeff, 0) /
      courseAverages.reduce((sum, e) => sum + e.coeff, 0)
    : 0;

  const getGradeColor = (score: number, max: number) => {
    const pct = (score / max) * 100;
    if (pct >= 80) return 'text-emerald-600';
    if (pct >= 60) return 'text-amber-600';
    return 'text-red-600';
  };

  const getGradeBg = (score: number, max: number) => {
    const normalized = max > 0 ? (score / max) * 20 : 0;
    if (normalized >= 10) return 'bg-emerald-50 text-emerald-700';
    if (normalized >= 7) return 'bg-amber-50 text-amber-700';
    return 'bg-red-50 text-red-700';
  };

  const getProgressColor = (avg: number) => {
    if (avg >= 16) return '[&>div]:bg-emerald-500';
    if (avg >= 12) return '[&>div]:bg-blue-500';
    if (avg >= 10) return '[&>div]:bg-amber-500';
    return '[&>div]:bg-red-500';
  };

  const getAverageBadge = (avg: number) => {
    if (avg >= 16) return { label: 'Excellent', className: 'bg-emerald-100 text-emerald-700 border-emerald-200' };
    if (avg >= 14) return { label: 'Très bien', className: 'bg-blue-100 text-blue-700 border-blue-200' };
    if (avg >= 12) return { label: 'Bien', className: 'bg-sky-100 text-sky-700 border-sky-200' };
    if (avg >= 10) return { label: 'Assez bien', className: 'bg-amber-100 text-amber-700 border-amber-200' };
    return { label: 'Insuffisant', className: 'bg-red-100 text-red-700 border-red-200' };
  };

  const trimesterLabels: Record<string, string> = {
    '1': '1er trimestre', '2': '2e trimestre', '3': '3e trimestre',
    P1: '1ère période', P2: '2ème période', P3: '3ème période', P4: '4ème période',
    EX1: 'Examen du 1er semestre', EX2: 'Examen du 2e semestre',
    S1: '1er semestre', S2: '2e semestre',
  };

  if (!user) return null;

  // Affichage du chargement des enfants
  if (loadingChildren) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className="mb-6 rounded-xl bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/30 dark:to-indigo-950/30 p-6">
          <h1 className="text-2xl font-bold">Notes</h1>
          <p className="text-sm text-muted-foreground mt-1">Suivi des notes de vos enfants</p>
        </div>
        <Skeleton className="h-12 w-full max-w-md" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  // Aucun enfant trouvé
  if (children.length === 0) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className="mb-6 rounded-xl bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/30 dark:to-indigo-950/30 p-6">
          <h1 className="text-2xl font-bold">Notes</h1>
          <p className="text-sm text-muted-foreground mt-1">Suivi des notes de vos enfants</p>
        </div>
        {childrenState.error ? (
          <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-6 text-center text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm">{childrenState.error}</p>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void childrenState.refresh()} disabled={childrenState.refreshing}>
              <RefreshCw className={`mr-2 h-4 w-4 ${childrenState.refreshing ? 'animate-spin' : ''}`} /> Réessayer
            </Button>
          </div>
        ) : (
          <div className="py-20 text-center">
            <div className="mx-auto mb-4 flex h-24 w-24 items-center justify-center rounded-full bg-muted/50">
              <BarChart3 className="h-12 w-12 text-muted-foreground/50" />
            </div>
            <p className="text-center text-muted-foreground">Aucun enfant trouvé</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Page Header */}
      <div className="mb-6 rounded-xl bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/30 dark:to-indigo-950/30 p-6">
        <h1 className="text-2xl font-bold">Notes</h1>
        <p className="text-sm text-muted-foreground mt-1">Suivi des notes de vos enfants</p>
      </div>

      {/* Controls */}
      <div className="flex flex-col sm:flex-row gap-4">
        {children.length > 1 && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Enfant :</span>
            <Select value={selectedChildId} onValueChange={selectChild}>
              <SelectTrigger className="h-11 w-full transition-all focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 sm:w-[200px]">
                <SelectValue placeholder="Sélectionner un enfant" />
              </SelectTrigger>
              <SelectContent>
                {children.map(child => <SelectItem key={child.id} value={child.id}>{child.fullName}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground whitespace-nowrap">Période :</span>
          <Select value={trimester} onValueChange={setTrimester}>
            <SelectTrigger className="h-11 w-full transition-all focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 sm:w-[200px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERIOD_VIEWS.map((view) => (
                <SelectItem key={view.value} value={view.value}>{view.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {childrenState.error && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          {childrenState.error} Les informations enregistrées restent disponibles.
        </p>
      )}
      {gradeState.error && (
        <div role="status" className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100 sm:flex-row sm:items-center sm:justify-between">
          <span>{gradeState.error}</span>
          <Button type="button" variant="outline" className="min-h-11 shrink-0" onClick={() => void gradeState.refresh()} disabled={gradeState.refreshing}>
            <RefreshCw className={`mr-2 h-4 w-4 ${gradeState.refreshing ? 'animate-spin' : ''}`} /> Réessayer
          </Button>
        </div>
      )}

      {loading ? (
        <div className="space-y-6">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : !Array.isArray(grades) || grades.length === 0 ? (
        <div className="text-center py-20">
          <div className="mx-auto w-24 h-24 rounded-full bg-muted/50 flex items-center justify-center mb-4">
            <BarChart3 className="h-12 w-12 text-muted-foreground/50" />
          </div>
          <p className="text-muted-foreground text-center">Aucune note disponible pour cette période</p>
        </div>
      ) : (
        <>
          {/* Overall Average */}
          <Card className="border-blue-100 bg-gradient-to-r from-blue-50/50 to-white shadow-sm">
            <CardContent className="pt-6">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
                    <TrendingUp className="size-4 text-blue-600" />
                    Moyenne générale — {trimesterLabels[trimester]} — {selectedChild?.fullName}
                  </div>
                  <div className="flex items-baseline gap-3">
                    <span className="text-4xl font-bold">{overallAverage.toFixed(2)}</span>
                    <span className="text-muted-foreground text-lg">/20</span>
                    {(() => { const badge = getAverageBadge(overallAverage); return <Badge variant="outline" className={badge.className}>{badge.label}</Badge>; })()}
                  </div>
                </div>
                <div className="flex gap-4 text-sm text-muted-foreground">
                  <div className="text-center">
                    <p className="text-2xl font-bold text-foreground">{grades.length}</p>
                    <p>Évaluations</p>
                  </div>
                  <div className="text-center">
                    <p className="text-2xl font-bold text-foreground">{courseAverages.length}</p>
                    <p>Matières</p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* View Toggle */}
          <Tabs defaultValue="overview">
            <TabsList>
              <TabsTrigger value="overview" className="gap-1.5">
                <BarChart3 className="size-4" />Vue d&apos;ensemble
              </TabsTrigger>
              <TabsTrigger value="details" className="gap-1.5">
                <BookOpen className="size-4" />Détails
              </TabsTrigger>
            </TabsList>

            <TabsContent value="overview">
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <Award className="size-5 text-blue-600" />Moyennes par matière
                  </CardTitle>
                  <CardDescription>Performance par cours — {(trimesterLabels[trimester] || trimester).toLowerCase()}</CardDescription>
                </CardHeader>
                <CardContent>
                  <ScrollArea className="max-h-[500px]">
                    <div className="space-y-5">
                      {courseAverages.map(({ courseId, courseName, average, coeff, grades: courseGrades }) => {
                        const badge = getAverageBadge(average);
                        return (
                          <div key={courseId} className="space-y-2">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="text-sm font-medium truncate">{courseName}</span>
                                <span className="text-xs text-muted-foreground">(coef. {coeff} · {courseGrades.length} éval.)</span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className={`text-sm font-bold ${average >= 10 ? 'text-emerald-600' : 'text-red-600'}`}>
                                  {average.toFixed(1)}/20
                                </span>
                                <Badge variant="outline" className={`text-[10px] ${badge.className}`}>{badge.label}</Badge>
                              </div>
                            </div>
                            <div className={`h-2.5 w-full rounded-full overflow-hidden bg-primary/10 ${getProgressColor(average)}`}>
                              <div className="h-full rounded-full transition-all duration-500" style={{ width: `${Math.min(average * 5, 100)}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </ScrollArea>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="details">
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <BookOpen className="size-5 text-blue-600" />Détail des évaluations
                  </CardTitle>
                  <CardDescription>Toutes les notes — {(trimesterLabels[trimester] || trimester).toLowerCase()}</CardDescription>
                </CardHeader>
                <CardContent>
                  <ScrollArea className="max-h-[500px]">
                    <div className="hidden md:block">
                      <Table>
                        <TableHeader>
                          <TableRow className="bg-muted/30 hover:bg-muted/30">
                            <TableHead>Cours</TableHead>
                            <TableHead className="text-center">Note</TableHead>
                            <TableHead className="text-center">Note max</TableHead>
                            <TableHead className="text-center">Moyenne (/20)</TableHead>
                            <TableHead className="hidden sm:table-cell">Commentaire</TableHead>
                            <TableHead className="hidden md:table-cell">Date</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {[...grades].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).map(grade => {
                            const normalizedScore = grade.maxScore > 0 ? (grade.score / grade.maxScore) * 20 : 0;
                            return (
                              <TableRow key={grade.id} className="even:bg-muted/20 hover:bg-blue-50/50 transition-colors">
                                <TableCell className="font-medium">{grade.course?.name || 'Cours'}</TableCell>
                                <TableCell className={`text-center font-semibold ${getGradeColor(grade.score, grade.maxScore)}`}>
                                  {grade.score}
                                </TableCell>
                                <TableCell className="text-center text-muted-foreground">{grade.maxScore}</TableCell>
                                <TableCell className="text-center">
                                  <span className={`inline-flex items-center justify-center rounded-lg px-2 py-0.5 text-sm font-bold shadow-sm ${getGradeBg(grade.score, grade.maxScore)}`}>
                                    {normalizedScore.toFixed(1)}
                                  </span>
                                </TableCell>
                                <TableCell className="hidden sm:table-cell text-muted-foreground max-w-[200px] truncate">
                                  {grade.comment || '—'}
                                </TableCell>
                                <TableCell className="hidden md:table-cell text-muted-foreground text-xs">
                                  {new Date(grade.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                          {/* Average Row */}
                          <TableRow className="bg-gradient-to-r from-blue-50 to-indigo-50 font-bold">
                            <TableCell className="text-blue-700">Moyenne</TableCell>
                            <TableCell colSpan={2}></TableCell>
                            <TableCell className="text-center">
                              <Badge className="bg-blue-100 text-blue-700 border-blue-200">{overallAverage.toFixed(2)}/20</Badge>
                            </TableCell>
                            <TableCell colSpan={2}></TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                    </div>
                    {/* Vue mobile : une carte par évaluation */}
                    <div className="md:hidden space-y-3 p-1">
                      {[...grades].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).map(grade => {
                        const normalizedScore = grade.maxScore > 0 ? (grade.score / grade.maxScore) * 20 : 0;
                        return (
                          <div key={grade.id} className="rounded-xl border bg-card p-3 shadow-sm">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-semibold text-sm truncate">{grade.course?.name || 'Cours'}</p>
                                <p className="text-xs text-muted-foreground">
                                  {new Date(grade.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}
                                </p>
                              </div>
                              <span className={`inline-flex items-center justify-center rounded-lg px-2 py-0.5 text-sm font-bold shadow-sm shrink-0 ${getGradeBg(grade.score, grade.maxScore)}`}>
                                {grade.score}/{grade.maxScore} → {normalizedScore.toFixed(1)}/20
                              </span>
                            </div>
                            {grade.comment && (
                              <p className="mt-2 text-xs text-muted-foreground line-clamp-2">{grade.comment}</p>
                            )}
                          </div>
                        );
                      })}
                      <div className="rounded-xl border bg-gradient-to-r from-blue-50 to-indigo-50 p-3 flex items-center justify-between">
                        <span className="text-sm font-bold text-blue-700">Moyenne générale</span>
                        <Badge className="bg-blue-100 text-blue-700 border-blue-200">{overallAverage.toFixed(2)}/20</Badge>
                      </div>
                    </div>
                  </ScrollArea>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
