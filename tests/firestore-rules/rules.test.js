// Tests des règles Firestore : confidentialité, prix, double réservation, multi-salons, horaires, photos.
// Lancer depuis la racine : npm run test:rules
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';

const SALON = 'studio-lumiere';
const OTHER = 'atelier-capillaire';
const DAY = '2030-01-15'; // mardi
const SUNDAY = '2030-01-20';
const HOURS = { 1: { open: '09:00', close: '19:00' }, 2: { open: '09:00', close: '19:00' }, 3: { open: '09:00', close: '19:00' }, 4: { open: '09:00', close: '19:00' }, 5: { open: '09:00', close: '19:00' }, 6: { open: '09:00', close: '19:00' }, 7: null };
const salonDoc = (patch = {}) => ({ name: 'Studio Lumière', area: 'Mons', address: 'Rue de Nimy 12', tags: ['women'], hours: HOURS, closures: [], active: true, ...patch });
const slotId = (b) => `${b.salonId}_${b.date}_${b.time}_${b.staffId}`;
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Tranches de 30 min couvertes par une réservation (comme l'app). */
const times = (b) => Array.from({ length: Math.max(1, Math.ceil(b.duration / 30)) }, (_, i) => fromMin(toMin(b.time) + i * 30));
const locks = (b, id) => times(b).map((time) => ({ salonId: b.salonId, date: b.date, time, staffId: b.staffId, bookingId: id }));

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
  duration: 60,
  pay: 'onsite',
  ...patch,
});
const lock = (b, bookingId) => ({ salonId: b.salonId, date: b.date, time: b.time, staffId: b.staffId, bookingId });

/** Réservation + verrou dans une seule écriture groupée, comme le fait l'app. */
const book = (db, id, b, { withLock = true } = {}) => {
  const batch = writeBatch(db);
  batch.set(doc(db, 'bookings', id), b);
  if (withLock) locks(b, id).forEach((l) => batch.set(doc(db, 'slots', slotId(l)), l));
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
    // boss : gérant de Studio Lumière ; legacy : ancien gérant sans salonId ; rival : gérant d'un autre salon ; gocas : super-admin
    await setDoc(doc(db, 'users/boss'), { email: 'boss@test.be', role: 'admin', salonId: SALON });
    await setDoc(doc(db, 'users/legacy'), { email: 'legacy@test.be', role: 'admin' });
    await setDoc(doc(db, 'users/rival'), { email: 'rival@test.be', role: 'admin', salonId: OTHER });
    await setDoc(doc(db, 'users/gocas'), { email: 'gocas@test.be', role: 'superadmin' });
    await setDoc(doc(db, 'users/carla'), { email: 'carla@test.be', role: 'client' });
    for (const sid of [SALON, OTHER]) {
      await setDoc(doc(db, 'salons', sid), salonDoc(sid === OTHER ? { name: 'Atelier', hours: { ...HOURS, 1: null }, closures: ['2030-01-16'] } : {}));
      await setDoc(doc(db, 'salons', sid, 'services/v1'), { name: { fr: 'Coupe', en: 'Cut' }, category: 'women', price: sid === OTHER ? 50 : 45, duration: 60, active: true });
      await setDoc(doc(db, 'salons', sid, 'services/v2'), { name: { fr: 'Couleur', en: 'Colour' }, category: 'women', price: 70, duration: 90, active: true });
      await setDoc(doc(db, 'salons', sid, 'services/off'), { name: { fr: 'Ancien', en: 'Old' }, category: 'men', price: 10, duration: 10, active: false });
      await setDoc(doc(db, 'salons', sid, 'staff/e1'), { name: 'Sophie', role: { fr: 'Coiffeuse', en: 'Stylist' }, active: true, absences: [] });
      await setDoc(doc(db, 'salons', sid, 'staff/e2'), { name: 'Thomas', role: { fr: 'Barbier', en: 'Barber' }, active: true, absences: [] });
      await setDoc(doc(db, 'salons', sid, 'staff/e3'), { name: 'Inès', role: { fr: 'Coloriste', en: 'Colourist' }, active: true, absences: [DAY] });
      await setDoc(doc(db, 'salons', sid, 'staff/e4'), { name: 'Léo', role: { fr: 'Apprenti', en: 'Apprentice' }, active: false });
    }
  });
});

/** Alice a déjà une réservation b1 (10:00 avec e1). */
const seedAlice = async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const b = booking('alice');
    await setDoc(doc(db, 'bookings/b1'), b);
    for (const l of locks(b, 'b1')) await setDoc(doc(db, 'slots', slotId(l)), l);
  });
};

describe('Création de réservation', () => {
  it('accepte une réservation correcte avec son verrou', async () => {
    await assertSucceeds(book(as('alice'), 'b1', booking('alice')));
  });

  it('accepte plusieurs prestations au bon prix et à la bonne durée', async () => {
    await assertSucceeds(book(as('alice'), 'b1', booking('alice', { serviceIds: ['v1', 'v2'], total: 115, duration: 150 })));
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

  it('refuse une durée fausse ou absente', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { duration: 30 })));
    const { duration: _d, ...noDuration } = booking('alice');
    const db = as('alice');
    const batch = writeBatch(db);
    batch.set(doc(db, 'bookings/b2'), noDuration);
    locks(booking('alice'), 'b2').forEach((l) => batch.set(doc(db, 'slots', slotId(l)), l));
    await assertFails(batch.commit());
  });

  it('refuse un rendez-vous qui finit après la fermeture ou hors de la grille de 30 min', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { time: '18:30' })));
    await assertSucceeds(book(as('alice'), 'b2', booking('alice', { time: '18:00' })));
    await assertFails(book(as('alice'), 'b3', booking('alice', { time: '10:15' })));
    await assertFails(book(as('alice'), 'b4', booking('alice', { time: '08:30' })));
  });

  it('une coloration de 90 min bloque les créneaux suivants', async () => {
    await assertSucceeds(book(as('alice'), 'b1', booking('alice', { serviceIds: ['v2'], total: 70, duration: 90 })));
    await assertFails(book(as('bob'), 'b2', booking('bob', { time: '10:30' })));
    await assertFails(book(as('bob'), 'b3', booking('bob', { time: '11:00', serviceIds: ['v2'], total: 70, duration: 90 })));
    await assertSucceeds(book(as('bob'), 'b4', booking('bob', { time: '11:30' })));
  });

  it("refuse un verrou en dehors de la durée de la réservation", async () => {
    await seedAlice();
    const l = { salonId: SALON, date: DAY, time: '12:00', staffId: 'e1', bookingId: 'b1' };
    await assertFails(setDoc(doc(as('alice'), 'slots', slotId(l)), l));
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

  it('le gérant lit les réservations de son salon, avec nom et téléphone', async () => {
    await seedAlice();
    const snap = await assertSucceeds(getDocs(query(collection(as('boss'), 'bookings'), where('salonId', '==', SALON), where('date', '>=', DAY))));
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
    await assertFails(setDoc(doc(as('eve'), 'users/eve'), { email: 'eve@test.be', role: 'client', salonId: SALON }));
    await assertSucceeds(setDoc(doc(as('eve'), 'users/eve'), { email: 'eve@test.be', role: 'client' }));
  });
});

describe('Annulation', () => {
  it('le client annule en libérant le créneau', async () => {
    await seedAlice();
    const db = as('alice');
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), { status: 'canceled' });
    locks(booking('alice'), 'b1').forEach((l) => batch.delete(doc(db, 'slots', slotId(l))));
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
    locks(booking('alice'), 'b1').forEach((l) => batch.delete(doc(db, 'slots', slotId(l))));
    await assertSucceeds(batch.commit());
  });
});

describe('Déplacement', () => {
  /** Comme l'app : pose les verrous manquants, libère ceux qui ne sont plus couverts. */
  const move = (db, patch, { releaseOld = true } = {}) => {
    const before = locks(booking('alice'), 'b1').map(slotId);
    const after = locks(booking('alice', patch), 'b1');
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), patch);
    after.filter((l) => !before.includes(slotId(l))).forEach((l) => batch.set(doc(db, 'slots', slotId(l)), l));
    if (releaseOld) before.filter((k) => !after.map(slotId).includes(k)).forEach((k) => batch.delete(doc(db, 'slots', k)));
    return batch.commit();
  };

  it('le client déplace son rendez-vous (nouveau verrou, ancien libéré)', async () => {
    await seedAlice();
    await assertSucceeds(move(as('alice'), { time: '11:00' }));
  });

  it('le client avance son rendez-vous sur un créneau qui chevauche l\u2019ancien', async () => {
    await seedAlice();
    await assertSucceeds(move(as('alice'), { time: '09:30' }));
  });

  it('le client recule son rendez-vous sur un créneau qui chevauche l\u2019ancien', async () => {
    await seedAlice();
    await assertSucceeds(move(as('alice'), { time: '10:30' }));
  });

  it("refuse un déplacement qui garde l'ancien créneau bloqué", async () => {
    await seedAlice();
    await assertFails(move(as('alice'), { time: '11:00' }, { releaseOld: false }));
  });

  it('refuse un déplacement sur un créneau déjà pris', async () => {
    await seedAlice();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const b = booking('bob', { time: '12:00' });
      await setDoc(doc(ctx.firestore(), 'bookings/b2'), b);
      for (const l of locks(b, 'b2')) await setDoc(doc(ctx.firestore(), 'slots', slotId(l)), l);
    });
    await assertFails(move(as('alice'), { time: '11:30' }));
  });

  it('modifie les prestations au bon prix, refuse un prix faux', async () => {
    await seedAlice();
    await assertFails(move(as('alice'), { serviceIds: ['v2'], total: 45, duration: 90 }));
    await assertSucceeds(move(as('alice'), { serviceIds: ['v2'], total: 70, duration: 90 }));
  });

  it('reste dans les limites d’évaluation avec 5 prestations (création puis déplacement)', async () => {
    const five = { serviceIds: ['v1', 'v2', 'v1', 'v2', 'v1'], total: 275, duration: 360 };
    await assertSucceeds(book(as('alice'), 'b1', booking('alice', { ...five, time: '09:00' })));
    const before = locks(booking('alice', { ...five, time: '09:00' }), 'b1');
    const after = locks(booking('alice', { ...five, time: '09:30', serviceIds: ['v2', 'v1', 'v2', 'v1', 'v2'], total: 300, duration: 390 }), 'b1');
    const db = as('alice');
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), { time: '09:30', serviceIds: ['v2', 'v1', 'v2', 'v1', 'v2'], total: 300, duration: 390 });
    after.filter((l) => !before.map(slotId).includes(slotId(l))).forEach((l) => batch.set(doc(db, 'slots', slotId(l)), l));
    before.filter((l) => !after.map(slotId).includes(slotId(l))).forEach((l) => batch.delete(doc(db, 'slots', slotId(l))));
    await assertSucceeds(batch.commit());
  });

  it('le client ne peut pas confirmer lui-même sa réservation', async () => {
    await seedAlice();
    await assertFails(updateDoc(doc(as('alice'), 'bookings/b1'), { status: 'confirmed' }));
  });
});

describe('Proposition d’un autre créneau par le salon', () => {
  const FROM = { date: DAY, time: '10:00', staffId: 'e1' };
  /** Le gérant (ou super-admin) déplace b1 à 14:00 avec e2, réserve le nouveau créneau et libère l'ancien. */
  const propose = (db) => {
    const next = booking('alice', { time: '14:00', staffId: 'e2' });
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), { time: '14:00', staffId: 'e2', status: 'pending', proposedFrom: FROM });
    locks(next, 'b1').forEach((l) => batch.set(doc(db, 'slots', slotId(l)), l));
    locks(booking('alice'), 'b1').forEach((l) => batch.delete(doc(db, 'slots', slotId(l))));
    return batch.commit();
  };
  const seedProposed = async () => {
    await seedAlice();
    await env.withSecurityRulesDisabled((ctx) => propose(ctx.firestore()));
  };

  it('le gérant du salon et le super-admin proposent un autre créneau', async () => {
    await seedAlice();
    await assertSucceeds(propose(as('boss')));
    await seedAlice();
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const l of locks(booking('alice', { time: '14:00', staffId: 'e2' }), 'b1')) await deleteDoc(doc(ctx.firestore(), 'slots', slotId(l)));
      await setDoc(doc(ctx.firestore(), 'bookings/b1'), booking('alice'));
    });
    await assertSucceeds(propose(as('gocas')));
  });

  it("le gérant d'un autre salon ne peut rien proposer", async () => {
    await seedAlice();
    await assertFails(propose(as('rival')));
  });

  it('le client accepte : le rendez-vous est confirmé', async () => {
    await seedProposed();
    await assertSucceeds(updateDoc(doc(as('alice'), 'bookings/b1'), { status: 'confirmed', proposedFrom: deleteField() }));
  });

  it('le client refuse : le rendez-vous est annulé et le créneau libéré', async () => {
    await seedProposed();
    const db = as('alice');
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings/b1'), { status: 'canceled' });
    locks(booking('alice', { time: '14:00', staffId: 'e2' }), 'b1').forEach((l) => batch.delete(doc(db, 'slots', slotId(l))));
    await assertSucceeds(batch.commit());
  });

  it("le client ne peut pas profiter de l'acceptation pour changer autre chose", async () => {
    await seedProposed();
    await assertFails(updateDoc(doc(as('alice'), 'bookings/b1'), { status: 'confirmed', proposedFrom: deleteField(), total: 1 }));
    await assertFails(updateDoc(doc(as('alice'), 'bookings/b1'), { status: 'confirmed' }));
  });

  it("un autre client ne peut pas accepter à sa place", async () => {
    await seedProposed();
    await assertFails(updateDoc(doc(as('bob'), 'bookings/b1'), { status: 'confirmed', proposedFrom: deleteField() }));
  });

  it('le client ne peut pas se créer une fausse proposition', async () => {
    await seedAlice();
    await assertFails(updateDoc(doc(as('alice'), 'bookings/b1'), { proposedFrom: FROM }));
    await assertFails(book(as('carla'), 'b9', booking('carla', { time: '16:00', proposedFrom: FROM })));
  });
});

describe('Horaires, fermetures et absences', () => {
  it('refuse un jour de fermeture hebdomadaire (dimanche)', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { date: SUNDAY })));
  });

  it('suit les horaires propres à chaque salon', async () => {
    // Atelier : fermé le lundi 14/01 et exceptionnellement le mercredi 16/01
    await assertFails(book(as('alice'), 'b1', booking('alice', { salonId: OTHER, date: '2030-01-14', total: 50 })));
    await assertFails(book(as('alice'), 'b2', booking('alice', { salonId: OTHER, date: '2030-01-16', total: 50 })));
    await assertSucceeds(book(as('alice'), 'b3', booking('alice', { salonId: OTHER, total: 50 })));
    // ouvert le lundi chez Studio Lumière
    await assertSucceeds(book(as('alice'), 'b4', booking('alice', { date: '2030-01-14' })));
  });

  it('applique la fermeture plus tôt du samedi', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'salons', SALON), { 'hours.6': { open: '09:00', close: '17:00' } }));
    await assertFails(book(as('alice'), 'b1', booking('alice', { date: '2030-01-19', time: '16:30' })));
    await assertSucceeds(book(as('alice'), 'b2', booking('alice', { date: '2030-01-19', time: '16:00' })));
  });

  it('refuse un·e coiffeur·se absent·e, non réservable ou inconnu·e', async () => {
    await assertFails(book(as('alice'), 'b1', booking('alice', { staffId: 'e3' })));
    await assertFails(book(as('alice'), 'b2', booking('alice', { staffId: 'e4' })));
    await assertFails(book(as('alice'), 'b3', booking('alice', { staffId: 'ghost' })));
    await assertSucceeds(book(as('alice'), 'b4', booking('alice', { staffId: 'e3', date: '2030-01-17' })));
  });

  it('refuse un salon masqué ou inexistant', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'salons', OTHER), { active: false }));
    await assertFails(book(as('alice'), 'b1', booking('alice', { salonId: OTHER, total: 50 })));
    await assertFails(book(as('alice'), 'b2', booking('alice', { salonId: 'nowhere' })));
  });

  it('contrôle le prix avec le catalogue du salon réservé', async () => {
    // même prestation v1 : 45 € chez Studio Lumière, 50 € à l'Atelier
    await assertFails(book(as('alice'), 'b1', booking('alice', { salonId: OTHER, total: 45 })));
  });
});

describe('Multi-salons : un gérant par salon', () => {
  it("le gérant ne lit pas les réservations d'un autre salon", async () => {
    await seedAlice();
    await assertFails(getDoc(doc(as('rival'), 'bookings/b1')));
    await assertFails(getDocs(query(collection(as('rival'), 'bookings'), where('salonId', '==', SALON))));
    await assertSucceeds(getDocs(query(collection(as('rival'), 'bookings'), where('salonId', '==', OTHER))));
  });

  it("le gérant ne traite pas les réservations d'un autre salon", async () => {
    await seedAlice();
    await assertFails(updateDoc(doc(as('rival'), 'bookings/b1'), { status: 'confirmed' }));
    await assertFails(deleteDoc(doc(as('rival'), 'slots', slotId(booking('alice')))));
    await assertSucceeds(updateDoc(doc(as('boss'), 'bookings/b1'), { status: 'confirmed' }));
  });

  it('le gérant ne déplace pas une réservation vers un autre salon', async () => {
    await seedAlice();
    await assertFails(updateDoc(doc(as('boss'), 'bookings/b1'), { salonId: OTHER }));
  });

  it('un ancien compte gérant (sans salonId) gère Studio Lumière', async () => {
    await seedAlice();
    await assertSucceeds(updateDoc(doc(as('legacy'), 'bookings/b1'), { status: 'confirmed' }));
    await assertFails(getDocs(query(collection(as('legacy'), 'bookings'), where('salonId', '==', OTHER))));
  });

  it('le super-admin lit toutes les réservations', async () => {
    await seedAlice();
    await assertSucceeds(getDocs(query(collection(as('gocas'), 'bookings'), where('date', '>=', DAY))));
    await assertFails(getDocs(query(collection(as('boss'), 'bookings'), where('date', '>=', DAY))));
  });

  it('chaque gérant modifie la fiche, les prestations et l’équipe de son salon uniquement', async () => {
    const svc = { name: { fr: 'Brushing', en: 'Blow-dry' }, category: 'women', price: 30, duration: 30, active: true };
    await assertSucceeds(updateDoc(doc(as('boss'), 'salons', SALON), { area: 'Grand-Place', closures: ['2030-12-25'] }));
    await assertSucceeds(setDoc(doc(as('boss'), 'salons', SALON, 'services/v9'), svc));
    await assertSucceeds(updateDoc(doc(as('boss'), 'salons', SALON, 'staff/e1'), { absences: ['2030-02-01'] }));
    await assertFails(updateDoc(doc(as('rival'), 'salons', SALON), { area: 'Ailleurs' }));
    await assertFails(setDoc(doc(as('rival'), 'salons', SALON, 'services/v9'), svc));
    await assertFails(deleteDoc(doc(as('rival'), 'salons', SALON, 'staff/e1')));
    await assertFails(setDoc(doc(as('alice'), 'salons', SALON, 'services/v9'), svc));
  });

  it('refuse une prestation mal formée (durée, prix, champ inconnu)', async () => {
    const svc = { name: { fr: 'X', en: 'X' }, category: 'women', price: 30, duration: 30, active: true };
    await assertFails(setDoc(doc(as('boss'), 'salons', SALON, 'services/x1'), { ...svc, duration: 1000 }));
    await assertFails(setDoc(doc(as('boss'), 'salons', SALON, 'services/x2'), { ...svc, price: -5 }));
    await assertFails(setDoc(doc(as('boss'), 'salons', SALON, 'services/x3'), { ...svc, hack: true }));
  });

  it('un gérant ne peut pas s’attribuer une note ni changer de salon', async () => {
    await assertFails(updateDoc(doc(as('boss'), 'salons', SALON), { rating: 5, reviews: 999 }));
    await assertFails(updateDoc(doc(as('boss'), 'users/boss'), { salonId: OTHER }));
    await assertFails(updateDoc(doc(as('boss'), 'users/boss'), { role: 'superadmin' }));
    await assertSucceeds(updateDoc(doc(as('gocas'), 'salons', SALON), { rating: 4.8, reviews: 31 }));
  });

  it('seul le super-admin crée un salon ; le gérant peut créer la fiche manquante du sien', async () => {
    const data = salonDoc({ name: 'Nouveau', active: false });
    await assertFails(setDoc(doc(as('alice'), 'salons/nouveau'), data));
    await assertFails(setDoc(doc(as('boss'), 'salons/nouveau'), data));
    await assertSucceeds(setDoc(doc(as('gocas'), 'salons/nouveau'), data));
    await env.withSecurityRulesDisabled((ctx) => deleteDoc(doc(ctx.firestore(), 'salons', SALON)));
    await assertSucceeds(setDoc(doc(as('boss'), 'salons', SALON), salonDoc()));
    await assertFails(setDoc(doc(as('gocas'), 'salons/Bad_ID'), data));
  });

  it('le super-admin nomme et retire un gérant ; personne d’autre', async () => {
    await assertSucceeds(getDocs(query(collection(as('gocas'), 'users'), where('email', 'in', ['carla@test.be']))));
    await assertFails(getDocs(query(collection(as('boss'), 'users'), where('email', 'in', ['carla@test.be']))));
    await assertFails(updateDoc(doc(as('boss'), 'users/carla'), { role: 'admin', salonId: SALON }));
    await assertFails(updateDoc(doc(as('gocas'), 'users/carla'), { role: 'admin', salonId: 'nowhere' }));
    await assertFails(updateDoc(doc(as('gocas'), 'users/carla'), { role: 'superadmin' }));
    await assertSucceeds(updateDoc(doc(as('gocas'), 'users/carla'), { role: 'admin', salonId: OTHER }));
    await assertSucceeds(updateDoc(doc(as('gocas'), 'users/rival'), { role: 'client', salonId: deleteField() }));
  });

  it('promos : chaque gérant publie pour son salon, le super-admin pour tous', async () => {
    const promo = (patch) => ({ title: 'Promo', body: '-20 %', active: true, createdAt: '2030-01-01T00:00:00Z', ...patch });
    await assertSucceeds(setDoc(doc(as('boss'), 'promos/p1'), promo({ salonId: SALON })));
    await assertFails(setDoc(doc(as('rival'), 'promos/p2'), promo({ salonId: SALON })));
    await assertFails(setDoc(doc(as('boss'), 'promos/p3'), promo({})));
    await assertSucceeds(setDoc(doc(as('gocas'), 'promos/p4'), promo({})));
    await assertFails(updateDoc(doc(as('rival'), 'promos/p1'), { active: false }));
    await assertSucceeds(updateDoc(doc(as('boss'), 'promos/p1'), { active: false }));
    await assertFails(updateDoc(doc(as('boss'), 'promos/p1'), { title: 'Autre' }));
  });
});

describe('Photos', () => {
  const jpeg = `data:image/jpeg;base64,${'A'.repeat(1000)}`;
  it('le gérant envoie une photo pour son salon, lisible par tous', async () => {
    await assertSucceeds(setDoc(doc(as('boss'), 'photos/ph1'), { salonId: SALON, data: jpeg, createdAt: '2030-01-01' }));
    await assertSucceeds(getDoc(doc(anon(), 'photos/ph1')));
    await assertFails(deleteDoc(doc(as('rival'), 'photos/ph1')));
    await assertSucceeds(deleteDoc(doc(as('boss'), 'photos/ph1')));
  });

  it("refuse une photo d'un autre salon, trop lourde ou qui n'est pas une image", async () => {
    await assertFails(setDoc(doc(as('rival'), 'photos/ph2'), { salonId: SALON, data: jpeg, createdAt: '2030-01-01' }));
    await assertFails(setDoc(doc(as('boss'), 'photos/ph3'), { salonId: SALON, data: `data:image/jpeg;base64,${'A'.repeat(310000)}`, createdAt: '2030-01-01' }));
    await assertFails(setDoc(doc(as('boss'), 'photos/ph4'), { salonId: SALON, data: 'data:text/html;base64,PHNjcmlwdD4=', createdAt: '2030-01-01' }));
    await assertFails(setDoc(doc(as('alice'), 'photos/ph5'), { salonId: SALON, data: jpeg, createdAt: '2030-01-01' }));
  });
});

describe('Appareils inscrits aux notifications', () => {
  const device = (uid, patch = {}) => ({ userId: uid, type: 'web', subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' } }, prefs: { promos: true, availability: false }, lang: 'fr', ...patch });

  it('un client inscrit son appareil et change ses préférences', async () => {
    const db = as('alice');
    await assertSucceeds(setDoc(doc(db, 'pushTokens/web_1'), device('alice')));
    await assertSucceeds(updateDoc(doc(db, 'pushTokens/web_1'), { prefs: { promos: false, availability: true } }));
    await assertSucceeds(deleteDoc(doc(db, 'pushTokens/web_1')));
  });

  it("personne ne lit, ne modifie ni ne supprime l'appareil d'un autre", async () => {
    await assertSucceeds(setDoc(doc(as('alice'), 'pushTokens/web_1'), device('alice')));
    const db = as('bob');
    await assertFails(getDoc(doc(db, 'pushTokens/web_1')));
    await assertFails(setDoc(doc(db, 'pushTokens/web_1'), device('bob')));
    await assertFails(deleteDoc(doc(db, 'pushTokens/web_1')));
    await assertFails(getDocs(collection(as('boss'), 'pushTokens')));
  });

  it("refuse d'inscrire un appareil au nom d'un autre ou mal formé", async () => {
    await assertFails(setDoc(doc(as('bob'), 'pushTokens/web_2'), device('alice')));
    await assertFails(setDoc(doc(as('alice'), 'pushTokens/web_3'), device('alice', { type: 'sms' })));
    await assertFails(setDoc(doc(as('alice'), 'pushTokens/web_4'), device('alice', { prefs: { promos: 'yes', availability: false } })));
  });
});
