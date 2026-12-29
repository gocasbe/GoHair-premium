import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { Platform } from 'react-native';
import { auth, db } from './firebase';

/**
 * Notifications push (promos, créneaux libérés) envoyées par le salon à ses clients.
 * Chaque appareil inscrit a un document pushTokens/{id} (lisible par son seul propriétaire)
 * avec ses préférences ; l'envoi se fait côté serveur (api/notify.ts).
 * - iOS / Android : jeton Expo Push (nécessite un projet EAS : extra.eas.projectId dans app.json).
 * - Web : Web Push via le service worker (clé publique VAPID : EXPO_PUBLIC_VAPID_PUBLIC_KEY).
 *   Sur iPhone, uniquement depuis l'app installée sur l'écran d'accueil (iOS 16.4+).
 */
export type PushPrefs = { promos: boolean; availability: boolean };
export type PushStatus = 'on' | 'off' | 'denied' | 'unsupported' | 'install-first';

const DEVICE_KEY = 'push_device_id';
const VAPID = process.env.EXPO_PUBLIC_VAPID_PUBLIC_KEY ?? '';
const API = (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/$/, '');
const isWeb = Platform.OS === 'web' && typeof window !== 'undefined';

/** Identifiant stable et sans « / » pour un abonnement web (hachage FNV-1a de l'URL d'abonnement). */
const hash = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
};

const iosBrowser = () => isWeb && /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = () => isWeb && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
const webSupported = () => isWeb && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!VAPID;

/** État des notifications push sur cet appareil (pour l'écran Compte). */
export async function getPushStatus(): Promise<PushStatus> {
  const id = await AsyncStorage.getItem(DEVICE_KEY).catch(() => null);
  if (isWeb) {
    if (iosBrowser() && !standalone()) return 'install-first';
    if (!webSupported()) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    return id && Notification.permission === 'granted' ? 'on' : 'off';
  }
  // sans projet EAS, seuls les rappels locaux fonctionnent : l'état suit alors l'autorisation seule
  const registered = !!id || !Constants.expoConfig?.extra?.eas?.projectId;
  const { status } = await Notifications.getPermissionsAsync();
  if (status === 'denied') return 'denied';
  return registered && status === 'granted' ? 'on' : 'off';
}

const b64ToBytes = (b64: string) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

/**
 * Active les notifications sur cet appareil. À appeler sur un geste du client
 * (les navigateurs refusent la demande d'autorisation sinon).
 */
export async function enablePush(prefs: PushPrefs, lang: string): Promise<PushStatus> {
  const userId = auth.currentUser?.uid;
  if (!userId) return 'off';
  let id: string;
  let device: Record<string, unknown>;

  if (isWeb) {
    const status = await getPushStatus();
    if (status === 'install-first' || status === 'unsupported') return status;
    if ((await Notification.requestPermission()) !== 'granted') return 'denied';
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID) }));
    const json = sub.toJSON();
    id = `web_${hash(json.endpoint ?? '')}`;
    device = { type: 'web', subscription: { endpoint: json.endpoint, keys: json.keys } };
  } else {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', { name: 'GoHair', importance: AndroidImportance.HIGH });
    }
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== 'granted') return 'denied';
    // l'autorisation suffit aux rappels locaux ; les notifications du salon exigent un projet EAS
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    if (!projectId) {
      console.warn('Push: extra.eas.projectId manquant dans app.json, notifications du salon désactivées');
      return 'on';
    }
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    id = `expo_${hash(token)}`;
    device = { type: 'expo', token };
  }

  await setDoc(doc(db, 'pushTokens', id), { ...device, userId, prefs, lang, updatedAt: serverTimestamp() });
  await AsyncStorage.setItem(DEVICE_KEY, id);
  return 'on';
}

/** Préférences (promos / créneaux libérés) de cet appareil. */
export async function updatePushPrefs(prefs: PushPrefs): Promise<void> {
  const id = await AsyncStorage.getItem(DEVICE_KEY);
  if (id) await updateDoc(doc(db, 'pushTokens', id), { prefs, updatedAt: serverTimestamp() });
}

/** Langue des notifications reçues sur cet appareil (suit la langue de l'app). */
export async function updatePushLang(lang: string): Promise<void> {
  const id = await AsyncStorage.getItem(DEVICE_KEY).catch(() => null);
  if (id && auth.currentUser) await updateDoc(doc(db, 'pushTokens', id), { lang, updatedAt: serverTimestamp() }).catch(() => {});
}

/** Désinscrit l'appareil (déconnexion) : le compte suivant sur cet appareil ne reçoit rien de l'ancien. */
export async function disablePush(): Promise<void> {
  const id = await AsyncStorage.getItem(DEVICE_KEY).catch(() => null);
  if (!id) return;
  await AsyncStorage.removeItem(DEVICE_KEY).catch(() => {});
  await deleteDoc(doc(db, 'pushTokens', id)).catch(() => {});
}

/**
 * Espace gérant : envoie une notification aux clients qui l'acceptent.
 * `variants` : texte par langue (chaque appareil le reçoit dans la langue de son app) ; sinon title / body.
 * Renvoie le nombre d'appareils atteints (null si le service n'est pas disponible).
 */
/**
 * Envoi par un gérant : seuls les clients ayant déjà réservé dans son salon sont visés (contrôlé côté serveur).
 * Super-admin : tous les clients ayant activé ce type de notification.
 */
export type PushText = { title: string; body: string };
export async function sendPush(kind: keyof PushPrefs, title: string, body: string, url = '/', salonId?: string, variants?: Partial<Record<'fr' | 'en', PushText>>): Promise<{ recipients: number; sent: number } | null> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) return null;
  const base = API || (isWeb ? '' : null);
  if (base === null) return null;
  const res = await fetch(`${base}/api/notify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ kind, title, body, url, salonId, variants }),
  });
  if (!res.ok) return null;
  return res.json();
}

/**
 * Prévient le client d'une réservation (confirmée, refusée, autre créneau proposé), dans la langue de son app.
 * Sans effet si le client n'a pas activé les notifications ; un échec d'envoi ne bloque jamais l'action du salon.
 */
export async function notifyBookingClient(bookingId: string, variants: Record<'fr' | 'en', PushText>): Promise<void> {
  try {
    const token = await auth.currentUser?.getIdToken();
    const base = API || (isWeb ? '' : null);
    if (!token || base === null) return;
    await fetch(`${base}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: 'booking', bookingId, url: '/bookings', ...variants.fr, variants }),
    });
  } catch (e) {
    console.warn('notifyBookingClient failed:', e);
  }
}
