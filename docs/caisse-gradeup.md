# Caisse GradeUp

Le tarif de la carte scolaire est de **10 000 FC**. Il s’applique à toutes les écoles. Seul le propriétaire du déploiement doit avoir accès à la configuration serveur. Pour changer ce prix, définir `GRADEUP_CARD_PRICE_CDF` avec un entier de 1 à 10 000 000 puis redéployer. Sans valeur valide, GradeUp utilise 10 000 FC. Ne pas exposer cette variable au navigateur. Les reçus existants conservent leur montant.

Dans **Caisse**, sélectionner l’élève puis **Carte**. Vérifier le nom, la classe, le matricule et le montant. Choisir le mode de paiement et confirmer uniquement après réception des fonds. Cette action enregistre un encaissement déjà effectué. Elle ne déclenche aucun prélèvement. La direction émet ensuite la carte.

Pour diviser les frais, choisir **Planifier** et sélectionner un barème. Un nouveau barème concerne tous les élèves de la classe choisie. Pour encaisser une tranche, ouvrir **Échéances** puis **Payer la tranche**. Le paiement rapide sert aux montants libres et ne marque aucune tranche comme réglée.

Hors ligne, le paiement rapide reste en brouillon sur l’appareil. Attendre la synchronisation et le numéro de reçu avant de remettre le justificatif. La carte et les tranches nécessitent une connexion pour vérifier les paiements précédents.

Les rappels visent le compte GradeUp du parent lié. La réception en arrière-plan dépend de son abonnement et des autorisations de son appareil. Si le navigateur intégré est incompatible, ouvrir **Notifications** puis **Activer dans GradeUp ouvert** ou utiliser un navigateur compatible pour la réception en arrière-plan.
