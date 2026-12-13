import { Feather } from '@expo/vector-icons';
import { Tabs } from 'expo-router/js-tabs';
import React from 'react';
import { ColorValue, Platform } from 'react-native';
import { useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { useAdminBookings, useEnsureSalon } from '@/lib/store';
import { FONT, colors } from '@/lib/theme';

const icon = (name: keyof typeof Feather.glyphMap) =>
  function TabIcon({ color }: { color: ColorValue }) {
    return <Feather name={name} size={21} color={color as string} />;
  };

/** Back-office : réservé aux gérants (leur salon) et au super-admin (tous les salons). Garde dans le layout racine. */
export default function AdminLayout() {
  const { t } = useI18n();
  const { role, salonId } = useSession();
  const superadmin = role === 'superadmin';
  // une seule écoute des réservations pour tous les onglets : le salon du gérant, ou tous (super-admin)
  useAdminBookings(superadmin ? null : salonId);
  // les règles Firestore contrôlent prix, horaires et équipe à partir de la fiche du salon : elle doit exister
  useEnsureSalon(superadmin ? null : salonId);
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.faint,
        tabBarLabelStyle: { fontFamily: FONT.semibold, fontSize: 11 },
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line, height: Platform.OS === 'web' ? 64 : undefined, paddingTop: 4 },
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('admin.dashboard'), tabBarLabel: t('admin.tabHome'), tabBarIcon: icon('bar-chart-2') }} />
      <Tabs.Screen name="planning" options={{ title: t('admin.planning'), tabBarIcon: icon('calendar') }} />
      <Tabs.Screen name="services" options={{ title: t('admin.services'), tabBarLabel: t('admin.tabServices'), tabBarIcon: icon('scissors') }} />
      <Tabs.Screen name="team" options={{ title: t('admin.team'), tabBarIcon: icon('users') }} />
      <Tabs.Screen name="promos" options={{ title: 'Promos', tabBarIcon: icon('tag') }} />
      <Tabs.Screen name="salon" options={{ title: t('admin.salon'), tabBarIcon: icon('home') }} />
      {/* réservé au super-admin : onglet masqué pour les gérants */}
      <Tabs.Screen name="salons" options={{ title: t('admin.salons'), tabBarIcon: icon('map'), href: superadmin ? undefined : null }} />
    </Tabs>
  );
}
