import AsyncStorage from '@react-native-async-storage/async-storage';
import { Feather } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { salonName, useActivePromo } from '@/lib/store';
import { colors, radius } from '@/lib/theme';

const DISMISSED_KEY = 'promo_dismissed';

/**
 * Bandeau de promotion sur l'accueil client.
 * La promo vient de Firestore : elle est visible par tous les clients connectés.
 * Le client peut la masquer, le masquage est retenu par identifiant de promo.
 */
export function PromoBanner() {
  const promo = useActivePromo();
  const router = useRouter();
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(DISMISSED_KEY).then(setDismissed).catch(() => {});
  }, []);

  if (!promo || promo.id === dismissed) return null;

  const hide = () => {
    setDismissed(promo.id);
    AsyncStorage.setItem(DISMISSED_KEY, promo.id).catch(() => {});
  };

  return (
    <Pressable
      style={styles.wrap}
      disabled={!promo.salonId}
      onPress={() => promo.salonId && router.push(`/salon/${promo.salonId}`)}
      accessibilityRole={promo.salonId ? 'link' : undefined}
    >
      <View style={styles.icon}>
        <Feather name="tag" size={16} color={colors.accent} />
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="small" weight="bold">
          {promo.salonId ? `${salonName(promo.salonId)} · ` : ''}
          {promo.title}
        </Text>
        <Text variant="small" color={colors.muted} style={{ marginTop: 2 }}>
          {promo.body}
        </Text>
      </View>
      <Pressable onPress={hide} accessibilityRole="button" accessibilityLabel="Masquer la promotion" hitSlop={10}>
        <Feather name="x" size={16} color={colors.faint} />
      </Pressable>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 14,
    padding: 14,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.line,
  },
  icon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
});
