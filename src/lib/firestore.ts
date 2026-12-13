import { addDoc, collection, deleteDoc, doc, getDocs, limit, onSnapshot, orderBy, query, runTransaction, setDoc, updateDoc, where, type DocumentData, type Query, type QuerySnapshot } from 'firebase/firestore';
import { db } from './firebase';
import { coveredTimes, slotId, slotIdsOf, type Booking, type BookingStatus, type Service, type Slot, type Staff } from './data';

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
export async function moveBooking(id: string, patch: Omit<Partial<StoredBooking>, 'id' | 'staffId'>, staffIds: string[]): Promise<void> {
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
      tx.update(ref, clean({ ...patch, staffId }));
      return;
    }
    throw new SlotTakenError();
  });
}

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

/** Espace admin : toutes les réservations à partir d'une date (historique récent + à venir). */
export const subscribeToBookingsSince = (date: string, callback: Listener) =>
  listen(query(collection(db, BOOKINGS), where('date', '>=', date)), 'bookings/since', callback);

// === PRESTATIONS ===

export type StoredService = Omit<Service, 'image'>;

/** Création ou mise à jour (upsert) avec un identifiant choisi par l'app. */
export async function saveService({ id, ...data }: StoredService): Promise<void> {
  await setDoc(doc(db, SERVICES, id), clean(data), { merge: true });
}

export async function deleteService(id: string): Promise<void> {
  await deleteDoc(doc(db, SERVICES, id));
}

/**
 * Les règles Firestore vérifient le prix d'une réservation à partir des documents `services` :
 * le catalogue doit donc exister en base. Appelé à l'ouverture de l'espace gérant.
 * On vérifie la base elle-même (pas l'état local, qui peut ne pas être encore chargé)
 * pour ne jamais écraser des prix déjà modifiés par le gérant.
 */
export async function seedServicesIfEmpty(services: StoredService[]): Promise<boolean> {
  const existing = await getDocs(query(collection(db, SERVICES), limit(1)));
  if (!existing.empty) return false;
  await Promise.all(services.map(saveService));
  return true;
}

export function subscribeToServices(callback: (services: StoredService[]) => void): () => void {
  return onSnapshot(collection(db, SERVICES), (snap) => callback(rows<StoredService>(snap)), onError('services'));
}

// === ÉQUIPE ===

export async function saveStaff({ id, ...data }: Staff): Promise<void> {
  await setDoc(doc(db, STAFF, id), clean(data), { merge: true });
}

export async function deleteStaff(id: string): Promise<void> {
  await deleteDoc(doc(db, STAFF, id));
}

export function subscribeToStaff(callback: (staff: Staff[]) => void): () => void {
  return onSnapshot(collection(db, STAFF), (snap) => callback(rows<Staff>(snap)), onError('staff'));
}

// === PROMOS ===

export type StoredPromo = {
  id: string;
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
