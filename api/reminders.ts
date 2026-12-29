/**
 * Rappels de rendez-vous envoyés par le serveur (tâche planifiée Vercel, chaque matin à 9 h, heure de Bruxelles).
 * Fonction privée : seule la planification Vercel peut l'appeler (déclencheur schedule/v1beta, voir vercel.json).
 *
 * - J-7 : « Votre rendez-vous dans une semaine », à tous les appareils inscrits du client (web et apps) ;
 *   utile pour les réservations prises jusqu'à 3 mois à l'avance.
 * - J-1 : « Demain à … », aux appareils web seulement : les apps iOS / Android programment déjà
 *   ce rappel elles-mêmes, 24 h avant (src/lib/notifications.ts).
 * Seules les réservations en attente ou confirmées sont concernées. Chaque rappel n'est envoyé qu'une fois
 * par créneau (champ reminded.week / reminded.day = « date heure » du rendez-vous rappelé) : une exécution
 * en double n'envoie rien de plus, et un rendez-vous déplacé est rappelé pour son nouveau créneau.
 */
import { handleSchedule } from '@vercel/schedules';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { admin, sendExpo, sendWeb } from './_push.js';

type Kind = 'week' | 'day';
type Lang = 'fr' | 'en';

const TEXT: Record<Lang, Record<Kind, { title: string; body: string }>> = {
  fr: {
    week: { title: 'Votre rendez-vous dans une semaine', body: '{date} à {time} chez {salon}. Un empêchement ? Modifiez-le dans l’app.' },
    day: { title: 'Rappel de rendez-vous', body: 'Demain à {time} chez {salon}' },
  },
  en: {
    week: { title: 'Your appointment is in one week', body: '{date} at {time} at {salon}. Can’t make it? Change it in the app.' },
    day: { title: 'Appointment reminder', body: 'Tomorrow at {time} at {salon}' },
  },
};

const fill = (s: string, vars: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
const fmtTime = (t: string, lang: Lang) => {
  if (lang === 'fr') return t.replace(':', ' h ').replace(' h 00', ' h');
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const fmtDate = (date: string, lang: Lang) =>
  new Intl.DateTimeFormat(lang === 'fr' ? 'fr-BE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

/** Date (AAAA-MM-JJ) à Bruxelles, décalée de `days` jours. */
const brusselsDay = (days: number) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date());
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export async function sendReminders(): Promise<Record<Kind, number>> {
  const { db } = admin();
  const salons = new Map<string, string>();
  const salonName = async (id: string) => {
    if (!salons.has(id)) salons.set(id, ((await db.doc(`salons/${id}`).get()).get('name') as string | undefined) ?? id);
    return salons.get(id)!;
  };
  const sent: Record<Kind, number> = { week: 0, day: 0 };

  for (const [kind, offset] of [['week', 7], ['day', 1]] as const) {
    const date = brusselsDay(offset);
    const bookings = (await db.collection('bookings').where('date', '==', date).get()).docs.filter((b) => {
      const status = b.get('status');
      return (status === 'pending' || status === 'confirmed') && b.get(`reminded.${kind}`) !== `${date} ${b.get('time')}`;
    });
    for (const b of bookings) {
      const userId = b.get('userId') as string | undefined;
      if (!userId) continue;
      const time = b.get('time') as string;
      const salon = await salonName(b.get('salonId') as string);
      let devices = (await db.collection('pushTokens').where('userId', '==', userId).get()).docs;
      if (kind === 'day') devices = devices.filter((d) => d.get('type') === 'web');
      const msgFor = (d: QueryDocumentSnapshot) => {
        const lang: Lang = d.get('lang') === 'en' ? 'en' : 'fr';
        const vars = { date: fmtDate(date, lang), time: fmtTime(time, lang), salon };
        return { title: TEXT[lang][kind].title, body: fill(TEXT[lang][kind].body, vars), url: '/bookings' };
      };
      const [e, w] = await Promise.all([sendExpo(devices.filter((d) => d.get('type') === 'expo'), msgFor), sendWeb(devices.filter((d) => d.get('type') === 'web'), msgFor)]);
      await Promise.all([...e.dead, ...w.dead].map((d) => d.ref.delete()));
      sent[kind] += e.sent + w.sent;
      // marqué même sans appareil : le rappel de ce créneau est traité
      await b.ref.update({ [`reminded.${kind}`]: `${date} ${time}` });
    }
  }
  return sent;
}

export const POST = handleSchedule(async (metadata) => {
  const sent = await sendReminders();
  console.log(`[reminders] ${metadata.executionId}: J-7 ${sent.week}, J-1 ${sent.day}`);
});
