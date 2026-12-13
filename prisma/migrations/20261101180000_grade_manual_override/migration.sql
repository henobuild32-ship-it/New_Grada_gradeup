-- Moyenne saisie manuellement dans le cahier de cotation (remplace le calcul
-- automatique jusqu'à ce qu'elle soit réinitialisée).
ALTER TABLE "Grade" ADD COLUMN IF NOT EXISTS "manualOverride" BOOLEAN NOT NULL DEFAULT false;
