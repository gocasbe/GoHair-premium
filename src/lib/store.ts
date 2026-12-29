import AsyncStorage from '@react-native-async-storage/async-storage';
import { onAuthStateChanged } from 'firebase/auth';
import dayjs from 'dayjs';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Booking, BookingStatus, Salon, Service, Slot, Staff, StoredSalon, demoSalons, initialServices, initialStaff, salonImage } from './data';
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
  ensureSalonInDb,
  saveSalon,
  saveService,
  saveStaff,
  subscribeToBookingsSince,
  subscribeToSalons,
  setBookingStatus,
  subscribeToSalonDaySlots,
  moveBooking,
  proposeBooking,
  answerProposal,
  subscribeToServices,
  subscribeToStaff,
  subscribeToUserBookings,
  type StoredBooking,
  type StoredService,
} from './firestore';
import { img } from './images';
import { LEGACY_SALON_ID } from './auth';

/**
 * Store global connecté à Firestore (salons, réservations, catalogues) + AsyncStorage (favoris).
 * Partagé entre l'espace client et l'espace gérant : une réservation créée côté client
 * apparaît immédiatement dans le planning du salon via Firestore.
 */
export type Catalog = { services: Service[]; staff: Staff[]; loaded: boolean };
type State = {
  bookings: Booking[];
  /** Tous les salons en base (actifs ou non) ; les écrans clients filtrent sur `active`. */
  salons: Salon[];
  salonsLoaded: boolean;
  /** Prestations et équipe par salon (chargées à la demande). */
  catalogs: Record<string, Catalog>;
  favorites: string[];
  promos: StoredPromo[];
  ready: boolean;
};

let state: State = { bookings: [], salons: [], salonsLoaded: false, catalogs: {}, favorites: [], promos: [], ready: false };
const listeners = new Set<() => void>();
const FAVORITES_KEY = 'favorites';
const EMPTY_CATALOG: Catalog = { services: [], staff: [], loaded: false };

const commit = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

// Les visuels par défaut sont locaux (require) : on les réattache aux prestations venant de Firestore.
const fallbackImage: Record<Service['category'], Service['image']> = { women: img.hairStyle, men: img.spraying, kids: img.shampoo, care: img.faceMassage };
const withImage = (s: StoredService): Service => ({ ...s, image: initialServices.find((x) => x.id === s.id)?.image ?? fallbackImage[s.category] ?? img.hairStyle });
const toSalon = (s: StoredSalon & { id: string }): Salon => ({ ...s, tags: s.tags ?? [], closures: s.closures ?? [], image: salonImage(s.id) });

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
let stopPromos: (() => void) | null = null;

/** Dernière liste « Mes réservations » reçue : sert à recaler les rappels quand le réglage change. */
let lastUserBookings: StoredBooking[] = [];
const reminderList = (list: StoredBooking[]) =>
  list.map((b) => ({ id: b.id, date: b.date, time: b.time, status: b.status, salonName: salonName(b.salonId) }));
const onUserBookings = (list: StoredBooking[]) => {
  lastUserBookings = list;
  syncReminders(reminderList(list));
};
/** Recalcule les rappels (ex. réglage « Rappels » activé / désactivé, autorisation accordée). */
export const resyncReminders = () => syncReminders(reminderList(lastUserBookings));

/**
 * Catalogue d'un salon (prestations + équipe) : écouté tant qu'un écran l'affiche (compteur de références).
 */
const catalogFeeds = new Map<string, { refs: number; stop: () => void }>();
const catalogParts = new Map<string, Set<'services' | 'staff'>>();
const setCatalog = (salonId: string, part: 'services' | 'staff', patch: Partial<Catalog>) => {
  const parts = catalogParts.get(salonId) ?? new Set();
  parts.add(part);
  catalogParts.set(salonId, parts);
  const next = { ...(state.catalogs[salonId] ?? EMPTY_CATALOG), ...patch, loaded: parts.size === 2 };
  commit({ catalogs: { ...state.catalogs, [salonId]: next } });
};
const watchCatalog = (salonId: string) => {
  const feed = catalogFeeds.get(salonId);
  if (feed) feed.refs++;
  else {
    const stops = [
      subscribeToServices(salonId, (list) => setCatalog(salonId, 'services', { services: list.map(withImage) })),
      subscribeToStaff(salonId, (list) => setCatalog(salonId, 'staff', { staff: list })),
    ];
    catalogFeeds.set(salonId, { refs: 1, stop: () => stops.forEach((u) => u()) });
  }
  return () => {
    const f = catalogFeeds.get(salonId);
    if (!f || --f.refs > 0) return;
    f.stop();
    catalogFeeds.delete(salonId);
    catalogParts.delete(salonId);
  };
};

/** Prix d'appel (« dès … ») : la prestation active la moins chère. */
const fromPriceOf = (services: { price: number; active: boolean }[]) => {
  const prices = services.filter((s) => s.active).map((s) => s.price);
  return prices.length ? Math.min(...prices) : null;
};
const refreshFromPrice = (salonId: string, services: { id: string; price: number; active: boolean }[]) =>
  saveSalon(salonId, { fromPrice: fromPriceOf(services) }).catch((e) => console.warn('fromPrice update failed:', e));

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
        // promos réservées aux clients connectés : écoute (re)lancée à la connexion, arrêtée à la déconnexion
        stopPromos?.();
        stopPromos = uid ? subscribeToPromos((promos) => commit({ promos })) : null;
        if (!uid) commit({ promos: [] });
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
      stopPromos?.();
      stopPromos = null;
    },
    subscribeToSalons((list) => {
      commit({ salons: list.map(toSalon).sort((a, b) => a.name.localeCompare(b.name)), salonsLoaded: true });
      resyncReminders();
    }),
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
  /** Gérant / super-admin : propose un autre créneau, que le client doit accepter. */
  proposeBooking,
  /** Client : accepte (confirmé) ou refuse (annulé) le créneau proposé par le salon. */
  answerProposal,
  toggleFavorite: async (id: string) => {
    const updated = state.favorites.includes(id) ? state.favorites.filter((f) => f !== id) : [...state.favorites, id];
    commit({ favorites: updated });
    try {
      await AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(updated));
    } catch (error) {
      console.error('Error saving favorites:', error);
    }
  },
  upsertService: async (salonId: string, { image: _image, ...s }: Service) => {
    await saveService(salonId, s);
    const others = (state.catalogs[salonId]?.services ?? []).filter((x) => x.id !== s.id);
    await refreshFromPrice(salonId, [...others, s]);
  },
  removeService: async (salonId: string, id: string) => {
    await deleteService(salonId, id);
    await refreshFromPrice(salonId, (state.catalogs[salonId]?.services ?? []).filter((x) => x.id !== id));
  },
  upsertStaff: (salonId: string, s: Staff) => saveStaff(salonId, s),
  removeStaff: (salonId: string, id: string) => deleteStaff(salonId, id),
  /** Fiche du salon (infos, horaires, fermetures, photo) : gérant du salon ou super-admin. */
  saveSalon,
  /** Publie une promo : elle apparaît dans l'app de tous les clients connectés. */
  publishPromo: (salonId: string | null, title: string, body: string) =>
    createPromo({ ...(salonId ? { salonId } : {}), title, body, active: true, createdAt: new Date().toISOString() }),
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

/** Salons visibles par les clients ; salons de démonstration tant que la base n'en contient aucun. */
export function useSalons(): Salon[] {
  const salons = useStore((s) => s.salons);
  const loaded = useStore((s) => s.salonsLoaded);
  if (loaded && salons.length === 0) return demoFallback;
  return salons.filter((s) => s.active);
}
const demoFallback: Salon[] = demoSalons.map(toSalon);

/** Un salon par identifiant (actif ou non : un rendez-vous passé peut concerner un salon désactivé). */
export function useSalon(id: string | null | undefined): Salon | undefined {
  const salons = useStore((s) => s.salons);
  if (!id) return undefined;
  return salons.find((s) => s.id === id) ?? demoFallback.find((s) => s.id === id);
}
export const salonName = (id: string) => state.salons.find((s) => s.id === id)?.name ?? demoFallback.find((s) => s.id === id)?.name ?? id;

/** Prestations et équipe d'un salon, écoutées tant que l'écran est affiché. */
export function useSalonCatalog(salonId: string | null | undefined): Catalog {
  useEffect(() => (salonId ? watchCatalog(salonId) : undefined), [salonId]);
  return useStore((s) => (salonId ? (s.catalogs[salonId] ?? EMPTY_CATALOG) : EMPTY_CATALOG));
}

/**
 * Espace gérant : prépare le salon en base s'il n'y est pas encore (fiche, prestations, équipe).
 * Les règles Firestore contrôlent prix, durées, horaires et équipe à partir de ces documents.
 */
export function useEnsureSalon(salonId: string | null) {
  useEffect(() => {
    if (!salonId) return;
    const demo = demoSalons.find((s) => s.id === salonId);
    const salon = demo ?? { ...demoSalons[0], id: salonId, name: salonId, area: '', address: '', tags: [], active: false };
    ensureSalonInDb(
      salon,
      { services: initialServices.map(({ image: _image, ...s }) => s), staff: demo ? initialStaff : [] },
      salonId === LEGACY_SALON_ID,
    ).catch((error) => console.error('Salon setup failed:', error));
  }, [salonId]);
}

/** Super-admin : crée en base les salons de démonstration manquants (avec leur catalogue). */
export const seedDemoSalons = () =>
  Promise.all(demoSalons.map((s) => ensureSalonInDb(s, { services: initialServices.map(({ image: _image, ...x }) => x), staff: initialStaff }, s.id === LEGACY_SALON_ID)));

/** Espace gérant : 7 derniers jours (statistiques) + tout ce qui est à venir, pour un salon (null : tous). */
export function useAdminBookings(salonId: string | null) {
  useEffect(() => {
    const since = dayjs().subtract(7, 'day').format('YYYY-MM-DD');
    return watch(`since:${salonId ?? '*'}:${since}`, (cb) => subscribeToBookingsSince(salonId, since, cb));
  }, [salonId]);
}

/** Dernière promo active, affichée en haut de l'accueil client. */
export function useActivePromo() {
  const promos = useStore((s) => s.promos);
  return promos.find((p) => p.active) ?? null;
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(state), () => selector(state));
}
