import AsyncStorage from '@react-native-async-storage/async-storage';
import { onAuthStateChanged } from 'firebase/auth';
import dayjs from 'dayjs';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Booking, BookingStatus, Service, Slot, Staff, initialServices, initialStaff, salons } from './data';
import { syncReminders } from './notifications';
import { auth } from './firebase';
import {
  createBooking,
  createPromo,
  deletePromo,
  setPromoActive,
  subscribeToPromos,
  type StoredPromo,
  deleteService,
  deleteStaff,
  saveService,
  saveStaff,
  subscribeToBookingsSince,
  seedServicesIfEmpty,
  setBookingStatus,
  subscribeToSalonDaySlots,
  moveBooking,
  subscribeToServices,
  subscribeToStaff,
  subscribeToUserBookings,
  type StoredBooking,
  type StoredService,
} from './firestore';
import { img } from './images';

/**
 * Store global connecté à Firestore (réservations, services, équipe) + AsyncStorage (favoris).
 * Partagé entre l'espace client et l'espace admin : une réservation créée côté client
 * apparaît immédiatement dans le planning du gérant via Firestore.
 */
type State = { bookings: Booking[]; services: Service[]; staff: Staff[]; favorites: string[]; promos: StoredPromo[]; ready: boolean };

let state: State = { bookings: [], services: initialServices, staff: initialStaff, favorites: [], promos: [], ready: false };
const listeners = new Set<() => void>();
const FAVORITES_KEY = 'favorites';

const commit = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

// Les images sont locales (require) : on les réattache aux prestations venant de Firestore.
const fallbackImage: Record<Service['category'], Service['image']> = { women: img.hairStyle, men: img.spraying, kids: img.shampoo, care: img.faceMassage };
const withImage = (s: StoredService): Service => ({ ...s, image: initialServices.find((x) => x.id === s.id)?.image ?? fallbackImage[s.category] ?? img.hairStyle });

/**
 * Réservations : plusieurs requêtes Firestore ciblées (« flux ») sont fusionnées.
 * Chaque flux n'est écouté que tant qu'un écran en a besoin (compteur de références),
 * ce qui garde le nombre de lectures bas.
 * `mine` dépend de l'utilisateur connecté : recalculé à chaque changement de réservations ou de session.
 */
const feedData = new Map<string, StoredBooking[]>();
const feeds = new Map<string, { refs: number; stop: () => void }>();
let currentUid: string | null = null;
const publishBookings = () => {
  const byId = new Map<string, StoredBooking>();
  feedData.forEach((list) => list.forEach((b) => byId.set(b.id, b)));
  commit({ bookings: [...byId.values()].map((b) => ({ ...b, mine: !!currentUid && b.userId === currentUid })) });
};
type Subscribe = (callback: (bookings: StoredBooking[]) => void) => () => void;
const watch = (key: string, subscribe: Subscribe) => {
  const feed = feeds.get(key);
  if (feed) feed.refs++;
  else
    feeds.set(key, {
      refs: 1,
      stop: subscribe((list) => {
        feedData.set(key, list);
        publishBookings();
      }),
    });
  return () => {
    const f = feeds.get(key);
    if (!f || --f.refs > 0) return;
    f.stop();
    feeds.delete(key);
    feedData.delete(key);
    publishBookings();
  };
};
let stopUserFeed: (() => void) | null = null;

/** Dernière liste « Mes réservations » reçue : sert à recaler les rappels quand le réglage change. */
let lastUserBookings: StoredBooking[] = [];
const reminderList = (list: StoredBooking[]) =>
  list.map((b) => ({ id: b.id, date: b.date, time: b.time, status: b.status, salonName: salons.find((s) => s.id === b.salonId)?.name ?? 'votre salon' }));
const onUserBookings = (list: StoredBooking[]) => {
  lastUserBookings = list;
  syncReminders(reminderList(list));
};
/** Recalcule les rappels (ex. réglage « Rappels » activé / désactivé, autorisation accordée). */
export const resyncReminders = () => syncReminders(reminderList(lastUserBookings));

// Tant que Firestore n'a aucune prestation / aucun membre, on affiche le catalogue par défaut.
// À la première modification par le gérant, ce catalogue est d'abord enregistré dans Firestore,
// sinon ajouter une seule prestation ferait disparaître toutes les autres.
let servicesInDb = false;
let staffInDb = false;
const seedServices = async () => {
  if (servicesInDb) return;
  await Promise.all(initialServices.map(({ image: _image, ...s }) => saveService(s)));
  servicesInDb = true;
};
const seedStaff = async () => {
  if (staffInDb) return;
  await Promise.all(initialStaff.map((s) => saveStaff(s)));
  staffInDb = true;
};

let started = false;
const unsubscribers: (() => void)[] = [];

export async function initializeStore() {
  if (started) return;
  started = true;

  try {
    const stored = await AsyncStorage.getItem(FAVORITES_KEY);
    if (stored) commit({ favorites: JSON.parse(stored) });
  } catch (error) {
    console.error('Error loading favorites:', error);
  }

  unsubscribers.push(
    onAuthStateChanged(auth, (user) => {
      const uid = user?.uid ?? null;
      if (uid !== currentUid) {
        stopUserFeed?.();
        stopUserFeed = uid
          ? watch(`user:${uid}`, (cb) =>
              subscribeToUserBookings(uid, (list) => {
                cb(list);
                onUserBookings(list);
              }),
            )
          : null;
        // déconnexion : plus aucun rappel pour l'ancien compte sur cet appareil
        if (!uid) onUserBookings([]);
      }
      currentUid = uid;
      publishBookings();
    }),
    () => {
      stopUserFeed?.();
      stopUserFeed = null;
    },
    // Collection vide (pas encore initialisée) : on garde le catalogue par défaut plutôt qu'un écran vide.
    subscribeToServices((services) => {
      servicesInDb = services.length > 0;
      commit({ services: servicesInDb ? services.map(withImage) : initialServices });
    }),
    subscribeToStaff((staff) => {
      staffInDb = staff.length > 0;
      commit({ staff: staffInDb ? staff : initialStaff });
    }),
    subscribeToPromos((promos) => commit({ promos })),
  );

  commit({ ready: true });
}

export function cleanupStore() {
  unsubscribers.splice(0).forEach((u) => u());
  started = false;
}

export const store = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /**
   * Crée la réservation pour l'utilisateur connecté et renvoie son identifiant Firestore.
   * `staffIds` : coiffeur·ses acceptables ; le premier libre est attribué (SlotTakenError sinon).
   */
  addBooking: async (b: Omit<Booking, 'id' | 'mine' | 'userId' | 'staffId'>, staffIds: string[]): Promise<string> => {
    const userId = auth.currentUser?.uid;
    if (!userId) throw new Error('Not signed in');
    return createBooking({ ...b, userId }, staffIds);
  },
  setBookingStatus: (id: string, status: BookingStatus) => setBookingStatus(id, status),
  /** Déplacer ou modifier un rendez-vous existant (client, tant qu'il n'a pas commencé). */
  editBooking: (id: string, patch: Partial<Omit<Booking, 'id' | 'mine' | 'userId' | 'staffId' | 'status'>>, staffIds: string[]) => moveBooking(id, patch, staffIds),
  toggleFavorite: async (id: string) => {
    const updated = state.favorites.includes(id) ? state.favorites.filter((f) => f !== id) : [...state.favorites, id];
    commit({ favorites: updated });
    try {
      await AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(updated));
    } catch (error) {
      console.error('Error saving favorites:', error);
    }
  },
  upsertService: async ({ image: _image, ...s }: Service) => {
    await seedServices();
    await saveService(s);
  },
  removeService: async (id: string) => {
    await seedServices();
    await deleteService(id);
  },
  upsertStaff: async (s: Staff) => {
    await seedStaff();
    await saveStaff(s);
  },
  removeStaff: async (id: string) => {
    await seedStaff();
    await deleteStaff(id);
  },
  /** Publie une promo : elle apparaît dans l'app de tous les clients connectés. */
  publishPromo: (title: string, body: string) =>
    createPromo({ title, body, active: true, createdAt: new Date().toISOString() }),
  setPromoActive,
  removePromo: deletePromo,
};

/**
 * Tunnel de réservation : verrous des créneaux déjà pris dans ce salon ce jour-là.
 * Lit la collection `slots` (aucune donnée personnelle), jamais les réservations des autres clients.
 */
export function useSalonDaySlots(salonId: string, date: string): { slots: Slot[]; loaded: boolean } {
  const [data, setData] = useState<{ key: string; slots: Slot[] } | null>(null);
  const key = `${salonId}:${date}`;
  useEffect(() => subscribeToSalonDaySlots(salonId, date, (slots) => setData({ key, slots })), [salonId, date, key]);
  return data?.key === key ? { slots: data.slots, loaded: true } : { slots: [], loaded: false };
}

/** Espace gérant : enregistre le catalogue par défaut en base s'il n'y est pas encore (contrôle des prix). */
export function useSeedCatalog() {
  useEffect(() => {
    seedServicesIfEmpty(initialServices.map(({ image: _image, ...s }) => s))
      .then((seeded) => {
        if (seeded) servicesInDb = true;
      })
      .catch((error) => console.error('Catalog seed failed:', error));
  }, []);
}

/** Espace admin : 7 derniers jours (statistiques) + tout ce qui est à venir (planning, demandes). */
export function useAdminBookings() {
  useEffect(() => {
    const since = dayjs().subtract(7, 'day').format('YYYY-MM-DD');
    return watch(`since:${since}`, (cb) => subscribeToBookingsSince(since, cb));
  }, []);
}

/** Dernière promo active, affichée en haut de l'accueil client. */
export function useActivePromo() {
  const promos = useStore((s) => s.promos);
  return promos.find((p) => p.active) ?? null;
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(state), () => selector(state));
}
