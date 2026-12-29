import dayjs from 'dayjs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { AdminBooking } from '@/components/AdminBooking';
import { AdminTop } from '@/components/AdminTop';
import { SalonFilter, useSalonFilter } from '@/components/SalonFilter';
import { Button } from '@/components/ui/Button';
import { Chip, Empty } from '@/components/ui/Primitives';
import { MonthCalendar } from '@/components/MonthCalendar';
import { Text } from '@/components/ui/Text';
import { coveredTimes, fitsBeforeClosing, fmtTime, hoursOn, slotsOn, worksOn } from '@/lib/data';
import { Lang, translate, useI18n } from '@/lib/i18n';
import { dict } from '@/lib/translations';
import { useSalon, useSalonCatalog, useStore } from '@/lib/store';
import { sendPush } from '@/lib/push';
import { useToast } from '@/components/ui/Feedback';
import { colors } from '@/lib/theme';

/**
 * Bandeau : 7 jours passés (les réservations plus anciennes ne sont pas chargées) et 90 jours à venir.
 * Vue « Mois » : navigation libre sur les 12 mois à venir.
 */
const PAST = 7;
const RANGE = Array.from({ length: PAST + 91 }, (_, i) => i - PAST);
const DAY_W = 70; // largeur d'un jour + espace : sert à faire défiler le bandeau jusqu'au jour choisi

/** Planning : bandeau de jours, rendez-vous triés par heure, mise à jour en direct. */
export default function Planning() {
  const { t, lang } = useI18n();
  const toast = useToast();
  const all = useStore((s) => s.bookings);
  const [day, setDay] = useState(dayjs().format('YYYY-MM-DD'));
  const { salonId, matches } = useSalonFilter();
  const salon = useSalon(salonId);
  const { staff } = useSalonCatalog(salonId);
  const days = useMemo(() => RANGE.map((o) => dayjs().add(o, 'day')), []);
  const [view, setView] = useState<'week' | 'month'>('week');
  const [month, setMonth] = useState(dayjs().format('YYYY-MM'));
  const minMonth = dayjs().subtract(PAST, 'day').format('YYYY-MM');
  const maxMonth = dayjs().add(12, 'month').format('YYYY-MM');
  const strip = useRef<ScrollViewInstance>(null);
  const today = dayjs().format('YYYY-MM-DD');
  const pick = (key: string) => {
    setDay(key);
    setMonth(key.slice(0, 7));
  };
  // le bandeau suit le jour choisi (y compris depuis la vue Mois ou « Aujourd'hui »)
  useEffect(() => {
    if (view !== 'week') return;
    const i = days.findIndex((d) => d.format('YYYY-MM-DD') === day);
    if (i >= 0) strip.current?.scrollTo({ x: Math.max(0, (i - 1) * DAY_W), animated: true });
  }, [day, view, days]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => all.filter((b) => matches(b.salonId) && b.date === day && b.status !== 'canceled').sort((a, b) => a.time.localeCompare(b.time)), [all, day, salonId]);
  const countOn = (key: string) => all.filter((b) => matches(b.salonId) && b.date === key && b.status !== 'canceled').length;

  /**
   * Prochain créneau réellement libre ce jour-là dans le salon affiché : après l'heure actuelle,
   * avec au moins un·e coiffeur·se actif·ve sans rendez-vous (durées comprises).
   */
  const nextFree = () => {
    const hours = salon ? hoursOn(salon, day) : null;
    if (!salon || !hours) return null;
    const present = staff.filter((m) => worksOn(m, day)).length;
    const now = dayjs().format('HH:mm');
    const busy = (time: string) =>
      all.filter((b) => b.salonId === salon.id && b.date === day && b.status !== 'canceled' && coveredTimes(b.time, b.duration).includes(time)).length;
    return slotsOn(salon, day).find((s) => (day !== dayjs().format('YYYY-MM-DD') || s > now) && fitsBeforeClosing(s, 30, hours.close) && busy(s) < present) ?? null;
  };

  const notifyAvailability = async () => {
    if (!salon) return;
    const time = nextFree();
    if (!time) return toast(t('admin.notifyNone'), 'error');
    const when = fmtTime(time, lang);
    // texte dans la langue de chaque client
    const variant = (l: Lang) => ({
      title: translate(dict, l, 'push.freeTitle'),
      body: translate(dict, l, 'push.freeBody', { salon: salon.name, date: dayjs(day).locale(l).format('dddd D MMMM'), time: fmtTime(time, l) }),
    });
    const res = await sendPush(
      'availability',
      t('push.freeTitle'),
      t('push.freeBody', { salon: salon.name, date: dayjs(day).format('dddd D MMMM'), time: when }),
      `/salon/${salon.id}`,
      salon.id,
      { fr: variant('fr'), en: variant('en') },
    ).catch(() => null);
    toast(res ? t('admin.notifySent', { time: when, n: res.sent }) : t('admin.notifyError'), res ? 'success' : 'error');
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
      <AdminTop title={t('admin.planning')} subtitle={dayjs(day).format('dddd D MMMM YYYY')} />
      <SalonFilter />
      <View style={styles.toolbar}>
        <Chip label={t('planning.week')} icon="columns" selected={view === 'week'} onPress={() => setView('week')} />
        <Chip label={t('planning.month')} icon="calendar" selected={view === 'month'} onPress={() => setView('month')} />
        <View style={{ flex: 1 }} />
        {day !== today ? <Chip label={t('planning.today')} icon="rotate-ccw" onPress={() => pick(today)} /> : null}
      </View>
      {view === 'month' ? (
        <View style={{ paddingHorizontal: 20, marginTop: 12 }}>
          <MonthCalendar
            month={month}
            onMonth={setMonth}
            selected={day}
            onSelect={pick}
            countOn={countOn}
            closedOn={(key) => (salon ? !hoursOn(salon, key) : false)}
            min={minMonth}
            max={maxMonth}
            labels={{ prev: t('planning.prev'), next: t('planning.next') }}
          />
        </View>
      ) : (
      <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 14, flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 10 }}>
        {days.map((d) => {
          const key = d.format('YYYY-MM-DD');
          const on = key === day;
          const n = countOn(key);
          const off = salon ? !hoursOn(salon, key) : false;
          return (
            <Pressable key={key} onPress={() => pick(key)} accessibilityRole="button" accessibilityState={{ selected: on }} style={[styles.day, on && { backgroundColor: colors.accent, borderColor: colors.accent }]}>
              <Text variant="caption" color={on ? 'rgba(255,255,255,0.8)' : colors.muted} style={{ fontSize: 10 }}>
                {d.format('ddd')}
              </Text>
              {d.date() === 1 || key === days[0].format('YYYY-MM-DD') ? (
                <Text variant="caption" color={on ? 'rgba(255,255,255,0.8)' : colors.accent} style={{ fontSize: 9 }}>
                  {d.format('MMM')}
                </Text>
              ) : null}
              <Text variant="title" color={on ? '#fff' : colors.ink}>
                {d.format('D')}
              </Text>
              {off ? (
                <Text variant="caption" color={on ? '#fff' : colors.muted} style={{ fontSize: 9 }}>
                  {t('salon.closed')}
                </Text>
              ) : (
                <View style={[styles.dot, { backgroundColor: n ? (on ? '#fff' : colors.gold) : 'transparent' }]} />
              )}
            </Pressable>
          );
        })}
      </ScrollView>
      )}
      <View style={{ paddingHorizontal: 20, marginTop: 20 }}>
        {salon ? <Button title={t('admin.notifyFree')} variant="secondary" icon="bell" onPress={notifyAvailability} style={{ marginBottom: 16 }} /> : null}
        {list.length === 0 ? <Empty icon="calendar" title={t('admin.planningNone')} text={t('admin.planningNoneText')} /> : list.map((b) => <AdminBooking key={b.id} b={b} />)}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  day: { width: 60, height: 84, borderRadius: 20, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', gap: 2 },
  dot: { width: 5, height: 5, borderRadius: 3, marginTop: 2 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, marginTop: 14 },
});
