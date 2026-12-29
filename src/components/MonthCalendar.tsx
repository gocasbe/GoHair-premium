import { Feather } from '@expo/vector-icons';
import dayjs from 'dayjs';
import React, { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { colors, radius } from '@/lib/theme';

/**
 * Calendrier d'un mois (semaines du lundi au dimanche) : nombre de rendez-vous par jour,
 * jours fermés grisés. `month` = AAAA-MM ; `min` / `max` bornent la navigation.
 */
export function MonthCalendar({
  month,
  onMonth,
  selected,
  onSelect,
  countOn,
  closedOn,
  disabledOn,
  min,
  max,
  labels,
}: {
  month: string;
  onMonth: (m: string) => void;
  selected: string;
  onSelect: (day: string) => void;
  /** Nombre affiché sous le jour (planning) ; absent côté client. */
  countOn?: (day: string) => number;
  closedOn: (day: string) => boolean;
  /** Jour non sélectionnable (passé, hors période de réservation). */
  disabledOn?: (day: string) => boolean;
  min: string;
  max: string;
  labels: { prev: string; next: string };
}) {
  const start = dayjs(`${month}-01`);
  const today = dayjs().format('YYYY-MM-DD');
  // grille : du lundi précédant le 1er au dimanche suivant le dernier jour
  const cells = useMemo(() => {
    const first = start.subtract((start.day() + 6) % 7, 'day');
    const last = start.endOf('month');
    const end = last.add((7 - last.day()) % 7, 'day');
    const out: dayjs.Dayjs[] = [];
    for (let d = first; !d.isAfter(end, 'day'); d = d.add(1, 'day')) out.push(d);
    return out;
  }, [month]); // eslint-disable-line react-hooks/exhaustive-deps
  const weekdays = cells.slice(0, 7).map((d) => d.format('dd'));
  const prev = start.subtract(1, 'month').format('YYYY-MM');
  const next = start.add(1, 'month').format('YYYY-MM');

  return (
    <View style={styles.box}>
      <View style={styles.head}>
        <Pressable onPress={() => onMonth(prev)} disabled={prev < min} accessibilityRole="button" accessibilityLabel={labels.prev} hitSlop={10} style={[styles.nav, prev < min && { opacity: 0.3 }]}>
          <Feather name="chevron-left" size={20} color={colors.ink} />
        </Pressable>
        <Text variant="heading" style={{ textTransform: 'capitalize' }}>
          {start.format('MMMM YYYY')}
        </Text>
        <Pressable onPress={() => onMonth(next)} disabled={next > max} accessibilityRole="button" accessibilityLabel={labels.next} hitSlop={10} style={[styles.nav, next > max && { opacity: 0.3 }]}>
          <Feather name="chevron-right" size={20} color={colors.ink} />
        </Pressable>
      </View>
      <View style={styles.row}>
        {weekdays.map((w, i) => (
          <Text key={i} variant="caption" color={colors.muted} align="center" style={styles.cellText}>
            {w}
          </Text>
        ))}
      </View>
      <View style={styles.grid}>
        {cells.map((d) => {
          const key = d.format('YYYY-MM-DD');
          const inMonth = d.month() === start.month();
          const on = key === selected;
          const n = inMonth && countOn ? countOn(key) : 0;
          const closed = inMonth && closedOn(key);
          const off = !inMonth || !!disabledOn?.(key);
          return (
            <Pressable
              key={key}
              disabled={off}
              onPress={() => onSelect(key)}
              accessibilityRole="button"
              accessibilityLabel={d.format('dddd D MMMM')}
              accessibilityState={{ selected: on, disabled: off }}
              style={[styles.cell, inMonth && off && !on && { opacity: 0.35 }]}
            >
              <View style={[styles.dayBox, key === today && styles.today, on && styles.on, !inMonth && { opacity: 0 }]}>
                <Text weight={on || key === today ? 'bold' : 'regular'} color={on ? '#fff' : closed ? colors.faint : colors.ink}>
                  {d.format('D')}
                </Text>
                {n ? (
                  <View style={[styles.badge, on && { backgroundColor: '#fff' }]}>
                    <Text variant="caption" weight="bold" color={on ? colors.accent : '#fff'} style={{ fontSize: 9, lineHeight: 12 }}>
                      {n}
                    </Text>
                  </View>
                ) : (
                  <View style={{ height: 12 }} />
                )}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 14 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  nav: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  row: { flexDirection: 'row', marginBottom: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, padding: 2 },
  cellText: { width: `${100 / 7}%`, fontSize: 10, textTransform: 'capitalize' },
  dayBox: { height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 2 },
  today: { borderWidth: 1, borderColor: colors.accent },
  on: { backgroundColor: colors.accent, borderColor: colors.accent },
  badge: { minWidth: 16, height: 12, borderRadius: 6, paddingHorizontal: 4, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center' },
});
