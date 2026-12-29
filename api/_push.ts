/**
 * Partagé par les fonctions d'envoi (api/notify.ts, api/reminders.ts) : SDK Admin Firebase,
 * Expo Push (apps iOS / Android) et Web Push (VAPID). Le « _ » du nom de fichier en fait un module,
 * pas une route.
 */
import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

export type Payload = { title: string; body: string; url?: string };
type WebSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

export function admin() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    // émulateurs (tests) : pas de compte de service, le projet suffit
    if (raw) initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
    else initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? 'gohair-premium' });
  }
  return { auth: getAuth(), db: getFirestore() };
}

/** Expo Push : lots de 100 messages ; renvoie les documents à supprimer (appareil désinscrit). */
export async function sendExpo(docs: QueryDocumentSnapshot[], msgFor: (d: QueryDocumentSnapshot) => Payload) {
  const dead: QueryDocumentSnapshot[] = [];
  let sent = 0;
  for (let i = 0; i < docs.length; i += 100) {
    const batch = docs.slice(i, i + 100);
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(
        batch.map((d) => {
          const msg = msgFor(d);
          return { to: d.get('token'), title: msg.title, body: msg.body, sound: 'default', data: { url: msg.url } };
        }),
      ),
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
export async function sendWeb(docs: QueryDocumentSnapshot[], msgFor: (d: QueryDocumentSnapshot) => Payload) {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey || !docs.length) return { sent: 0, dead: [] as QueryDocumentSnapshot[] };
  const { sendNotification } = await import('web-push');
  const vapidDetails = { subject: process.env.VAPID_SUBJECT ?? 'mailto:contact@gocas.be', publicKey, privateKey };
  const results = await Promise.allSettled(
    docs.map((d) => sendNotification(d.get('subscription') as WebSubscription, JSON.stringify(msgFor(d)), { vapidDetails, TTL: 24 * 3600 })),
  );
  const dead = docs.filter((_, i) => {
    const r = results[i];
    const code = r.status === 'rejected' ? (r.reason as { statusCode?: number })?.statusCode : undefined;
    return code === 404 || code === 410;
  });
  return { sent: results.filter((r) => r.status === 'fulfilled').length, dead };
}

