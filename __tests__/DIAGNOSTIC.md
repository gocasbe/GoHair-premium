# Guide de diagnostic — inscription et réservation

> ⚠️ **Ne jamais ouvrir la base à tous** (`allow read, write: if true`) pour « débloquer » un problème :
> toutes les données clients (noms, téléphones, réservations) deviendraient publiques.
> Les règles à utiliser sont celles du dépôt : `firestore.rules`.

## 1. Vérifier la console Firebase (projet `gohair-premium`)

- **Authentication → Sign-in method** : « Email/Password » (et Google si utilisé) activés.
- **Firestore Database** : la base existe (région `europe-west`).
- **Firestore → Règles** : identiques au fichier `firestore.rules` du dépôt.
  Déploiement : `npx firebase-tools deploy --only firestore:rules`.

## 2. Vérifier les règles en local

```bash
npm run test:rules   # émulateur Firestore (Java requis), aucune donnée réelle touchée
```

## 3. Lire l'erreur affichée dans la console du navigateur (F12)

| Erreur | Cause probable |
|---|---|
| `auth/email-already-in-use` | Un compte existe déjà avec cet e-mail |
| `auth/invalid-email` | Format d'e-mail invalide |
| `auth/weak-password` | Mot de passe de moins de 6 caractères |
| `permission-denied` à l'inscription | Profil `users/{uid}` envoyé avec un rôle autre que `client`, ou e-mail différent de celui du compte |
| `permission-denied` à la réservation | Catalogue absent de Firestore (ouvrir une fois l'espace gérant), prix ou prestation invalide, ou règles en ligne différentes du dépôt |
| « Ce créneau vient d'être réservé » | Normal : un autre client a pris le créneau juste avant |
