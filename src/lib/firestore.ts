import { addDoc, collection, deleteDoc, deleteField, doc, getDoc, getDocs, limit, onSnapshot, orderBy, query, runTransaction, setDoc, updateDoc, where, type DocumentData, type Query, type QuerySnapshot } from 'firebase/firestore';
import { db } from './firebase';
import { coveredTimes, slotId, slotIdsOf, type Booking, type BookingStatus, type Service, type Slot, type Staff, type StoredSalon } from './data';

/**
 * Accès Firestore (réservations, prestations, équipe).
 * - L'identifiant d'un document est toujours celui de Firestore (`doc.id`), jamais un champ stocké.
 * - Les images ne sont pas stockées : ce sont des `require()` locaux, réattachés par le store.
 * - Le champ calculé `mine` n'est jamais stocké : il dépend de l'utilisateur connecté.
 */
const BOOKINGS = 'bookings';
const SERVICES = 'services';
const STAFF = 'staff';
const PROMOS = 'promos';
const SLOTS = 'slots';
const SALONS = 'salons';
const PHOTOS = 'photos';
const USERS = 'users';

/** Firestore refuse les valeurs `undefined` : on les retire avant écriture. */
const clean = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as DocumentData;

const rows = <T>(snap: QuerySnapshot<DocumentData>) => snap.docs.map((d) => ({ ...d.data(), id: d.id }) as T);

const onError = (what: string) => (error: Error) => console.error(`[firestore] ${what}:`, error.message);

// === RÉSERVATIONS ===

export type StoredBooking = Omit<Booking, 'mine'>;

/** Le créneau demandé vient d'être pris par quelqu'un d'autre. */
export class SlotTakenError extends Error {
  constructor() {
    super('slot-taken');
    this.name = 'SlotTakenError';
  }
}

const slotRef = (key: string) => doc(db, SLOTS, key);
type Lockable = Pick<StoredBooking, 'salonId' | 'date' | 'time' | 'duration'>;
/** Verrous (un par tranche de 30 min) d'une réservation attribuée à `staffId`. */
const locksOf = (b: Lockable, staffId: string, bookingId: string): (Omit<Slot, 'id'> & { key: string })[] =>
  coveredTimes(b.time, b.duration).map((time) => ({
    key: slotId({ salonId: b.salonId, date: b.date, time, staffId }),
    salonId: b.salonId,
    date: b.date,
    time,
    staffId,
    bookingId,
  }));
const withoutKey = ({ key: _key, ...lock }: Omit<Slot, 'id'> & { key: string }) => lock;

/**
 * Crée la réservation ET tous ses verrous (toute sa durée) dans une seule transaction.
 * `staffIds` : coiffeur·ses acceptables, par ordre de préférence (un seul si le client a choisi,
 * toute l'équipe sinon) ; le premier libre sur toute la durée est attribué. Aucun : SlotTakenError.
 */
export async function createBooking(booking: Omit<StoredBooking, 'id' | 'staffId'>, staffIds: string[]): Promise<string> {
  const ref = doc(collection(db, BOOKINGS));
  await runTransaction(db, async (tx) => {
    for (const staffId of staffIds) {
      const locks = locksOf(booking, staffId, ref.id);
      const snaps = await Promise.all(locks.map((l) => tx.get(slotRef(l.key))));
      if (snaps.some((x) => x.exists())) continue;
      tx.set(ref, clean({ ...booking, staffId }));
      locks.forEach((l) => tx.set(slotRef(l.key), withoutKey(l)));
      return;
    }
    throw new SlotTakenError();
  });
  return ref.id;
}

/**
 * Déplacement / modification par le client : prend les nouveaux verrous, libère ceux qui ne servent plus.
 * Les réservations créées avant les verrous (staffId absent) sont gérées : rien à libérer.
 */
export async function moveBooking(
  id: string,
  patch: Omit<Partial<StoredBooking>, 'id' | 'staffId'>,
  staffIds: string[],
  extra?: (before: StoredBooking) => DocumentData,
): Promise<void> {
  const ref = doc(db, BOOKINGS, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Booking not found');
    const before = snap.data() as StoredBooking;
    const oldKeys = slotIdsOf(before);
    const oldSnaps = await Promise.all(oldKeys.map((k) => tx.get(slotRef(k))));
    const owned = new Set(oldKeys.filter((_, i) => oldSnaps[i].exists() && oldSnaps[i].data()?.bookingId === id));
    const next = { ...before, ...patch };
    for (const staffId of staffIds) {
      const locks = locksOf(next, staffId, id);
      const fresh = locks.filter((l) => !owned.has(l.key));
      const snaps = await Promise.all(fresh.map((l) => tx.get(slotRef(l.key))));
      if (snaps.some((x) => x.exists())) continue;
      const keep = new Set(locks.map((l) => l.key));
      fresh.forEach((l) => tx.set(slotRef(l.key), withoutKey(l)));
      owned.forEach((k) => {
        if (!keep.has(k)) tx.delete(slotRef(k));
      });
      tx.update(ref, clean({ ...patch, staffId, ...(extra ? extra(before) : {}) }));
      return;
    }
    throw new SlotTakenError();
  });
}

/**
 * Le salon propose un autre créneau : la réservation est déplacée tout de suite (le nouveau créneau
 * est réservé, personne ne peut le prendre) et repasse « en attente » de l'accord du client.
 * `proposedFrom` garde le créneau demandé à l'origine (le premier, si plusieurs propositions se suivent).
 */
export const proposeBooking = (id: string, slot: { date: string; time: string }, staffId: string) =>
  moveBooking(id, { ...slot, status: 'pending' }, [staffId], (before) => ({
    proposedFrom: before.proposedFrom ?? { date: before.date, time: before.time, staffId: before.staffId ?? null },
  }));

/** Réponse du client : il accepte (rendez-vous confirmé) ou refuse (rendez-vous annulé, créneau libéré). */
export const answerProposal = (id: string, accept: boolean) =>
  accept ? updateDoc(doc(db, BOOKINGS, id), { status: 'confirmed', proposedFrom: deleteField() }) : setBookingStatus(id, 'canceled');

/** Changement de statut (client : annulation ; gérant : tous). Une annulation libère tous les créneaux. */
export async function setBookingStatus(id: string, status: BookingStatus): Promise<void> {
  const ref = doc(db, BOOKINGS, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Booking not found');
    if (status === 'canceled') {
      const keys = slotIdsOf(snap.data() as StoredBooking);
      const locks = await Promise.all(keys.map((k) => tx.get(slotRef(k))));
      keys.forEach((k, i) => {
        if (locks[i].exists() && locks[i].data()?.bookingId === id) tx.delete(slotRef(k));
      });
    }
    tx.update(ref, { status });
  });
}

/** Créneaux pris dans un salon pour un jour (tunnel de réservation) : aucune donnée personnelle. */
export const subscribeToSalonDaySlots = (salonId: string, date: string, callback: (slots: Slot[]) => void) =>
  onSnapshot(
    query(collection(db, SLOTS), where('salonId', '==', salonId), where('date', '==', date)),
    (snap) => callback(rows<Slot>(snap)),
    onError('slots/day'),
  );

/**
 * Lectures ciblées (plan gratuit Firebase : 50 000 lectures / jour) : on ne charge jamais
 * toute la collection, seulement ce dont l'écran a besoin. Aucune de ces requêtes
 * ne demande d'index composite.
 */
type Listener = (bookings: StoredBooking[]) => void;
const listen = (q: Query<DocumentData>, what: string, callback: Listener) =>
  onSnapshot(q, (snap) => callback(rows<StoredBooking>(snap)), onError(what));

/** Réservations d'un client (« Mes réservations », compteur du profil). */
export const subscribeToUserBookings = (userId: string, callback: Listener) =>
  listen(query(collection(db, BOOKINGS), where('userId', '==', userId)), 'bookings/user', callback);

/**
 * Espace gérant : réservations d'un salon à partir d'une date (historique récent + à venir).
 * salonId null (super-admin, « tous les salons ») : toutes les réservations.
 * Index composite requis : bookings (salonId, date) — voir firestore.indexes.json.
 */
export const subscribeToBookingsSince = (salonId: string | null, date: string, callback: Listener) =>
  listen(
    salonId
      ? query(collection(db, BOOKINGS), where('salonId', '==', salonId), where('date', '>=', date))
      : query(collection(db, BOOKINGS), where('date', '>=', date)),
    'bookings/since',
    callback,
  );

// === SALONS ===

export function subscribeToSalons(callback: (salons: (StoredSalon & { id: string })[]) => void): () => void {
  return onSnapshot(collection(db, SALONS), (snap) => callback(rows<StoredSalon & { id: string }>(snap)), onError('salons'));
}

/** Création ou mise à jour d'un salon (gérant : le sien ; super-admin : tous). */
export async function saveSalon(id: string, data: Partial<StoredSalon>): Promise<void> {
  await setDoc(doc(db, SALONS, id), clean(data), { merge: true });
}

export async function salonExists(id: string): Promise<boolean> {
  return (await getDoc(doc(db, SALONS, id))).exists();
}

// === PRESTATIONS ET ÉQUIPE (par salon) ===

export type StoredService = Omit<Service, 'image'>;
const services = (salonId: string) => collection(db, SALONS, salonId, SERVICES);
const staffOf = (salonId: string) => collection(db, SALONS, salonId, STAFF);

/** Création ou mise à jour (upsert) avec un identifiant choisi par l'app. */
export async function saveService(salonId: string, { id, ...data }: StoredService): Promise<void> {
  await setDoc(doc(services(salonId), id), clean(data), { merge: true });
}

export async function deleteService(salonId: string, id: string): Promise<void> {
  await deleteDoc(doc(services(salonId), id));
}

export function subscribeToServices(salonId: string, callback: (services: StoredService[]) => void): () => void {
  return onSnapshot(services(salonId), (snap) => callback(rows<StoredService>(snap)), onError('services'));
}

export async function saveStaff(salonId: string, { id, ...data }: Staff): Promise<void> {
  await setDoc(doc(staffOf(salonId), id), clean(data), { merge: true });
}

export async function deleteStaff(salonId: string, id: string): Promise<void> {
  await deleteDoc(doc(staffOf(salonId), id));
}

export function subscribeToStaff(salonId: string, callback: (staff: Staff[]) => void): () => void {
  return onSnapshot(staffOf(salonId), (snap) => callback(rows<Staff>(snap)), onError('staff'));
}

/**
 * Prépare un salon en base s'il n'y est pas encore : fiche, prestations, équipe.
 * - Les règles vérifient prix, durées, horaires et équipe à partir de ces documents : ils doivent exister.
 * - Migration : Studio Lumière reprend le catalogue de l'ancienne version (collections services / staff
 *   à la racine), pour ne pas perdre les prix déjà modifiés par le gérant.
 * On lit la base elle-même (jamais l'état local) pour ne rien écraser.
 */
export async function ensureSalonInDb(salon: StoredSalon & { id: string }, defaults: { services: StoredService[]; staff: Staff[] }, legacy: boolean): Promise<void> {
  const { id, ...data } = salon;
  if (!(await salonExists(id))) await saveSalon(id, data);
  const [svc, stf] = await Promise.all([getDocs(query(services(id), limit(1))), getDocs(query(staffOf(id), limit(1)))]);
  if (svc.empty) {
    const old = legacy ? rows<StoredService>(await getDocs(collection(db, SERVICES))) : [];
    await Promise.all((old.length ? old : defaults.services).map((x) => saveService(id, x)));
  }
  if (stf.empty) {
    const old = legacy ? rows<Staff>(await getDocs(collection(db, STAFF))) : [];
    await Promise.all((old.length ? old : defaults.staff).map((x) => saveStaff(id, x)));
  }
}

// === PHOTOS (compressées, stockées dans Firestore) ===

/**
 * Une photo = un document photos/{id} contenant l'image JPEG en data URI (~800 px, < 300 Ko).
 * Séparée des fiches pour ne charger les images que lorsqu'elles s'affichent.
 */
export async function savePhoto(salonId: string, data: string): Promise<string> {
  const ref = doc(collection(db, PHOTOS));
  await setDoc(ref, { salonId, data, createdAt: new Date().toISOString() });
  return ref.id;
}

export async function deletePhoto(id: string): Promise<void> {
  await deleteDoc(doc(db, PHOTOS, id));
}

export async function loadPhoto(id: string): Promise<string | null> {
  const snap = await getDoc(doc(db, PHOTOS, id));
  return (snap.data()?.data as string | undefined) ?? null;
}

// === GÉRANTS (super-admin) ===

export type UserProfile = { id: string; email: string; name?: string; role: 'client' | 'admin' | 'superadmin'; salonId?: string };

/** Coordonnées enregistrées du client (demandées à sa première réservation). */
export async function getContact(uid: string): Promise<{ name?: string; phone?: string }> {
  const data = (await getDoc(doc(db, USERS, uid))).data();
  return { name: typeof data?.name === 'string' ? data.name : undefined, phone: typeof data?.phone === 'string' ? data.phone : undefined };
}

/** Mémorise nom et téléphone pour les prochaines réservations (profil du client, jamais le rôle). */
export const saveContact = (uid: string, contact: { name: string; phone: string }) => updateDoc(doc(db, USERS, uid), contact);

/** Super-admin : profils par e-mail (pour nommer un gérant) ou gérants d'un salon. */
export async function findUserByEmail(email: string): Promise<UserProfile | null> {
  const e = email.trim();
  const snap = await getDocs(query(collection(db, USERS), where('email', 'in', [...new Set([e, e.toLowerCase()])]), limit(1)));
  return snap.empty ? null : rows<UserProfile>(snap)[0];
}

export function subscribeToManagers(callback: (managers: UserProfile[]) => void): () => void {
  return onSnapshot(query(collection(db, USERS), where('role', '==', 'admin')), (snap) => callback(rows<UserProfile>(snap)), onError('managers'));
}

/** Nomme (salonId) ou retire (null) un gérant. */
export async function setManager(uid: string, salonId: string | null): Promise<void> {
  await updateDoc(doc(db, USERS, uid), salonId ? { role: 'admin', salonId } : { role: 'client', salonId: deleteField() });
}

// === PROMOS ===

export type StoredPromo = {
  id: string;
  /** Salon qui publie (affiché avec l'annonce). */
  salonId?: string;
  title: string;
  body: string;
  /** ISO : date de publication */
  createdAt: string;
  /** Une promo désactivée reste dans l'historique mais ne s'affiche plus côté client. */
  active: boolean;
};

export async function createPromo(p: Omit<StoredPromo, 'id'>): Promise<string> {
  const ref = await addDoc(collection(db, PROMOS), clean(p));
  return ref.id;
}

export async function setPromoActive(id: string, active: boolean): Promise<void> {
  await updateDoc(doc(db, PROMOS, id), { active });
}

export async function deletePromo(id: string): Promise<void> {
  await deleteDoc(doc(db, PROMOS, id));
}

export function subscribeToPromos(callback: (promos: StoredPromo[]) => void): () => void {
  return onSnapshot(
    query(collection(db, PROMOS), orderBy('createdAt', 'desc')),
    (snap) => callback(rows<StoredPromo>(snap)),
    onError('promos'),
  );
}
