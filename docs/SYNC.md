# GradeUp — Synchronisation hors ligne (SYNC)

> Socle technique de la Phase 2. Ce document décrit l'architecture de
> synchronisation, les règles de résolution de conflits et les opérations
> restreintes au mode en ligne.

## 1. Vue d'ensemble

```
┌──────────── Écrans migrés ────────┐
│ useEntityListState (useLiveQuery) │  ← cache local réactif, puis réseau
└──────────────┬────────────────────┘
               │ mutate / read
┌──────────────▼────────────────────┐
│  repository (src/lib/offline)     │  ← écriture locale optimiste + upsert
└──────────────┬────────────────────┘
               │ enqueue (clientMutationId UUID)
┌──────────────▼────────────────────┐
│  OUTBOX (table Dexie 'outbox')    │  ← FIFO, backoff, erreurs permanentes
└──────────────┬────────────────────┘
               │ flushOutbox() (trigger : online, action, tick 5 min, ouverture, BGSync)
┌──────────────▼────────────────────┐
│  POST /api/sync/push (batch)      │  ← idempotence (SyncOperation), allowlist
└──────────────┬────────────────────┘
               │ relais vers routes métier existantes (validation préservée)
┌──────────────▼────────────────────┐
│  GET /api/sync/pull?since=        │  ← delta par entité, rôle, établissement
└──────────────┬────────────────────┘
               │ applyRemoteList (skip records locaux pending)
┌──────────────▼────────────────────┐
│  Tables Dexie (gradeup-local)     │  ← l'UI se met à jour via live queries
└───────────────────────────────────┘
```

## 2. Base locale (Dexie)

Base `gradeup-local`, **une table par entité** (voir `src/lib/offline/db.ts`) :
`users, classes, courses, lessons, grades, gradeSnapshots, homework,
submissions, attendance, schedules, reportCards, bulletins, payments,
messages, events, resources, notifications` + `outbox` + `syncMeta` +
`offlineFiles`.

Chaque enregistrement porte l'enveloppe :

| Champ | Rôle |
|---|---|
| `id` | UUID client (ou id serveur après synchro) |
| `schoolId` | multi-tenant (index) |
| `updatedAt` | epoch ms — delta pull + purge |
| `version` | incrémente à chaque écriture locale (détection conflit) |
| `syncStatus` | `'synced' \| 'pending' \| 'error' \| 'conflict'` |
| `deletedAt` | soft delete (tombstone) |
| `syncError` | message d'erreur si `error`/`conflict` |

Les records locaux `pending`/`error`/`conflict` **ne sont jamais écrasés**
par un pull distant (protection des mutations non encore envoyées).

## 3. Outbox (file d'actions)

`src/lib/offline/outbox.ts`. Chaque mutation est enregistrée avec :

- `clientMutationId` : **UUID unique = clé d'idempotence** (même
  clientMutationId = même résultat côté serveur, pas de doublon).
- `entity`, `operation`, `recordId`, `payload`, `endpoint`, `method`.
- `attempts` + `nextAttemptAt` : **backoff exponentiel** (2 s × 2^n, plafonné
  à 5 min), 8 tentatives max avant passage en erreur « définitive ».
- `status` : `pending` → `inflight` → (`done` supprimé | `error` | `conflict`).

### Comportement du flush (`flushOutbox`)
- Ordre **FIFO** par `createdAt` (préserve l'ordre des mutations liées).
- **2xx** → action supprimée, record local marqué `synced`.
- **4xx** → erreur **permanente** : action passe en `error` (ou `conflict` si
  409), affichée dans le centre de sync avec bouton « Réessayer »/« Annuler ».
  Ne bloque pas la suite de la file.
- **5xx / erreur réseau** → backoff, **on arrête le flush** (préserve l'ordre)
  et on re-teste au prochain déclencheur.

### Déclencheurs de synchronisation
1. Au retour du réseau (`window online`).
2. À l'ouverture de l'app (`start()` du moteur).
3. Périodiquement (tick 30 s).
4. **Background Sync** (service worker, tag `gradeup-outbox`) quand supporté.
5. Manuellement (bouton « Synchroniser » du centre de sync).
6. Message SW `SYNC_OUTBOX` → `syncNow()`.

## 4. Endpoints de synchronisation

### `POST /api/sync/push` (batch de mutations)
- Auth obligatoire (`authenticateRequest`).
- Pour chaque mutation :
  1. **Idempotence** : registre Prisma `SyncOperation` (clé =
     `clientMutationId`). Si déjà traité → renvoie le résultat enregistré.
  2. **Online-only** : refuse les opérations sensibles (cf. §6) → 403 avec
     « Connexion requise ».
  3. **Allowlist** : l'`endpoint`+`method` doit matcher une route autorisée
     (sinon 400 « Opération offline non autorisée »).
  4. **Relais** vers la route métier existante (cookie + `x-idempotency-key`),
     ce qui conserve **toute la validation** (rôles, année scolaire, règles RDC).
- Batch max 50 mutations.

Routes rejouables (allowlist `src/app/api/sync/push/route.ts`) :
`attendance/batch`, `grades`(+[id]), `homework`(+[id]), `submissions`(+[id]),
`messages`, `notifications/[id]`, `lessons`(+[id]), `schedules`(+[id]),
`resources`(+[id]), `events`(+[id]).

> L'ancien `POST /api/sync` (proxy legacy des 4 composants historiques) est
> conservé pour compatibilité ; il a été corrigé côté client pour le nouveau
> socle (`offline-sync.ts` délègue désormais à l'outbox Dexie).

### `GET /api/sync/pull?since=<ISO|epoch>` (delta)
- Les pages contiennent jusqu'à 2 000 lignes par entité, triées de façon
  déterministe. La première réponse fixe un instantané (`cursor`), et les pages
  suivantes gardent cette borne haute pour éviter les décalages si de nouvelles
  données arrivent pendant un téléchargement long.
- Pour `ADMIN`, la première réponse indique les entités qui ont encore des
  lignes; les pages suivantes ne relisent que l'entité concernée
  (`entity` + `offset`). Le client les charge avec au plus quatre requêtes
  parallèles. Pour les autres rôles, la réponse compacte reste filtrée selon
  leur périmètre.
- Le curseur local est enregistré seulement après réception et application de
  toutes les pages. En cas d'échec, la synchro peut reprendre depuis l'ancien
  curseur sans perdre les lignes déjà appliquées (upsert local).
- **Filtrage par rôle et établissement** :
  - `ADMIN` : toute l'école.
  - `TEACHER` : ses classes/cours/notes devoirs, users STUDENT/TEACHER.
  - `STUDENT` : ses données (notes, présences, devoirs, bulletins, paiements).
  - `PARENT` : celles de ses enfants.
- Les entités sans `updatedAt` (submissions/messages/notifications) utilisent
  `submittedAt`/`createdAt` pour le delta.

## 5. Résolution de conflits

Déclarées dans `src/lib/sync/conflicts.ts` comme politiques cibles :

| Entité | Règle | Comportement |
|---|---|---|
| **Notes** (`grades`), snapshots, bulletins, users, classes, courses, homework, schedules, paiements, events, resources | `server-wins` | Le serveur gagne ; le client est averti (statut `conflict` dans l'outbox). |
| **Présences** (`attendance`) | `last-write-wins-per-key` | Dernière écriture par séance (élève + date + cours) gagne. |
| **Messages, soumissions, notifications** | `append-only` | Aucun conflit : on ajoute, on n'écrase jamais. |
| **Brouillons de leçons** (`lessons`) | `latest-with-backup` | La version la plus récente gagne ; une copie de sauvegarde de l'autre version est conservée. |

Aujourd'hui, `applyRemoteList` conserve les records locaux `pending`/`error`/
`conflict`, et le push classe un HTTP 409 en `conflict`. En revanche,
`resolveConflict()` n'est appelé ni par le pull ni par le dépôt : LWW par séance,
append-only applicatif et sauvegarde de brouillon ne sont pas encore réellement
réconciliés. Ne pas considérer ces règles comme validées avant leur câblage et
un scénario de test dédié.

## 6. Opérations sensibles = ONLINE-ONLY

Toujours interdites via le chemin outbox :

- **Publication officielle de bulletins** : `bulletins:update`,
  `reportCards:update` (validation/publication).
- **Clôture d'année** : absente de l'allowlist push; le client doit encore
  appliquer explicitement le garde « Connexion requise » avant de la soumettre.
- **Suppression d'utilisateurs** : `users:delete`.
- **Modification de rôles** : `users:update`.

**Paiements de caisse hors ligne** : le caissier peut conserver un brouillon local
lié à son compte. Il est envoyé au retour du réseau via l'allowlist `/api/payments`
et reçoit un reçu attribué par le serveur. Une clé d'idempotence unique par école
rend les reprises sûres après une réponse réseau perdue. Un brouillon n'est jamais
compté comme payé avant confirmation serveur.

## 7. UI de synchronisation

- **Indicateur global** (`offline-sync-manager.tsx`, monté dans le layout) :
  En ligne / Hors ligne / Synchronisation en cours / N actions en attente /
  Erreur, avec lien « Voir » vers le centre en cas de souci.
- **Centre de synchronisation** (`?page=sync-center`, menu « Hors ligne & Sync ») :
  liste des actions en attente (statut, tentatives, erreur), boutons
  **Réessayer** / **Annuler**, **Synchroniser**, quota de stockage,
  **Purger les données anciennes**, **Vider le cache local**,
  « Oublier toutes les actions ». Le quota indiqué est une estimation gérée par
  le navigateur pour le stockage local GradeUp sur cet appareil.
- **Badge par élément** : les records non synchronisés portent
  `syncStatus !== 'synced'` (les composants peuvent afficher un badge
  « En attente » sur la carte concernée).

## 8. Cache (service worker)

`src/app/sw.ts` (Serwist) :

| Type | Stratégie | Cache |
|---|---|---|
| App shell + assets (precache) | Precache | `precache-v2` |
| Pages (navigations) | NetworkFirst + fallback `/offline` | `gradeup-pages-cache` |
| API (toutes méthodes) | NetworkOnly | pas de cache HTTP privé ; cache d'écran par compte dans IndexedDB |
| API POST/PUT/DELETE | NetworkOnly (jamais caché) | — |
| Fichiers lourds (PDF, uploads) | **CacheFirst** (cache à la demande) | `gradeup-files-cache` |
| Images | StaleWhileRevalidate, 200 entrées / 14 j | `gradeup-images-cache` |
| Fonts/styles | CacheFirst | `gradeup-assets-cache` |

Les fichiers peuvent aussi être téléchargés explicitement pour lecture hors
offline via `downloadFileForOffline(url, schoolId)` (`offlineFiles` table).

## 9. Sécurité hors ligne

- Session : cookies JWT `gradeup_token` (15 min) + `gradeup_refresh` (7 j).
  `hydrateSession` conserve la session locale si le réseau échoue (mode avion).
- **Déconnexion** : `wipeAllLocalData()` supprime **toute** la base Dexie
  (données + outbox + fichiers) — rien ne subsiste d'un autre utilisateur.
- **Verrouillage par rôle** : le `pull` ne renvoie que les données autorisées
  au rôle. Les pages élève Paiements, Bulletins, Présences, Cours, Leçons et
  Notes utilisent aussi un GET local-first filtré par élève/classe. Les bulletins
  parent lisent également le cache local filtré sur les enfants du parent et
  l'enfant sélectionné. Les autres pages ne sont pas encore branchées aux repositories.
- **Expiration** : purge automatique des records `synced` de plus de 7 jours
  (rétention configurable) + purge des fichiers de plus de 30 jours.

## 10. Tests offline (checklist manuelle non validée de bout en bout)

1. Mode avion → ouvrir l'app installée, naviguer, lire les données déjà chargées.
2. Créer une action (pointage) hors ligne → badge « En attente ».
3. Revenir en ligne → l'action part **automatiquement**, **sans doublon**
   (vérifier une seule ligne côté base + `SyncOperation`).
4. Couper le réseau **pendant** un envoi → le flush s'arrête proprement, re-test
   au retour réseau (backoff).
5. Double envoi simulé (même `clientMutationId`) → une seule écriture serveur.
6. Conflit (note verrouillée modifiée hors ligne) → 409, statut `conflict`,
   message dans le centre de sync.
7. Redémarrer l'app avec file en attente → la file persiste (IndexedDB) et se
   vide au retour réseau.
