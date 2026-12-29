import dayjs from 'dayjs';
import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Chip } from '@/components/ui/Primitives';
import { Sheet } from '@/components/ui/Sheet';
import { Text } from '@/components/ui/Text';
import { Booking, coveredTimes, fitsBeforeClosing, fmtTime, hoursOn, slotsOn, worksOn } from '@/lib/data';
import { SlotTakenError } from '@/lib/firestore';
import { useI18n } from '@/lib/i18n';
import { store, useSalon, useSalonCatalog, useSalonDaySlots } from '@/lib/store';
import { colors, radius } from '@/lib/theme';

const DAYS = 21;

/**
 * Le salon propose au client un autre créneau (même durée, mêmes prestations).
 * Le nouveau créneau est réservé tout de suite ; le client l'accepte ou le refuse depuis « Mes réservations ».
 */
export function ProposeSheet({ booking: b, onClose, onSent }: { booking: Booking; onClose: () => void; onSent: (slot: { date: string; time: string }) => void }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const salon = useSalon(b.salonId);
  const { staff: team } = useSalonCatalog(b.salonId);
  const today = dayjs().format('YYYY-MM-DD');
  const days = useMemo(() => Array.from({ length: DAYS }, (_, i) => dayjs().add(i, 'day').format('YYYY-MM-DD')), []);
  const open = (d: string) => !!salon && !!hoursOn(salon, d);
  const [day, setDay] = useState(() => (b.date >= today && open(b.date) ? b.date : (days.find(open) ?? today)));
  const present = team.filter((m) => worksOn(m, day));
  const [picked, setPicked] = useState<string | null>(b.staffId);
  const staffId = present.some((m) => m.id === picked) ? picked : (present[0]?.id ?? null);
  const [time, setTime] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { slots, loaded } = useSalonDaySlots(b.salonId, day);
  const hours = salon ? hoursOn(salon, day) : null;

  /** Libre : pas passé, finit avant la fermeture, coiffeur·se libre sur toute la durée (hors ce rendez-vous). */
  const free = (slot: string) => {
    if (!staffId || !hours) return false;
    if (day === today && slot <= dayjs().format('HH:mm')) return false;
    if (!fitsBeforeClosing(slot, b.duration ?? 30, hours.close)) return false;
    if (day === b.date && slot === b.time && staffId === b.staffId) return false; // créneau actuel
    const times = new Set(coveredTimes(slot, b.duration ?? 30));
    return !slots.some((l) => l.staffId === staffId && times.has(l.time) && l.bookingId !== b.id);
  };
  const choices = salon ? slotsOn(salon, day).filter(free) : [];

  const send = async () => {
    if (!time || !staffId || saving) return;
    setSaving(true);
    try {
      await store.proposeBooking(b.id, { date: day, time }, staffId);
      onSent({ date: day, time });
    } catch (e) {
      toast(t(e instanceof SlotTakenError ? 'book.slotTaken' : 'admin.saveError'), 'error');
      setTime(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet visible onClose={onClose} title={t('propose.title')}>
      <ScrollView style={{ maxHeight: 520 }} contentContainerStyle={{ gap: 14 }} showsVerticalScrollIndicator={false}>
        <Text variant="small" color={colors.muted}>
          {t('propose.current', { date: dayjs(b.date).format('dddd D MMMM'), time: fmtTime(b.time, lang) })}
        </Text>

        <Text weight="bold">{t('book.pickDate')}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {days.map((d) => {
            const on = d === day;
            const closed = !open(d);
            const x = dayjs(d);
            return (
              <Pressable
                key={d}
                disabled={closed}
                onPress={() => {
                  setDay(d);
                  setTime(null);
                }}
                accessibilityRole="button"
                accessibilityLabel={x.format('dddd D MMMM')}
                accessibilityState={{ selected: on, disabled: closed }}
                style={[styles.day, on && styles.dayOn, closed && { opacity: 0.35 }]}
              >
                <Text variant="caption" color={on ? 'rgba(255,255,255,0.85)' : colors.muted} style={{ fontSize: 9 }}>
                  {x.format('ddd')}
                </Text>
                <Text variant="heading" color={on ? '#fff' : colors.ink}>
                  {x.format('D')}
                </Text>
                <Text variant="caption" color={on ? 'rgba(255,255,255,0.85)' : colors.faint} style={{ fontSize: 9 }}>
                  {x.format('MMM')}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <Text weight="bold">{t('book.stylist')}</Text>
        {present.length === 0 ? (
          <Text variant="small" color={colors.muted}>
            {t('propose.noStaff')}
          </Text>
        ) : (
          <View style={styles.wrap}>
            {present.map((m) => (
              <Chip
                key={m.id}
                label={m.name.split(' ')[0]}
                selected={m.id === staffId}
                onPress={() => {
                  setPicked(m.id);
                  setTime(null);
                }}
              />
            ))}
          </View>
        )}

        <Text weight="bold">{t('book.pickTime')}</Text>
        {!loaded ? null : choices.length === 0 ? (
          <Text variant="small" color={colors.muted}>
            {t('book.noSlots')}
          </Text>
        ) : (
          <View style={styles.wrap}>
            {choices.map((s) => (
              <Pressable key={s} onPress={() => setTime(s)} accessibilityRole="button" accessibilityState={{ selected: s === time }} style={[styles.time, s === time && styles.timeOn]}>
                <Text weight="semibold" color={s === time ? '#fff' : colors.ink}>
                  {fmtTime(s, lang)}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
      <Button title={t('propose.send')} icon="send" style={{ marginTop: 16 }} disabled={!time} loading={saving} onPress={send} />
      <Text variant="small" color={colors.faint} align="center" style={{ marginTop: 10 }}>
        {t('propose.hint')}
      </Text>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  day: { width: 50, height: 64, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  dayOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  time: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  timeOn: { backgroundColor: colors.accent, borderColor: colors.accent },
});
