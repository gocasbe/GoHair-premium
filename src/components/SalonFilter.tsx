import React, { useSyncExternalStore } from 'react';
import { ScrollView, View } from 'react-native';
import { AdminTop } from '@/components/AdminTop';
import { Chip, Empty } from '@/components/ui/Primitives';
import { useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { useStore } from '@/lib/store';

/**
 * Salon affiché dans l'espace gérant.
 * - Gérant : toujours son propre salon (aucun choix possible).
 * - Super-admin : choix partagé entre les onglets (conservé d'un écran à l'autre) ; null = tous les salons.
 */
let current: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const setSalon = (id: string | null) => {
  current = id;
  listeners.forEach((l) => l());
};

export function useSalonFilter() {
  const { role, salonId: own } = useSession();
  const picked = useSyncExternalStore(subscribe, () => current, () => current);
  const superadmin = role === 'superadmin';
  const salonId = superadmin ? picked : own;
  return { salonId, superadmin, setSalon, matches: (bookingSalonId: string) => salonId === null || bookingSalonId === salonId };
}

/**
 * Salon sur lequel agir (prestations, équipe, fiche, promos) : celui du gérant,
 * ou celui choisi par le super-admin (null tant qu'il n'en a choisi aucun).
 */
export const useAdminSalonId = () => useSalonFilter().salonId;

/** Sélecteur de salon (super-admin uniquement ; rien pour un gérant). `all` : propose « Tous les salons ». */
export function SalonFilter({ all = true }: { all?: boolean }) {
  const { t } = useI18n();
  const { salonId, superadmin } = useSalonFilter();
  const salons = useStore((s) => s.salons);
  if (!superadmin) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 14, flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 8 }}>
      {all ? <Chip label={t('admin.allSalons')} icon="grid" selected={salonId === null} onPress={() => setSalon(null)} /> : null}
      {salons.map((s) => (
        <Chip key={s.id} label={s.name} selected={salonId === s.id} onPress={() => setSalon(s.id)} />
      ))}
    </ScrollView>
  );
}

/** Super-admin sans salon choisi : invite à en sélectionner un (écrans propres à un salon). */
export function PickSalon({ title }: { title: string }) {
  const { t } = useI18n();
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
      <AdminTop title={title} />
      <SalonFilter all={false} />
      <View style={{ paddingHorizontal: 20 }}>
        <Empty icon="map-pin" title={t('admin.pickSalon')} text={t('admin.pickSalonText')} />
      </View>
    </ScrollView>
  );
}
