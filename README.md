# GoHair Premium — app de réservation + back-office (Expo / React Native)

Refonte « clean design » de GoHair : **un seul projet** Expo Router, deux espaces.

| Espace | Routes (`src/app`) | Contenu |
|---|---|---|
| Visiteur | `welcome`, `login`, `register` | promesse + réassurance, connexion (Client / Gérant), inscription en 1 écran |
| Client | `(tabs)/home · bookings · favorites · account`, `salon/[id]`, `booking` | accueil, filtres, fiche salon, **tunnel en 3 étapes** (créneau → récap & paiement → confirmation animée), historique, favoris, langue |
| Admin | `admin/index · planning · services · team` | dashboard (4 KPI + CA 7 j + file « à traiter »), planning par jour, CRUD prestations, CRUD équipe |

Rôles : `Stack.Protected` — `/admin` n'est accessible qu'au rôle `admin` (sinon retour à l'accueil).
Une réservation créée côté client apparaît **immédiatement** dans le planning/dashboard du gérant (store partagé).

## Lancer
```bash
npm install
npx expo start         # i (iOS) / a (Android) / w (web)
npm run typecheck
npm run export:web
```
Connexion démo : tout e-mail valide + tout mot de passe. Sélecteur « Gérant » pour l'espace admin.

## Design system (`src/lib/theme.ts`, `src/components/ui`)
- Tokens : blanc cassé `#FBFAF8`, encre `#12201E`, accent vert sapin `#2E6F65`, touche dorée `#B8935A`, rayons 10/16/24, ombres douces.
- Typo **Nunito** (SIL OFL) : `display / title / heading / body / small / caption`.
- Composants : `Text`, `Button` (primary/secondary/ghost/danger), `Card`, `Chip`, `Input`, `Badge`, `Avatar`, `Toggle`, `Header`, `Sheet`, `Kpi`, `BarChart`, `ToastProvider`.
- Icônes : `@expo/vector-icons` (Feather). Accessibilité : rôles/labels, états `selected/disabled/checked`.

## Choix CRO
Une seule action par écran, CTA collé en bas avec total en direct, prestations choisies **avant** le créneau, pas de saisie dans le tunnel (note facultative), paiement au salon par défaut, annulation gratuite rappelée au moment de confirmer, bouton « Réserver à nouveau » dans l'historique, état vide actionnable.

## Langues / données
FR par défaut + EN (`src/lib/translations.ts`), y compris les rappels et les notifications push (langue de l'app de chaque appareil).
Données dans Firestore (`src/lib/firestore.ts`, `src/lib/store.ts`) ; salons de démonstration (Mons) dans `src/lib/data.ts`, affichés tant que la base ne contient aucun salon.

## Multi-salons (un gérant par salon)
| Rôle (`users/{uid}.role`) | Accès |
|---|---|
| `client` | réserve pour lui-même |
| `admin` + `salonId` | gérant d'**un** salon : planning, prestations, équipe, fiche, promos de ce salon uniquement |
| `superadmin` | GOCAS : onglet « Salons » (création, salons de démo, nomination des gérants), accès à tous les salons |

- Données : `salons/{id}` (fiche, horaires, fermetures, photo), `salons/{id}/services`, `salons/{id}/staff` (absences), `photos/{id}`.
- **Horaires** par jour, **fermetures exceptionnelles** (jours fériés, congés) et **absences** de l'équipe : appliqués dans le tunnel client, dans le planning et par les règles Firestore.
- **Photos** : choisies dans la galerie, réduites à 800 px et compressées en JPEG (~100 Ko) puis stockées dans Firestore (pas de forfait Blaze nécessaire). Limite : 300 Ko par photo.
- **Notes** : affichées seulement si elles sont réelles (champ `rating` / `reviews`, modifiable par le super-admin seul).
- Démo locale sans toucher à la production : `EXPO_PUBLIC_FIREBASE_EMULATOR=127.0.0.1` branche l'app sur les émulateurs Firebase.

## Sécurité des données (Firestore)
- **Réservations** : lisibles uniquement par le client concerné et le gérant **de ce salon** (nom et téléphone protégés) ; le super-admin voit tout.
- **Créneaux** : collection `slots`, un document par salon/jour/heure/coiffeur·se, sans donnée personnelle.
  Son identifiant unique empêche la double réservation ; il est créé, déplacé ou libéré dans la même transaction que la réservation.
  En « peu importe », le premier coiffeur libre est attribué automatiquement.
- **Prix** : le total est recalculé par les règles à partir du catalogue du salon (5 prestations max, actives).
- **Horaires** : salon visible, ouvert ce jour-là, hors fermeture exceptionnelle, coiffeur·se présent·e ; rendez-vous terminé avant la fermeture.
- Tests : `npm run test:rules` (émulateur Firestore, Java requis).

### Mise en production du multi-salons (ordre important)
1. Console Firebase → Firestore → `users/{votre uid}` : mettre `role` à `superadmin` (seule étape manuelle, jamais possible depuis l'app).
2. Déployer l'index : `npx firebase-tools deploy --only firestore:indexes` (réservations par salon et par date).
3. Publier l'app (web + Vercel pour `api/notify.ts`).
4. **Avant** de déployer les règles : le gérant actuel ouvre une fois l'espace gérant (sa fiche Studio Lumière est créée et son catalogue actuel est recopié), ou le super-admin clique « Créer les salons de démonstration » dans l'onglet Salons.
5. `npx firebase-tools deploy --only firestore:rules`
6. Onglet « Salons » : nommer les gérants des autres salons (la personne crée d'abord son compte dans l'app).
- Les anciens comptes gérants sans `salonId` gèrent Studio Lumière. Les anciennes collections `services` / `staff` restent en lecture seule.
- Les réservations existantes restent lisibles et annulables.

## Rendez-vous, rappels et notifications
- **Durée** : un rendez-vous bloque tous ses créneaux de 30 min chez le même coiffeur (coloration 90 min = 3 créneaux), dans les horaires du salon. Les règles Firestore le vérifient.
- **Rappel la veille** (app iOS/Android) : programmé, déplacé ou supprimé automatiquement à partir de « Mes réservations » (annulation, modification, refus du salon, déconnexion).
- **Notifications du salon** (promo publiée, créneau libéré) : vraies notifications push vers les clients qui les acceptent (écran Compte → Activer), via la fonction Vercel `api/notify.ts`.
  Un gérant n'atteint que les clients ayant déjà réservé dans **son** salon ; le super-admin cible un salon ou tous les clients.
  - Web app : Web Push ; sur iPhone, uniquement depuis l'app installée sur l'écran d'accueil (iOS 16.4+).
  - App iOS/Android : Expo Push, nécessite un projet EAS (`npx eas-cli@latest init` ajoute `extra.eas.projectId` dans app.json) et un build de développement ou de production (pas Expo Go).

### Mise en service des notifications push (Vercel → Settings → Environment Variables)
| Variable | Valeur |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | JSON du compte de service (Firebase → Paramètres du projet → Comptes de service → Générer une clé). **Secret.** |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | `npx web-push generate-vapid-keys` (la clé privée est **secrète**) |
| `VAPID_SUBJECT` | `mailto:` d'un contact du salon ou de l'agence |
| `EXPO_PUBLIC_VAPID_PUBLIC_KEY` | la même clé publique (lue par l'app au build) |
| `EXPO_PUBLIC_API_URL` | uniquement pour l'app iOS/Android : `https://gohair-premium.vercel.app` |

Puis redéployer et déployer les règles (`npx firebase-tools deploy --only firestore:rules`).
Tests : `npm run test:rules` couvre aussi `api/notify.ts` (contrôle d'accès, ciblage, chiffrement Web Push, ménage des abonnements expirés).

## À prévoir
Paiement réel (Stripe), photos réelles des salons (à envoyer par chaque gérant), notes Google réelles (Place ID), statistiques avancées.
