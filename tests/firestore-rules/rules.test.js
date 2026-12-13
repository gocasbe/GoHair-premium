// Tests des règles Firestore (sprint 1 : confidentialité, prix, double réservation).
// Lancer depuis la racine : npm run test:rules
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';

const SALON = 'studio-lumiere';
const DAY = '2030-01-15';
const slotId = (b) => `${b.salonId}_${b.date}_${b.time}_${b.staffId}`;

let env;
const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@test.be` }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

const booking = (uid, patch = {}) => ({
  salonId: SALON,
  customer: 'Camille Martin',
  name: 'Camille Martin',
  phone: '+32 470 12 34 56',
  userId: uid,
  serviceIds: ['v1'],
  staffId: 'e1',
  date: DAY,
  time: '10:00',
  status: 'pending',
  total: 45,
  pay: 'onsite',
  ...patch,
});
const lock = (b, bookingId) => ({ salonId: b.salonId, date: b.date, time: b.time, staffId: b.staffId, bookingId });

/** Réservation + verrou dans une seule écriture groupée, comme le fait l'app. */
const book = (db, id, b, { withLock = true } = {}) => {
  const batch = writeBatch(db);
  batch.set(doc(db, 'bookings', id), b);
  if (withLock) batch.set(doc(db, 'slots', slotId(b)), lock(b, id));
  return batch.commit();
};

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-gohair',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/boss'), { email: 'boss@test.be', role: 'admin' });
    await setDoc(doc(db, 'services/v1'), { name: { fr: 'Coupe', en: 'Cut' }, category: 'women', price: 45, duration: 60, active: true });
    await setDoc(doc(db, 'services/v2'), { name: { fr: 'Couleur', en: 'Colour' }, category: 'women', price: 70, duration: 90, active: true });
    await setDoc(doc(db, 'services/off'), { name: { fr: 'Ancien', en: 'Old' }, category: 'men', price: 10, duration: 10, active: false });
  });
});

/** Alice a déjà une réservation b1 (10:00 avec e1). */
const seedAlice = async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const b = booking('alice');
    await setDoc(doc(db, 'bookings/b1'), b);
    await setDoc(doc(db, 'slots', slotId(b)), lock(b, 'b1'));
  });
};

describe('Création de réservation', () => {
  it('accepte une réservation correcte avec son verrou', async () => {
    await assertSucceeds(book(as('alice'), 'b1', booking('alice')));
  });

  it('accepte plusieurs prestations au bon prix', async () => {
    await assertSucceeds(book(as('alice'), 'b1', booking('alice', { serviceIds: ['v1', 'v2'], total: 115 })));
  });

  it('refuse la double réservation du même créneau', async () => {
    await seedAlice();
    await assertFails(book(as('bob'), 'b2', booking('bob')));
  });

  it('accepte le même créneau avec un·e autre coiffeur·se', async () => {
    await seedAlice();
    await assertSucceeds(book(as('bob'), 'b2', booking('bob', { staffId: 'e2' })));
  });

  it('refuse une réservation sans verrou de créneau', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice'), { withLock: false }));
  });

  it('refuse un prix modifié', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { total: 1 })));
  });

  it('refuse une prestation inconnue ou désactivée', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { serviceIds: ['nope'], total: 0 })));
    await assertFails(book(as('alice'), 'b1', booking('alice', { serviceIds: ['off'], total: 10 })));
  });

  it('refuse plus de 5 prestations', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { serviceIds: ['v1', 'v1', 'v1', 'v1', 'v1', 'v1'], total: 270 })));
  });

  it("refuse de réserver au nom de quelqu'un d'autre ou avec un statut confirmé", async () => {
    await assertFails(book(as('bob'), 'b1', booking('alice')));
    await assertFails(book(as('alice'), 'b1', booking('alice', { status: 'confirmed' })));
  });

  it('refuse un champ inattendu', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { paid: true })));
  });

  it('refuse un verrou sans réservation correspondante', async () => {
    const b = booking('alice');
    await assertFails(setDoc(doc(as('alice'), 'slots', slotId(b)), lock(b, 'ghost')));
  });
});

describe('Confidentialité', () => {
  it("un client ne lit pas la réservation d'un autre", async () => {
    await seedAlice();
    await assertFails(getDoc(doc(as('bob'), 'bookings/b1')));
    await assertFails(getDocs(query(collection(as('bob'), 'bookings'), where('salonId', '==', SALON))));
  });

  it('un client lit ses propres réservations', async () => {
    await seedAlice();
    await assertSucceeds(getDoc(doc(as('alice'), 'bookings/b1')));
    await assertSucceeds(getDocs(query(collection(as('alice'), 'bookings'), where('userId', '==', 'alice'))));
  });

  it('le gérant lit toutes les réservations, avec nom et téléphone', async () => {
    await seedAlice();
    const snap = await assertSucceeds(getDocs(query(collection(as('boss'), 'bookings'), where('date', '>=', DAY))));
    const b1 = snap.docs.find((d) => d.id === 'b1').data();
    if (b1.name !== 'Camille Martin' || b1.phone !== '+32 470 12 34 56') throw new Error('nom ou téléphone manquant');
  });

  it('les créneaux pris sont lisibles par les clients connectés seulement', async () => {
    await seedAlice();
    const q = (db) => getDocs(query(collection(db, 'slots'), where('salonId', '==', SALON), where('date', '==', DAY)));
    await assertSucceeds(q(as('bob')));
    await assertFails(q(anon()));
  });

  it('personne ne peut se déclarer gérant à l’inscription', async () => {
    await assertFails(setDoc(doc(as('eve'), 'users/eve'), { email: 'eve@test.be', role: 'admin' }));
    await assertSucceeds(setDoc(doc(as('eve'), 'users/eve'), { email: 'eve@test.be', role: 'client' }));
  });
});

describe('Annulation', () => {
  it('le client annule en libérant le créneau', async () => {
    await seedAlice();
    const db = as('alice');
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), { status: 'canceled' });
    batch.delete(doc(db, 'slots', slotId(booking('alice'))));
    await assertSucceeds(batch.commit());
  });

  it("refuse une annulation qui laisse le créneau bloqué", async () => {
    await seedAlice();
    await assertFails(updateDoc(doc(as('alice'), 'bookings/b1'), { status: 'canceled' }));
  });

  it("un autre client ne peut ni annuler ni libérer le créneau d'Alice", async () => {
    await seedAlice();
    const db = as('bob');
    await assertFails(deleteDoc(doc(db, 'slots', slotId(booking('alice')))));
    await assertFails(updateDoc(doc(db, 'bookings/b1'), { status: 'canceled' }));
  });

  it('une ancienne réservation sans verrou reste annulable', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'bookings/old'), booking('alice', { staffId: null })));
    await assertSucceeds(updateDoc(doc(as('alice'), 'bookings/old'), { status: 'canceled' }));
  });

  it('le gérant refuse une demande et libère le créneau', async () => {
    await seedAlice();
    const db = as('boss');
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), { status: 'canceled' });
    batch.delete(doc(db, 'slots', slotId(booking('alice'))));
    await assertSucceeds(batch.commit());
  });
});

describe('Déplacement', () => {
  const move = (db, patch, { releaseOld = true } = {}) => {
    const next = booking('alice', patch);
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), patch);
    batch.set(doc(db, 'slots', slotId(next)), lock(next, 'b1'));
    if (releaseOld) batch.delete(doc(db, 'slots', slotId(booking('alice'))));
    return batch.commit();
  };

  it('le client déplace son rendez-vous (nouveau verrou, ancien libéré)', async () => {
    await seedAlice();
    await assertSucceeds(move(as('alice'), { time: '11:00' }));
  });

  it("refuse un déplacement qui garde l'ancien créneau bloqué", async () => {
    await seedAlice();
    await assertFails(move(as('alice'), { time: '11:00' }, { releaseOld: false }));
  });

  it('refuse un déplacement sur un créneau déjà pris', async () => {
    await seedAlice();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const b = booking('bob', { time: '11:00' });
      await setDoc(doc(ctx.firestore(), 'bookings/b2'), b);
      await setDoc(doc(ctx.firestore(), 'slots', slotId(b)), lock(b, 'b2'));
    });
    await assertFails(move(as('alice'), { time: '11:00' }));
  });

  it('modifie les prestations au bon prix, refuse un prix faux', async () => {
    await seedAlice();
    await assertFails(updateDoc(doc(as('alice'), 'bookings/b1'), { serviceIds: ['v2'], total: 45 }));
    await assertSucceeds(updateDoc(doc(as('alice'), 'bookings/b1'), { serviceIds: ['v2'], total: 70 }));
  });

  it('le client ne peut pas confirmer lui-même sa réservation', async () => {
    await seedAlice();
    await assertFails(updateDoc(doc(as('alice'), 'bookings/b1'), { status: 'confirmed' }));
  });
});
