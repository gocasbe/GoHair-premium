import dayjs from 'dayjs';
import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import { Text } from '@/components/ui/Text';
import { colors } from '@/lib/theme';

/**
 * Sélection de jours (absences d'un·e coiffeur·se, fermetures exceptionnelles du salon) :
 * bandeau des prochains jours, un geste pour cocher / décocher. Les jours passés sont retirés à l'enregistrement.
 */
export function DayPicker({ value, onChange, days = 60, label }: { value: string[]; onChange: (v: string[]) => void; days?: number; label: string }) {
  const list = useMemo(() => Array.from({ length: days }, (_, i) => dayjs().add(i, 'day')), [days]);
  const toggle = (key: string) => onChange(value.includes(key) ? value.filter((d) => d !== key) : [...value, key].sort());
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }} accessibilityLabel={label}>
      {list.map((d) => {
        const key = d.format('YYYY-MM-DD');
        const on = value.includes(key);
        return (
          <Pressable
            key={key}
            onPress={() => toggle(key)}
            accessibilityRole="checkbox"
            accessibilityLabel={d.format('dddd D MMMM')}
            accessibilityState={{ checked: on }}
            style={[styles.day, on && { backgroundColor: colors.danger, borderColor: colors.danger }]}
          >
            <Text variant="caption" color={on ? 'rgba(255,255,255,0.85)' : colors.muted} style={{ fontSize: 9 }}>
              {d.format('ddd')}
            </Text>
            <Text variant="heading" color={on ? '#fff' : colors.ink}>
              {d.format('D')}
            </Text>
            <Text variant="caption" color={on ? 'rgba(255,255,255,0.85)' : colors.faint} style={{ fontSize: 9 }}>
              {d.format('MMM')}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** Garde uniquement les jours à venir (aujourd'hui compris). */
export const upcoming = (days: string[] | undefined) => (days ?? []).filter((d) => d >= dayjs().format('YYYY-MM-DD'));

const styles = StyleSheet.create({
  day: { width: 50, height: 64, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
});
