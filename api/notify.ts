/**
 * POST /api/notify — envoie une notification push aux clients (fonction Vercel, Node.js).
 *
 * Appelée par l'espace gérant (promo publiée, créneau libéré). Le jeton Firebase de l'appelant est vérifié,
 * puis son rôle dans users/{uid} :
 * - gérant (admin) : uniquement les clients ayant déjà réservé dans SON salon (users/{uid}.salonId) ;
 * - super-admin : les clients d'un salon donné (salonId), ou tous les clients.
 * Destinataires : documents pushTokens dont la préférence correspondante est activée.
 * kind « booking » (+ bookingId) : message au seul client d'une réservation (confirmée, refusée,
 * autre créneau proposé), envoyé par le gérant de CE salon ou le super-admin, sans filtre de préférence.
 * Texte : `variants.fr` / `variants.en` selon la langue de l'app de chaque appareil, sinon title / body.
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

type Kind = 'promos' | 'availability' | 'booking';
type Payload = { title: string; body: string; url?: string };
type Text = { title: string; body: string };
const LEGACY_SALON_ID = 'studio-lumiere';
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
async function sendExpo(docs: QueryDocumentSnapshot[], msgFor: (d: QueryDocumentSnapshot) => Payload) {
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
async function sendWeb(docs: QueryDocumentSnapshot[], msgFor: (d: QueryDocumentSnapshot) => Payload) {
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

export async function POST(request: Request) {
  const { auth, db } = admin();

  // 1. Appelant : connecté et gérant (ou super-admin)
  const idToken = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!idToken) return json(401, { error: 'unauthenticated' });
  let uid: string;
  try {
    uid = (await auth.verifyIdToken(idToken)).uid;
  } catch {
    return json(401, { error: 'invalid-token' });
  }
  const caller = await db.doc(`users/${uid}`).get();
  const role = caller.get('role');
  if (role !== 'admin' && role !== 'superadmin') return json(403, { error: 'forbidden' });

  // 2. Message
  const input = (await request.json().catch(() => null)) as {
    kind?: string;
    title?: string;
    body?: string;
    url?: string;
    salonId?: string;
    bookingId?: string;
    variants?: Record<string, Partial<Text>>;
  } | null;
  const kind = input?.kind as Kind;
  const title = input?.title?.trim() ?? '';
  const body = input?.body?.trim() ?? '';
  if (!['promos', 'availability', 'booking'].includes(kind) || !title || title.length > 80 || !body || body.length > 300) {
    return json(400, { error: 'invalid-message' });
  }
  const url = typeof input?.url === 'string' && input.url.startsWith('/') ? input.url : '/';
  const texts: Record<string, Text> = {};
  for (const lang of ['fr', 'en']) {
    const v = input?.variants?.[lang];
    const vt = typeof v?.title === 'string' ? v.title.trim() : '';
    const vb = typeof v?.body === 'string' ? v.body.trim() : '';
    if (vt && vt.length <= 80 && vb && vb.length <= 300) texts[lang] = { title: vt, body: vb };
  }
  const msgFor = (d: QueryDocumentSnapshot): Payload => ({ ...(texts[d.get('lang') as string] ?? { title, body }), url });

  // 3 bis. Message au client d'une réservation : seul le gérant de ce salon (ou le super-admin) peut l'envoyer
  if (kind === 'booking') {
    const id = typeof input?.bookingId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(input.bookingId) ? input.bookingId : null;
    const booking = id ? await db.doc(`bookings/${id}`).get() : null;
    if (!booking?.exists) return json(404, { error: 'booking-not-found' });
    const own = (caller.get('salonId') as string | undefined) ?? LEGACY_SALON_ID;
    if (role === 'admin' && booking.get('salonId') !== own) return json(403, { error: 'other-salon' });
    const docs = (await db.collection('pushTokens').where('userId', '==', booking.get('userId')).get()).docs;
    const [e, w] = await Promise.all([sendExpo(docs.filter((d) => d.get('type') === 'expo'), msgFor), sendWeb(docs.filter((d) => d.get('type') === 'web'), msgFor)]);
    await Promise.all([...e.dead, ...w.dead].map((d) => d.ref.delete()));
    return json(200, { recipients: docs.length, sent: e.sent + w.sent, removed: e.dead.length + w.dead.length });
  }

  // 3. Salon visé : celui du gérant (imposé), ou celui choisi par le super-admin (facultatif)
  const salonId = role === 'admin' ? ((caller.get('salonId') as string | undefined) ?? LEGACY_SALON_ID) : typeof input?.salonId === 'string' && input.salonId ? input.salonId : null;
  if (role === 'admin' && input?.salonId && input.salonId !== salonId) return json(403, { error: 'other-salon' });

  // 4. Destinataires ayant accepté ce type de notification (et, pour un salon, ayant déjà réservé chez lui)
  const snap = await db.collection('pushTokens').where(`prefs.${kind}`, '==', true).get();
  let docs = snap.docs;
  if (salonId) {
    const clients = new Set((await db.collection('bookings').where('salonId', '==', salonId).select('userId').get()).docs.map((b) => b.get('userId') as string));
    docs = docs.filter((d) => clients.has(d.get('userId')));
  }
  const expo = docs.filter((d) => d.get('type') === 'expo');
  const web = docs.filter((d) => d.get('type') === 'web');
  const [e, w] = await Promise.all([sendExpo(expo, msgFor), sendWeb(web, msgFor)]);

  // 5. Ménage : appareils désinscrits
  const dead = [...e.dead, ...w.dead];
  await Promise.all(dead.map((d) => d.ref.delete()));

  return json(200, { recipients: docs.length, sent: e.sent + w.sent, removed: dead.length });
}
