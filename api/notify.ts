/**
 * POST /api/notify — envoie une notification push aux clients (fonction Vercel, Node.js).
 *
 * Appelée par l'espace gérant (promo publiée, créneau libéré). Réservée au rôle « admin » :
 * le jeton Firebase de l'appelant est vérifié, puis son rôle dans users/{uid}.
 * Destinataires : documents pushTokens dont la préférence correspondante est activée.
 * - App iOS / Android : service Expo Push (https://exp.host).
 * - Web app (PWA) : Web Push standard, clés VAPID.
 * Les abonnements expirés sont supprimés au passage.
 *
 * Variables d'environnement (Vercel → Settings → Environment Variables) :
 * - FIREBASE_SERVICE_ACCOUNT : JSON du compte de service Firebase (Paramètres du projet → Comptes de service)
 * - VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY : `npx web-push generate-vapid-keys`
 * - VAPID_SUBJECT : mailto:contact@votre-domaine (contact exigé par les services de push)
 */
import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

type Kind = 'promos' | 'availability';
type Payload = { title: string; body: string; url?: string };
type WebSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

const json = (status: number, data: unknown) => Response.json(data, { status });

function admin() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    // émulateurs (tests) : pas de compte de service, le projet suffit
    if (raw) initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
    else initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? 'gohair-premium' });
  }
  return { auth: getAuth(), db: getFirestore() };
}

/** Expo Push : lots de 100 messages ; renvoie les documents à supprimer (appareil désinscrit). */
async function sendExpo(docs: QueryDocumentSnapshot[], msg: Payload) {
  const dead: QueryDocumentSnapshot[] = [];
  let sent = 0;
  for (let i = 0; i < docs.length; i += 100) {
    const batch = docs.slice(i, i + 100);
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(batch.map((d) => ({ to: d.get('token'), title: msg.title, body: msg.body, sound: 'default', data: { url: msg.url } }))),
    });
    if (!res.ok) continue;
    const { data } = (await res.json()) as { data: { status: string; details?: { error?: string } }[] };
    data.forEach((ticket, j) => {
      if (ticket.status === 'ok') sent++;
      else if (ticket.details?.error === 'DeviceNotRegistered') dead.push(batch[j]);
    });
  }
  return { sent, dead };
}

/** Web Push : un envoi par abonnement ; 404 / 410 = abonnement expiré. */
async function sendWeb(docs: QueryDocumentSnapshot[], msg: Payload) {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey || !docs.length) return { sent: 0, dead: [] as QueryDocumentSnapshot[] };
  const { sendNotification } = await import('web-push');
  const vapidDetails = { subject: process.env.VAPID_SUBJECT ?? 'mailto:contact@gocas.be', publicKey, privateKey };
  const results = await Promise.allSettled(
    docs.map((d) => sendNotification(d.get('subscription') as WebSubscription, JSON.stringify(msg), { vapidDetails, TTL: 24 * 3600 })),
  );
  const dead = docs.filter((_, i) => {
    const r = results[i];
    const code = r.status === 'rejected' ? (r.reason as { statusCode?: number })?.statusCode : undefined;
    return code === 404 || code === 410;
  });
  return { sent: results.filter((r) => r.status === 'fulfilled').length, dead };
}

export async function POST(request: Request) {
  const { auth, db } = admin();

  // 1. Appelant : connecté et gérant
  const idToken = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!idToken) return json(401, { error: 'unauthenticated' });
  let uid: string;
  try {
    uid = (await auth.verifyIdToken(idToken)).uid;
  } catch {
    return json(401, { error: 'invalid-token' });
  }
  const role = (await db.doc(`users/${uid}`).get()).get('role');
  if (role !== 'admin') return json(403, { error: 'forbidden' });

  // 2. Message
  const input = (await request.json().catch(() => null)) as { kind?: string; title?: string; body?: string; url?: string } | null;
  const kind = input?.kind as Kind;
  const title = input?.title?.trim() ?? '';
  const body = input?.body?.trim() ?? '';
  if (!['promos', 'availability'].includes(kind) || !title || title.length > 80 || !body || body.length > 300) {
    return json(400, { error: 'invalid-message' });
  }
  const url = typeof input?.url === 'string' && input.url.startsWith('/') ? input.url : '/';
  const msg = { title, body, url };

  // 3. Destinataires ayant accepté ce type de notification
  const snap = await db.collection('pushTokens').where(`prefs.${kind}`, '==', true).get();
  const expo = snap.docs.filter((d) => d.get('type') === 'expo');
  const web = snap.docs.filter((d) => d.get('type') === 'web');
  const [e, w] = await Promise.all([sendExpo(expo, msg), sendWeb(web, msg)]);

  // 4. Ménage : appareils désinscrits
  const dead = [...e.dead, ...w.dead];
  await Promise.all(dead.map((d) => d.ref.delete()));

  return json(200, { recipients: snap.size, sent: e.sent + w.sent, removed: dead.length });
}
