import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export type NotificationPreferences = {
  promos: boolean;
  availability: boolean;
  reminders: boolean;
};

const NOTIFICATIONS_KEY = 'notification_preferences';

/**
 * Service de gestion des notifications locales
 * Gère les préférences utilisateur et l'envoi de notifications pour promos et disponibilités
 */

// Configuration des notifications (pour mobile)
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

/**
 * Récupérer les préférences de notifications
 */
export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  try {
    const stored = await AsyncStorage.getItem(NOTIFICATIONS_KEY);
    if (stored) {
      return JSON.parse(stored);
    }
  } catch (error) {
    console.error('Error loading notification preferences:', error);
  }
  return { promos: true, availability: true, reminders: true };
}

/**
 * Sauvegarder les préférences de notifications
 */
export async function setNotificationPreferences(prefs: NotificationPreferences): Promise<void> {
  try {
    await AsyncStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(prefs));
  } catch (error) {
    console.error('Error saving notification preferences:', error);
  }
}

/**
 * Demander la permission pour les notifications (mobile)
 */
export async function requestNotificationPermission(): Promise<boolean> {
  try {
    const { status } = await Notifications.requestPermissionsAsync();
    return status === 'granted';
  } catch (error) {
    console.error('Error requesting notification permission:', error);
    return false;
  }
}

/**
 * Envoyer une notification locale pour une promo
 */
export async function sendPromoNotification(title: string, body: string): Promise<void> {
  const prefs = await getNotificationPreferences();
  if (!prefs.promos) return;

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data: { type: 'promo' },
      },
      trigger: null, // Immédiat
    });
  } catch (error) {
    console.error('Error sending promo notification:', error);
  }
}

/**
 * Envoyer une notification locale pour une disponibilité
 */
export async function sendAvailabilityNotification(salonName: string, stylist: string, time: string): Promise<void> {
  const prefs = await getNotificationPreferences();
  if (!prefs.availability) return;

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Nouvelle disponibilité',
        body: `${stylist} est disponible à ${time} chez ${salonName}`,
        data: { type: 'availability', salonName, stylist, time },
      },
      trigger: null, // Immédiat
    });
  } catch (error) {
    console.error('Error sending availability notification:', error);
  }
}

/** Réservation vue par la synchronisation des rappels. */
export type ReminderBooking = { id: string; date: string; time: string; status: string; salonName: string };

/** Les rappels programmés ne fonctionnent que dans l'app iOS / Android (pas dans le navigateur). */
const remindersSupported = Platform.OS !== 'web';
const REMINDER_HOURS_BEFORE = 24;

/**
 * Aligne les rappels programmés sur l'appareil avec les réservations du client (source : Firestore).
 * Appelée à chaque changement de « Mes réservations », à la déconnexion et quand le réglage change :
 * - rendez-vous actif à venir → un rappel 24 h avant (reprogrammé si l'heure a changé) ;
 * - rendez-vous annulé (par le client ou refusé par le salon), passé ou déplacé → ancien rappel supprimé.
 * L'état est lu sur l'appareil lui-même (notifications programmées), rien n'est stocké à part.
 * Les appels sont mis en file pour ne jamais programmer deux fois le même rappel.
 */
let queue: Promise<void> = Promise.resolve();
export function syncReminders(bookings: ReminderBooking[]): Promise<void> {
  queue = queue.then(() => doSyncReminders(bookings)).catch((error) => console.error('Error syncing reminders:', error));
  return queue;
}

async function doSyncReminders(bookings: ReminderBooking[]) {
  if (!remindersSupported) return;
  const prefs = await getNotificationPreferences();

  // rappels voulus : bookingId → { moment du rendez-vous, moment du rappel }
  const wanted = new Map<string, { at: string; remindAt: Date; booking: ReminderBooking }>();
  if (prefs.reminders) {
    for (const b of bookings) {
      if (b.status !== 'pending' && b.status !== 'confirmed') continue;
      const at = `${b.date}T${b.time}`;
      const remindAt = new Date(new Date(`${at}:00`).getTime() - REMINDER_HOURS_BEFORE * 3600 * 1000);
      if (Number.isNaN(remindAt.getTime()) || remindAt.getTime() <= Date.now()) continue;
      wanted.set(b.id, { at, remindAt, booking: b });
    }
  }

  // rappels déjà programmés : on garde ceux qui sont encore justes, on supprime les autres
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  for (const n of scheduled) {
    const data = n.content.data as { type?: string; bookingId?: string; at?: string } | undefined;
    if (data?.type !== 'reminder') continue;
    const w = data.bookingId ? wanted.get(data.bookingId) : undefined;
    if (w && w.at === data.at) wanted.delete(data.bookingId!);
    else await Notifications.cancelScheduledNotificationAsync(n.identifier);
  }

  if (wanted.size === 0) return;
  // pas de demande d'autorisation ici (elle se fait sur un geste du client) : sans autorisation, rien n'est programmé
  const { granted } = await Notifications.getPermissionsAsync();
  if (!granted) return;
  for (const [bookingId, { at, remindAt, booking }] of wanted) {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Rappel de rendez-vous',
        body: `Demain à ${booking.time.replace(':', ' h ').replace(' h 00', ' h')} chez ${booking.salonName}`,
        data: { type: 'reminder', bookingId, at },
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: remindAt },
    });
  }
}

/**
 * Annuler une notification programmée
 */
export async function cancelNotification(notificationId: string): Promise<void> {
  try {
    await Notifications.cancelScheduledNotificationAsync(notificationId);
  } catch (error) {
    console.error('Error canceling notification:', error);
  }
}

/**
 * Annuler toutes les notifications programmées
 */
export async function cancelAllNotifications(): Promise<void> {
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch (error) {
    console.error('Error canceling all notifications:', error);
  }
}
