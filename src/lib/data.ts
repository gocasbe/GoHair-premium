import dayjs from 'dayjs';
import type { ImageSource } from 'expo-image';
import { img } from './images';
import type { Lang } from './i18n';

/** Texte bilingue des données métier (les libellés d'interface passent par t()). */
export type LText = { fr: string; en: string };
export const L = (v: LText | string, lang: Lang) => (typeof v === 'string' ? v : v[lang]);

export type Category = 'women' | 'men' | 'kids' | 'care';
export type Salon = {
  id: string;
  name: string;
  area: string;
  address: string;
  image: ImageSource;
  rating: number;
  reviews: number;
  tags: Category[];
  open: LText;
  /**
   * Identifiant Google de la fiche du salon (Place ID, ex. « ChIJ… »), pour ouvrir directement
   * le formulaire d'avis. À trouver sur https://developers.google.com/maps/documentation/places/web-service/place-id
   */
  googlePlaceId?: string;
};
export type Service = { id: string; name: LText; category: Category; price: number; duration: number; image: ImageSource; active: boolean };
export type Staff = { id: string; name: string; role: LText; rating: number; active: boolean };
export type BookingStatus = 'pending' | 'confirmed' | 'done' | 'canceled';
export type Booking = {
  id: string;
  salonId: string;
  customer: string;
  /** uid Firebase du client qui a réservé */
  userId?: string;
  /** calculé localement (userId === utilisateur connecté), jamais stocké */
  mine: boolean;
  serviceIds: string[];
  staffId: string | null;
  date: string; // AAAA-MM-JJ
  time: string; // HH:mm
  status: BookingStatus;
  total: number;
  pay: 'onsite' | 'card';
  /** Nom donné à la réservation (le salon peut rappeler le client) */
  name?: string;
  /** Téléphone du client */
  phone?: string;
  /** Durée totale en minutes (somme des prestations). Absente sur les anciennes réservations : 30 min. */
  duration?: number;
};

/**
 * Verrou de créneau (collection `slots`) : un document par salon, jour, heure et coiffeur·se.
 * Son identifiant est déterministe, donc deux clients ne peuvent pas créer le même :
 * c'est ce qui empêche la double réservation (vérifié aussi par les règles Firestore).
 * Il ne contient aucune donnée personnelle : tout client connecté peut le lire.
 */
export type Slot = { id: string; salonId: string; date: string; time: string; staffId: string; bookingId: string };
export const slotId = (b: { salonId: string; date: string; time: string; staffId: string }) => `${b.salonId}_${b.date}_${b.time}_${b.staffId}`;

/** Pas du planning (minutes), ouverture et fermeture du salon. */
export const SLOT_MINUTES = 30;
export const OPENING = '09:00';
export const CLOSING = '19:00';

export const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const fromMinutes = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Heure de fin d'un rendez-vous. */
export const endTime = (time: string, duration = SLOT_MINUTES) => fromMinutes(toMinutes(time) + duration);
/** Créneaux de 30 min occupés par un rendez-vous (au moins un). 90 min à 10:00 → 10:00, 10:30, 11:00. */
export const coveredTimes = (time: string, duration = SLOT_MINUTES) =>
  Array.from({ length: Math.max(1, Math.ceil(duration / SLOT_MINUTES)) }, (_, i) => fromMinutes(toMinutes(time) + i * SLOT_MINUTES));
/** Le rendez-vous se termine avant la fermeture. */
export const fitsBeforeClosing = (time: string, duration = SLOT_MINUTES) => toMinutes(time) + duration <= toMinutes(CLOSING);
/** Identifiants des verrous d'une réservation (aucun si pas de coiffeur attribué : anciennes réservations). */
export const slotIdsOf = (b: Pick<Booking, 'salonId' | 'date' | 'time' | 'staffId' | 'duration'>) =>
  b.staffId ? coveredTimes(b.time, b.duration).map((time) => slotId({ salonId: b.salonId, date: b.date, time, staffId: b.staffId! })) : [];

/** Nombre maximum de prestations par réservation (limite aussi imposée par les règles Firestore). */
export const MAX_SERVICES = 5;

/** Lien Google Maps (recherche par nom + adresse : ouvre la fiche du salon s'il y en a une). */
export const mapsUrl = (s: Pick<Salon, 'name' | 'address'>) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name}, ${s.address}`)}`;

/**
 * Lien pour laisser un avis Google : formulaire d'avis direct si le Place ID est connu,
 * sinon la fiche Maps du salon (onglet « Avis » à un geste).
 */
export const reviewUrl = (s: Pick<Salon, 'name' | 'address' | 'googlePlaceId'>) =>
  s.googlePlaceId ? `https://search.google.com/local/writereview?placeid=${encodeURIComponent(s.googlePlaceId)}` : mapsUrl(s);

export const SALON_ID = 'studio-lumiere'; // salon géré par l'espace admin

export const salons: Salon[] = [
  { id: SALON_ID, name: 'Studio Lumière', area: 'Mons centre', address: 'Rue de Nimy 12, 7000 Mons', image: img.salon, rating: 4.9, reviews: 214, tags: ['women', 'men', 'care'], open: { fr: "Ouvert jusqu'à 19 h", en: 'Open until 7 pm' } },
  { id: 'atelier-capillaire', name: 'Atelier Capillaire', area: 'Jemappes', address: 'Rue de Bouzanton 8, 7012 Mons', image: img.hairStyle, rating: 4.8, reviews: 132, tags: ['women', 'kids'], open: { fr: "Ouvert jusqu'à 18 h", en: 'Open until 6 pm' } },
  { id: 'maison-lea', name: 'Maison Léa', area: 'Nimy', address: 'Avenue Reine Astrid 41, 7020 Nimy', image: img.makeup, rating: 4.7, reviews: 98, tags: ['women', 'care'], open: { fr: "Ouvert jusqu'à 19 h", en: 'Open until 7 pm' } },
  { id: 'art-du-cheveu', name: "L'Art du Cheveu", area: 'Cuesmes', address: 'Rue du Grand Peuple 3, 7033 Cuesmes', image: img.hairColor, rating: 4.9, reviews: 176, tags: ['men', 'kids'], open: { fr: "Ouvert jusqu'à 18 h 30", en: 'Open until 6:30 pm' } },
];

export const initialServices: Service[] = [
  { id: 'v1', name: { fr: 'Coupe & brushing', en: 'Cut & blow-dry' }, category: 'women', price: 45, duration: 60, image: img.hairStyle, active: true },
  { id: 'v2', name: { fr: 'Coloration', en: 'Colouring' }, category: 'women', price: 70, duration: 90, image: img.hairColor, active: true },
  { id: 'v3', name: { fr: 'Coupe homme', en: "Men's cut" }, category: 'men', price: 25, duration: 30, image: img.spraying, active: true },
  { id: 'v4', name: { fr: 'Barbe & contours', en: 'Beard & outlines' }, category: 'men', price: 18, duration: 20, image: img.strait, active: true },
  { id: 'v5', name: { fr: 'Coupe enfant', en: "Kid's cut" }, category: 'kids', price: 18, duration: 30, image: img.shampoo, active: true },
  { id: 'v6', name: { fr: 'Boucles & ondulations', en: 'Curls & waves' }, category: 'women', price: 55, duration: 75, image: img.curling, active: true },
  { id: 'v7', name: { fr: 'Maquillage', en: 'Make-up' }, category: 'care', price: 40, duration: 45, image: img.makeup, active: true },
  { id: 'v8', name: { fr: 'Soin visage', en: 'Facial care' }, category: 'care', price: 50, duration: 50, image: img.faceMassage, active: true },
];

export const initialStaff: Staff[] = [
  { id: 'e1', name: 'Sophie Delvaux', role: { fr: 'Directrice artistique', en: 'Creative director' }, rating: 4.9, active: true },
  { id: 'e2', name: 'Thomas Lecomte', role: { fr: 'Coiffeur-barbier', en: 'Hairdresser & barber' }, rating: 4.8, active: true },
  { id: 'e3', name: 'Inès Benali', role: { fr: 'Coloriste', en: 'Colourist' }, rating: 4.9, active: true },
];

/** Données de réservation vides (sans démo). */
export const initialBookings: Booking[] = [];

/** Créneaux de 30 min de 09:00 à 18:30 (dernier départ possible pour une prestation de 30 min). */
export const SLOTS: string[] = Array.from({ length: (toMinutes(CLOSING) - toMinutes(OPENING)) / SLOT_MINUTES }, (_, i) => fromMinutes(toMinutes(OPENING) + i * SLOT_MINUTES));
/** Capacité simultanée du salon = nombre de coiffeurs actifs (au moins 1). */
export const fmtTime = (t: string, lang: Lang) => (lang === 'fr' ? t.replace(':', ' h ').replace(' h 00', ' h') : dayjs(`2000-01-01 ${t}`).format('h:mm A'));
