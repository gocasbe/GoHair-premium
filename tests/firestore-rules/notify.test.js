// Test de bout en bout de api/notify.ts sur les émulateurs (Auth + Firestore) :
// contrôle d'accès, validation du message, ciblage par préférence, envoi Web Push réel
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

let POST, db, adminToken, clientToken;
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
  adminToken = boss.idToken;
  clientToken = client.idToken;
  await db.doc(`users/${boss.localId}`).set({ email: 'boss@test.be', role: 'admin' });
  await db.doc(`users/${client.localId}`).set({ email: 'client@test.be', role: 'client' });

  const prefs = (promos, availability) => ({ promos, availability });
  await db.doc('pushTokens/web_ok').set({ userId: client.localId, type: 'web', subscription: subscription('ok'), prefs: prefs(true, false) });
  await db.doc('pushTokens/web_expired').set({ userId: client.localId, type: 'web', subscription: subscription('expired'), prefs: prefs(true, true) });
  await db.doc('pushTokens/web_nopromo').set({ userId: client.localId, type: 'web', subscription: subscription('nopromo'), prefs: prefs(false, true) });
});

after(() => server.close());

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
});
