import { FontAwesome } from '@expo/vector-icons';
import { Link } from 'expo-router';
import dayjs from 'dayjs';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Avatar, Badge, Card } from '@/components/ui/Primitives';
import { Text } from '@/components/ui/Text';
import { STATUS_TONE } from '@/components/BookingCard';
import { Booking, L, endTime, fmtTime, mapsUrl, reviewUrl } from '@/lib/data';
import { translate, useI18n } from '@/lib/i18n';
import { notifyBookingClient } from '@/lib/push';
import { dict } from '@/lib/translations';
import { ProposeSheet } from '@/components/ProposeSheet';
import { store, useSalon, useSalonCatalog } from '@/lib/store';
import { WhatsAppSheet } from '@/components/WhatsAppSheet';
import { toInternational } from '@/lib/phone';
import { colors } from '@/lib/theme';

/** Ligne de réservation du back-office, avec actions de traitement selon le statut. */
export function AdminBooking({ b, showDate }: { b: Booking; showDate?: boolean }) {
  const { t, lang, money } = useI18n();
  const toast = useToast();
  const { services, staff } = useSalonCatalog(b.salonId);
  const names = b.serviceIds.map((id) => services.find((s) => s.id === id)).filter(Boolean).map((s) => L(s!.name, lang)).join(' · ');
  const who = staff.find((s) => s.id === b.staffId)?.name.split(' ')[0] ?? t('admin.anyone');
  const salon = useSalon(b.salonId);
  const salonName = salon?.name ?? b.salonId;
  const customer = b.customer.split(' ').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');

  // bouton visible seulement si le numéro est exploitable par WhatsApp ; le choix du message se fait dans la feuille
  const whatsapp = !!b.phone && !!toInternational(b.phone);
  const [waOpen, setWaOpen] = useState(false);

  const [proposeOpen, setProposeOpen] = useState(false);

  /** Prévient le client (dans la langue de son app) ; sans effet s'il n'a pas activé les notifications. */
  const tell = (kind: 'confirmed' | 'refused' | 'proposed', slot = { date: b.date, time: b.time }) => {
    const text = (l: 'fr' | 'en') => {
      const vars = { salon: salonName, date: dayjs(slot.date).locale(l).format('dddd D MMMM'), time: fmtTime(slot.time, l) };
      return { title: translate(dict, l, `push.booking.${kind}.title`, vars), body: translate(dict, l, `push.booking.${kind}.body`, vars) };
    };
    notifyBookingClient(b.id, { fr: text('fr'), en: text('en') });
  };

  /** Action en cours : le bouton tourne, les autres sont bloqués (pas de double clic). */
  const [busy, setBusy] = useState<Booking['status'] | null>(null);
  const set = (status: Booking['status'], msg: string) => {
    if (busy) return;
    setBusy(status);
    // réseau bloqué : on ne laisse jamais le bouton tourner sans rien dire
    const slow = setTimeout(() => toast(t('admin.slow'), 'error'), 12000);
    store
      .setBookingStatus(b.id, status)
      .then(() => {
        toast(msg, 'success');
        if (status === 'confirmed') tell('confirmed');
        if (status === 'canceled') tell('refused');
      })
      .catch((e: { code?: string; message?: string }) => {
        console.error('[admin] setBookingStatus failed:', e);
        toast(`${t('admin.saveError')} (${e?.code ?? e?.message ?? 'unknown'})`, 'error');
      })
      .finally(() => {
        clearTimeout(slow);
        setBusy(null);
      });
  };
  const proposed = !!b.proposedFrom && b.status === 'pending';
  const upcoming = dayjs(`${b.date}T${b.time}`).isAfter(dayjs());
  const started = b.date <= dayjs().format('YYYY-MM-DD');
  const proposeButton = upcoming ? (
    <Button title={t('propose.action')} variant="secondary" style={{ flex: 1, height: 42 }} onPress={() => setProposeOpen(true)} />
  ) : null;

  return (
    <Card style={{ marginBottom: 12 }}>
      <View style={styles.row}>
        <Avatar name={customer} />
        <View style={{ flex: 1 }}>
          <Text variant="heading" numberOfLines={1}>
            {customer}
          </Text>
          <Text variant="small" color={colors.muted} numberOfLines={1}>
            {showDate ? `${dayjs(b.date).format('ddd D MMM')} · ` : ''}
            {fmtTime(b.time, lang)}–{fmtTime(endTime(b.time, b.duration), lang)} · {who}
          </Text>
          <Text variant="small" color={colors.muted} numberOfLines={1}>
            {names}
          </Text>
          <Text variant="small" weight="semibold" color={colors.accent} numberOfLines={1}>
            {salonName}
          </Text>
          {b.phone ? (
            <View style={styles.contact}>
              <Link href={`tel:${b.phone.replace(/\s/g, '')}`} asChild>
                <Text variant="small" color={colors.ink} numberOfLines={1} style={{ textDecorationLine: 'underline', flexShrink: 1 }}>
                  {b.phone}
                </Text>
              </Link>
              {whatsapp ? (
                <Pressable
                  onPress={() => setWaOpen(true)}
                  accessibilityRole="link"
                  accessibilityLabel={t('admin.waLabel', { name: customer })}
                  hitSlop={10}
                  style={({ pressed }) => [styles.wa, pressed && { opacity: 0.7 }]}
                >
                  <FontAwesome name="whatsapp" size={14} color="#fff" />
                  <Text variant="small" weight="bold" color="#fff" style={{ fontSize: 12 }}>
                    WhatsApp
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={{ alignItems: 'flex-end', gap: 8 }}>
          <Text variant="heading">{money(b.total)}</Text>
          <Badge label={t(proposed ? 'status.proposed' : `status.${b.status}`)} tone={proposed ? 'warning' : STATUS_TONE[b.status]} />
        </View>
      </View>
      {proposed && b.proposedFrom ? (
        <Text variant="small" color={colors.muted} style={{ marginTop: 10 }}>
          {t('propose.waiting', { date: dayjs(b.proposedFrom.date).format('ddd D MMM'), time: fmtTime(b.proposedFrom.time, lang) })}
        </Text>
      ) : null}
      {waOpen && b.phone ? <WhatsAppSheet booking={b} customer={customer} salon={salonName} maps={salon ? mapsUrl(salon) : null} review={salon ? reviewUrl(salon) : null} phone={b.phone} onClose={() => setWaOpen(false)} /> : null}
      {proposeOpen ? (
        <ProposeSheet
          booking={b}
          onClose={() => setProposeOpen(false)}
          onSent={(slot) => {
            setProposeOpen(false);
            toast(t('propose.sent'), 'success');
            tell('proposed', slot);
          }}
        />
      ) : null}
      {proposed ? (
        // le client doit répondre : le salon peut encore annuler ou proposer un autre créneau
        <View style={styles.actions}>
          <Button title={t('admin.refuse')} variant="danger" style={{ flex: 1, height: 42 }} loading={busy === 'canceled'} disabled={!!busy} onPress={() => set('canceled', t('admin.refused'))} />
          {proposeButton}
        </View>
      ) : b.status === 'pending' ? (
        <View style={{ gap: 10, marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.line }}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title={t('admin.refuse')} variant="danger" style={{ flex: 1, height: 42 }} loading={busy === 'canceled'} disabled={!!busy} onPress={() => set('canceled', t('admin.refused'))} />
            <Button title={t('admin.confirm')} style={{ flex: 1, height: 42 }} loading={busy === 'confirmed'} disabled={!!busy} onPress={() => set('confirmed', t('admin.confirmed'))} />
          </View>
          {proposeButton ? <View style={{ flexDirection: 'row' }}>{proposeButton}</View> : null}
        </View>
      ) : b.status === 'confirmed' && (proposeButton || started) ? (
        <View style={styles.actions}>
          {proposeButton}
          {/* « terminé » seulement à partir du jour du rendez-vous : pas de clôture par erreur à l'avance */}
          {started ? (
            <Button title={t('admin.done')} variant="secondary" icon="check" style={{ flex: 1, height: 42 }} loading={busy === 'done'} disabled={!!busy} onPress={() => set('done', t('status.done'))} />
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  contact: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  // vert officiel WhatsApp : reconnaissable immédiatement
  wa: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#1FA855', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.line },
});
