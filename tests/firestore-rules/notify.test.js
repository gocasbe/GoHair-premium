// Test de bout en bout de api/notify.ts sur les émulateurs (Auth + Firestore) :
// contrôle d'accès, validation du message, ciblage par préférence et par salon, langue de chaque appareil,
// envoi Web Push réel
// (chiffrement compris) vers un faux service de push local, ménage des abonnements expirés.
import { execFileSync } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

// Faux service de push en HTTPS (certificat autosigné : accepté pour ce test uniquement).
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const dir = mkdtempSync(join(tmpdir(), 'push-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
const received = [];
const server = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    received.push({ url: req.url, encoding: req.headers['content-encoding'], vapid: req.headers.authorization, size: Buffer.concat(chunks).length });
    res.statusCode = req.url.includes('expired') ? 410 : 201;
    res.end();
  });
});

const b64url = (buf) => buf.toString('base64url');
const subscription = (path) => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: `https://localhost:${server.address().port}/${path}`, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(randomBytes(16)) } };
};

const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;
const signUp = async (email) => {
  const res = await fetch(`${AUTH}/accounts:signUp?key=test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) });
  return res.json();
};

let POST, db, adminToken, clientToken, superToken;
// Expo Push (exp.host) simulé : on capture les messages envoyés
const expoSent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://exp.host/')) {
    const msgs = JSON.parse(init.body);
    expoSent.push(...msgs);
    return Response.json({ data: msgs.map(() => ({ status: 'ok' })) });
  }
  return realFetch(url, init);
};
const call = (token, body) =>
  POST(new Request('http://localhost/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));

before(async () => {
  await new Promise((r) => server.listen(0, r));
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  process.env.VAPID_PUBLIC_KEY = b64url(ecdh.getPublicKey());
  process.env.VAPID_PRIVATE_KEY = b64url(ecdh.getPrivateKey());
  process.env.VAPID_SUBJECT = 'mailto:test@example.com';
  delete process.env.FIREBASE_SERVICE_ACCOUNT;

  ({ POST } = await import('../../api/notify.ts'));
  // même instance du SDK Admin que la fonction (initialisée ici sur le projet des émulateurs)
  const { initializeApp } = await import('firebase-admin/app');
  initializeApp({ projectId: process.env.GCLOUD_PROJECT });
  const { getFirestore } = await import('firebase-admin/firestore');
  db = getFirestore();
  // nettoie ce que les tests de règles ont pu laisser
  await Promise.all((await db.collection('pushTokens').get()).docs.map((d) => d.ref.delete()));

  const boss = await signUp(`boss${Date.now()}@test.be`);
  const client = await signUp(`client${Date.now()}@test.be`);
  const other = await signUp(`other${Date.now()}@test.be`);
  const gocas = await signUp(`gocas${Date.now()}@test.be`);
  adminToken = boss.idToken;
  clientToken = client.idToken;
  superToken = gocas.idToken;
  await db.doc(`users/${boss.localId}`).set({ email: 'boss@test.be', role: 'admin', salonId: 'studio-lumiere' });
  await db.doc(`users/${client.localId}`).set({ email: 'client@test.be', role: 'client' });
  await db.doc(`users/${other.localId}`).set({ email: 'other@test.be', role: 'client' });
  await db.doc(`users/${gocas.localId}`).set({ email: 'gocas@test.be', role: 'superadmin' });
  await Promise.all((await db.collection('bookings').get()).docs.map((d) => d.ref.delete()));
  // client : déjà venu chez Studio Lumière ; other : seulement à l'Atelier
  await db.doc('bookings/n1').set({ salonId: 'studio-lumiere', userId: client.localId, date: '2030-01-15', time: '10:00', status: 'done' });
  await db.doc('bookings/n2').set({ salonId: 'atelier-capillaire', userId: other.localId, date: '2030-01-15', time: '10:00', status: 'done' });

  const prefs = (promos, availability) => ({ promos, availability });
  await db.doc('pushTokens/web_ok').set({ userId: client.localId, type: 'web', subscription: subscription('ok'), prefs: prefs(true, false) });
  await db.doc('pushTokens/web_expired').set({ userId: client.localId, type: 'web', subscription: subscription('expired'), prefs: prefs(true, true) });
  await db.doc('pushTokens/web_nopromo').set({ userId: client.localId, type: 'web', subscription: subscription('nopromo'), prefs: prefs(false, true), lang: 'fr' });
  await db.doc('pushTokens/expo_other').set({ userId: other.localId, type: 'expo', token: 'ExponentPushToken[other]', prefs: prefs(true, true), lang: 'en' });
});

after(() => {
  server.close();
  globalThis.fetch = realFetch;
});

describe('POST /api/notify', () => {
  it('refuse sans jeton ou avec un jeton invalide (401)', async () => {
    assert.equal((await call(null, { kind: 'promos', title: 'a', body: 'b' })).status, 401);
    assert.equal((await call('nimportequoi', { kind: 'promos', title: 'a', body: 'b' })).status, 401);
  });

  it('refuse un client qui n’est pas gérant (403)', async () => {
    assert.equal((await call(clientToken, { kind: 'promos', title: 'a', body: 'b' })).status, 403);
  });

  it('refuse un message invalide (400)', async () => {
    assert.equal((await call(adminToken, { kind: 'spam', title: 'a', body: 'b' })).status, 400);
    assert.equal((await call(adminToken, { kind: 'promos', title: '', body: 'b' })).status, 400);
    assert.equal((await call(adminToken, { kind: 'promos', title: 'x'.repeat(81), body: 'b' })).status, 400);
  });

  it('envoie aux seuls appareils qui acceptent les promos et supprime les abonnements expirés', async () => {
    received.length = 0;
    const res = await call(adminToken, { kind: 'promos', title: '-20 % sur les coupes', body: 'Toute la semaine', url: '/home' });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.deepEqual(out, { recipients: 2, sent: 1, removed: 1 });
    // message réellement chiffré et signé (VAPID) comme l'exige le standard Web Push
    const ok = received.find((r) => r.url === '/ok');
    assert.ok(ok && ok.encoding === 'aes128gcm' && ok.vapid?.startsWith('vapid ') && ok.size > 0);
    assert.ok(!received.some((r) => r.url === '/nopromo'));
    assert.equal((await db.doc('pushTokens/web_expired').get()).exists, false);
    assert.equal((await db.doc('pushTokens/web_ok').get()).exists, true);
  });

  it('cible séparément les créneaux libérés', async () => {
    received.length = 0;
    const out = await (await call(adminToken, { kind: 'availability', title: 'Un créneau vient de se libérer', body: 'Studio Lumière : 15 h' })).json();
    assert.deepEqual(out, { recipients: 1, sent: 1, removed: 0 });
    assert.deepEqual(received.map((r) => r.url), ['/nopromo']);
  });

  it("un gérant ne vise que les clients de son salon, jamais ceux d'un autre", async () => {
    expoSent.length = 0;
    const out = await (await call(adminToken, { kind: 'availability', title: 'a', body: 'b', salonId: 'studio-lumiere' })).json();
    assert.equal(out.recipients, 1);
    assert.equal(expoSent.length, 0);
    assert.equal((await call(adminToken, { kind: 'availability', title: 'a', body: 'b', salonId: 'atelier-capillaire' })).status, 403);
  });

  it('message de réservation : au seul client concerné, par le gérant de ce salon ou le super-admin', async () => {
    expoSent.length = 0;
    received.length = 0;
    // « other » (appareil Expo, en anglais) a une demande chez Studio Lumière
    const other = (await db.collection('pushTokens').doc('expo_other').get()).get('userId');
    await db.doc('bookings/n3').set({ salonId: 'studio-lumiere', userId: other, date: '2030-01-16', time: '11:00', status: 'pending' });
    const msg = { kind: 'booking', title: 'Nouveau créneau proposé', body: 'Jeudi 14 h', url: '/bookings', variants: { en: { title: 'New time proposed', body: 'Thursday 2 pm' } } };
    const out = await (await call(adminToken, { ...msg, bookingId: 'n3' })).json();
    assert.equal(out.recipients, 1);
    assert.deepEqual(expoSent.map((m) => [m.to, m.title]), [['ExponentPushToken[other]', 'New time proposed']]);
    assert.equal(received.length, 0);
    assert.equal((await call(adminToken, { ...msg, bookingId: 'n2' })).status, 403);
    assert.equal((await call(adminToken, { ...msg, bookingId: 'nope' })).status, 404);
    assert.equal((await call(clientToken, { ...msg, bookingId: 'n3' })).status, 403);
    assert.equal((await (await call(superToken, { ...msg, bookingId: 'n2' })).json()).recipients, 1);
    await db.doc('bookings/n3').delete();
  });

  it('le super-admin vise un salon ou tous les clients, chacun dans sa langue', async () => {
    expoSent.length = 0;
    received.length = 0;
    const variants = { fr: { title: 'Créneau libre', body: 'Demain 15 h' }, en: { title: 'Free slot', body: 'Tomorrow 3 pm' } };
    const one = await (await call(superToken, { kind: 'availability', title: 'x', body: 'y', salonId: 'atelier-capillaire', variants })).json();
    assert.equal(one.recipients, 1);
    assert.deepEqual(expoSent.map((m) => [m.title, m.body]), [['Free slot', 'Tomorrow 3 pm']]);
    const all = await (await call(superToken, { kind: 'availability', title: 'x', body: 'y', variants })).json();
    assert.equal(all.recipients, 2);
  });
});

describe('Rappels planifiés (api/reminders)', () => {
  const day = (n) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date());
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  it('J-7 à tous les appareils, J-1 au web seulement, une seule fois par créneau', async () => {
    const { sendReminders } = await import('../../api/reminders.ts');
    const other = (await db.collection('pushTokens').doc('expo_other').get()).get('userId');
    const client = (await db.collection('pushTokens').doc('web_ok').get()).get('userId');
    await db.doc('salons/studio-lumiere').set({ name: 'Studio Lumière' }, { merge: true });
    await db.doc('bookings/r1').set({ salonId: 'studio-lumiere', userId: other, date: day(7), time: '14:00', status: 'confirmed' });
    await db.doc('bookings/r2').set({ salonId: 'studio-lumiere', userId: client, date: day(1), time: '10:30', status: 'pending' });
    await db.doc('bookings/r3').set({ salonId: 'studio-lumiere', userId: other, date: day(1), time: '11:00', status: 'confirmed' });
    await db.doc('bookings/r4').set({ salonId: 'studio-lumiere', userId: other, date: day(7), time: '09:00', status: 'canceled' });
    expoSent.length = 0;
    received.length = 0;

    const first = await sendReminders();
    // r1 : l'appareil Expo d'« other » (en anglais) ; r3 : rien (apps : rappel local) ; r4 annulé : rien
    assert.deepEqual(expoSent.map((m) => m.title), ['Your appointment is in one week']);
    assert.match(expoSent[0].body, /2:00 PM at Studio Lumière/);
    assert.equal(first.week, 1);
    // r2 : appareils web du client qui acceptent des notifications (web_ok, web_nopromo)
    assert.ok(first.day >= 1);
    assert.equal((await db.doc('bookings/r2').get()).get('reminded.day'), `${day(1)} 10:30`);

    expoSent.length = 0;
    const again = await sendReminders();
    assert.deepEqual(again, { week: 0, day: 0 });
    assert.equal(expoSent.length, 0);

    // déplacé à une autre heure le même jour : rappelé pour le nouveau créneau
    await db.doc('bookings/r1').update({ time: '16:00' });
    const moved = await sendReminders();
    assert.equal(moved.week, 1);
    await Promise.all(['r1', 'r2', 'r3', 'r4'].map((id) => db.doc(`bookings/${id}`).delete()));
  });
});

