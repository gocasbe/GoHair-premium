import dayjs from 'dayjs';
import type { ImageSource } from 'expo-image';
import { img } from './images';
import type { Lang } from './i18n';

/** Texte bilingue des données métier (les libellés d'interface passent par t()). */
export type LText = { fr: string; en: string };
export const L = (v: LText | string, lang: Lang) => (typeof v === 'string' ? v : v[lang]);

export type Category = 'women' | 'men' | 'kids' | 'care';
/** Jours ISO : '1' = lundi … '7' = dimanche. null = fermé ce jour-là. */
export type Weekday = '1' | '2' | '3' | '4' | '5' | '6' | '7';
export const WEEKDAYS: Weekday[] = ['1', '2', '3', '4', '5', '6', '7'];
export type DayHours = { open: string; close: string } | null;
export type WeekHours = Record<Weekday, DayHours>;

/** Salon tel qu'enregistré dans Firestore (salons/{id}). Le gérant du salon le modifie. */
export type StoredSalon = {
  name: string;
  area: string;
  address: string;
  tags: Category[];
  hours: WeekHours;
  /** Fermetures exceptionnelles (AAAA-MM-JJ) : congés, jours fériés. */
  closures: string[];
  /** Salon visible par les clients. */
  active: boolean;
  /**
   * Identifiant Google de la fiche du salon (Place ID, ex. « ChIJ… »), pour ouvrir directement
   * le formulaire d'avis. À trouver sur https://developers.google.com/maps/documentation/places/web-service/place-id
   */
  googlePlaceId?: string;
  /** Photo envoyée par le gérant (collection photos), sinon visuel par défaut. */
  photoId?: string | null;
  /** Prix d'appel (« dès … ») recalculé quand le gérant modifie ses prestations. */
  fromPrice?: number | null;
  /** Note et nombre d'avis réels, si connus (jamais inventés). */
  rating?: number;
  reviews?: number;
};
export type Salon = StoredSalon & { id: string; /** visuel par défaut (local) */ image: ImageSource };
export type Service = { id: string; name: LText; category: Category; price: number; duration: number; image: ImageSource; active: boolean; photoId?: string | null };
export type Staff = {
  id: string;
  name: string;
  role: LText;
  rating?: number;
  active: boolean;
  /** Jours d'absence (AAAA-MM-JJ) : congés, formation… */
  absences?: string[];
};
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
  /**
   * Le salon a déplacé le rendez-vous (date/heure/coiffeur·se actuels) et attend l'accord du client.
   * Contient le créneau demandé à l'origine. Le client accepte (→ confirmé) ou refuse (→ annulé).
   */
  proposedFrom?: { date: string; time: string; staffId: string | null };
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

/** Pas du planning (minutes). */
export const SLOT_MINUTES = 30;

export const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const fromMinutes = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Heure de fin d'un rendez-vous. */
export const endTime = (time: string, duration = SLOT_MINUTES) => fromMinutes(toMinutes(time) + duration);
/** Créneaux de 30 min occupés par un rendez-vous (au moins un). 90 min à 10:00 → 10:00, 10:30, 11:00. */
export const coveredTimes = (time: string, duration = SLOT_MINUTES) =>
  Array.from({ length: Math.max(1, Math.ceil(duration / SLOT_MINUTES)) }, (_, i) => fromMinutes(toMinutes(time) + i * SLOT_MINUTES));
/** Le rendez-vous se termine au plus tard à l'heure de fermeture. */
export const fitsBeforeClosing = (time: string, duration: number, close: string) => toMinutes(time) + duration <= toMinutes(close);

/** Jour ISO d'une date AAAA-MM-JJ. */
export const weekdayOf = (date: string): Weekday => String(dayjs(date).day() || 7) as Weekday;
/** Horaires du salon ce jour-là (null : fermé, y compris fermeture exceptionnelle). */
export const hoursOn = (salon: Pick<Salon, 'hours' | 'closures'>, date: string): DayHours =>
  salon.closures?.includes(date) ? null : (salon.hours?.[weekdayOf(date)] ?? null);
/** Heures de début possibles ce jour-là (toutes les 30 min, de l'ouverture à la dernière demi-heure). */
export const slotsOn = (salon: Pick<Salon, 'hours' | 'closures'>, date: string): string[] => {
  const h = hoursOn(salon, date);
  if (!h) return [];
  const n = (toMinutes(h.close) - toMinutes(h.open)) / SLOT_MINUTES;
  return Array.from({ length: Math.max(0, Math.floor(n)) }, (_, i) => fromMinutes(toMinutes(h.open) + i * SLOT_MINUTES));
};
/** Coiffeur·se qui travaille ce jour-là (actif·ve et pas en absence). */
export const worksOn = (m: Staff, date: string) => m.active && !(m.absences ?? []).includes(date);

/** Horaires par défaut d'un nouveau salon : lundi au samedi 9 h – 19 h, dimanche fermé. */
export const DEFAULT_HOURS: WeekHours = {
  '1': { open: '09:00', close: '19:00' },
  '2': { open: '09:00', close: '19:00' },
  '3': { open: '09:00', close: '19:00' },
  '4': { open: '09:00', close: '19:00' },
  '5': { open: '09:00', close: '19:00' },
  '6': { open: '09:00', close: '19:00' },
  '7': null,
};
/** Identifiant de salon : minuscules, chiffres et tirets (utilisé dans les verrous de créneaux). */
export const salonSlug = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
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

/** Visuels par défaut des salons de démonstration (tant qu'aucune photo n'est envoyée). */
const demoImages: Record<string, ImageSource> = { [SALON_ID]: img.salon, 'atelier-capillaire': img.hairStyle, 'maison-lea': img.makeup, 'art-du-cheveu': img.hairColor };
export const salonImage = (id: string): ImageSource => demoImages[id] ?? img.salon;

/**
 * Salons de démonstration (Mons), créés en base par le super-admin (« Créer les salons de démo »)
 * ou par le gérant de Studio Lumière à sa première connexion. Aucune note inventée.
 */
export const demoSalons: (StoredSalon & { id: string })[] = [
  { id: SALON_ID, name: 'Studio Lumière', area: 'Mons centre', address: 'Rue de Nimy 12, 7000 Mons', tags: ['women', 'men', 'care'], hours: DEFAULT_HOURS, closures: [], active: true },
  { id: 'atelier-capillaire', name: 'Atelier Capillaire', area: 'Jemappes', address: 'Rue de Bouzanton 8, 7012 Mons', tags: ['women', 'kids'], hours: { ...DEFAULT_HOURS, '1': null, '6': { open: '09:00', close: '17:00' } }, closures: [], active: true },
  { id: 'maison-lea', name: 'Maison Léa', area: 'Nimy', address: 'Avenue Reine Astrid 41, 7020 Nimy', tags: ['women', 'care'], hours: DEFAULT_HOURS, closures: [], active: true },
  { id: 'art-du-cheveu', name: "L'Art du Cheveu", area: 'Cuesmes', address: 'Rue du Grand Peuple 3, 7033 Cuesmes', tags: ['men', 'kids'], hours: { ...DEFAULT_HOURS, '1': null }, closures: [], active: true },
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

export const fmtTime = (t: string, lang: Lang) => (lang === 'fr' ? t.replace(':', ' h ').replace(' h 00', ' h') : dayjs(`2000-01-01 ${t}`).format('h:mm A'));
