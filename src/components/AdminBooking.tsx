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
import { Booking, L, endTime, fmtTime, mapsUrl, reviewUrl, salons } from '@/lib/data';
import { useI18n } from '@/lib/i18n';
import { store, useStore } from '@/lib/store';
import { WhatsAppSheet } from '@/components/WhatsAppSheet';
import { toInternational } from '@/lib/phone';
import { colors } from '@/lib/theme';

/** Ligne de réservation du back-office, avec actions de traitement selon le statut. */
export function AdminBooking({ b, showDate }: { b: Booking; showDate?: boolean }) {
  const { t, lang, money } = useI18n();
  const toast = useToast();
  const services = useStore((s) => s.services);
  const staff = useStore((s) => s.staff);
  const names = b.serviceIds.map((id) => services.find((s) => s.id === id)).filter(Boolean).map((s) => L(s!.name, lang)).join(' · ');
  const who = staff.find((s) => s.id === b.staffId)?.name.split(' ')[0] ?? t('admin.anyone');
  const salon = salons.find((s) => s.id === b.salonId);
  const salonName = salon?.name ?? b.salonId;
  const customer = b.customer.split(' ').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');

  // bouton visible seulement si le numéro est exploitable par WhatsApp ; le choix du message se fait dans la feuille
  const whatsapp = !!b.phone && !!toInternational(b.phone);
  const [waOpen, setWaOpen] = useState(false);

  const set = (status: Booking['status'], msg: string) => {
    store
      .setBookingStatus(b.id, status)
      .then(() => toast(msg, 'success'))
      .catch(() => toast(t('admin.saveError'), 'error'));
  };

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
          <Badge label={t(`status.${b.status}`)} tone={STATUS_TONE[b.status]} />
        </View>
      </View>
      {waOpen && b.phone ? <WhatsAppSheet booking={b} customer={customer} salon={salonName} maps={salon ? mapsUrl(salon) : null} review={salon ? reviewUrl(salon) : null} phone={b.phone} onClose={() => setWaOpen(false)} /> : null}
      {b.status === 'pending' ? (
        <View style={styles.actions}>
          <Button title={t('admin.refuse')} variant="danger" style={{ flex: 1, height: 42 }} onPress={() => set('canceled', t('admin.refused'))} />
          <Button title={t('admin.confirm')} style={{ flex: 1, height: 42 }} onPress={() => set('confirmed', t('admin.confirmed'))} />
        </View>
      ) : b.status === 'confirmed' ? (
        <View style={styles.actions}>
          <Button title={t('admin.done')} variant="secondary" icon="check" style={{ flex: 1, height: 42 }} onPress={() => set('done', t('status.done'))} />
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
