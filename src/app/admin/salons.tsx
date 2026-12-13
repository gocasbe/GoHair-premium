import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { AdminTop } from '@/components/AdminTop';
import { Photo } from '@/components/Photo';
import { useSalonFilter } from '@/components/SalonFilter';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Badge, Card, Empty, Input } from '@/components/ui/Primitives';
import { Sheet } from '@/components/ui/Sheet';
import { Text } from '@/components/ui/Text';
import { DEFAULT_HOURS, Salon, initialServices, salonSlug } from '@/lib/data';
import { ensureSalonInDb, findUserByEmail, salonExists, setManager, subscribeToManagers, type UserProfile } from '@/lib/firestore';
import { useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { seedDemoSalons, useStore } from '@/lib/store';
import { colors, radius } from '@/lib/theme';

/**
 * Super-admin (GOCAS) : création des salons et nomination des gérants.
 * Un gérant ne voit et ne modifie que son salon ; seul le super-admin accède à cet écran.
 */
export default function Salons() {
  const { t } = useI18n();
  const { role } = useSession();
  if (role !== 'superadmin') return <AdminTop title={t('admin.salons')} />;
  return <SalonsAdmin />;
}

function SalonsAdmin() {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const { setSalon } = useSalonFilter();
  const salons = useStore((s) => s.salons);
  const [managers, setManagers] = useState<UserProfile[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [assignFor, setAssignFor] = useState<Salon | null>(null);
  const [email, setEmail] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => subscribeToManagers(setManagers), []);

  const create = async () => {
    const id = salonSlug(name);
    if (name.trim().length < 2 || !id) return setErr(t('admin.needName'));
    setBusy(true);
    try {
      if (await salonExists(id)) return setErr(t('admin.salonExists'));
      // salon masqué tant que le gérant n'a pas complété sa fiche ; prestations par défaut à ajuster
      await ensureSalonInDb(
        { id, name: name.trim(), area: '', address: '', tags: [], hours: DEFAULT_HOURS, closures: [], active: false },
        { services: initialServices.map(({ image: _image, ...s }) => s), staff: [] },
        false,
      );
      toast(t('admin.salonCreated'), 'success');
      setCreating(false);
      setName('');
    } catch (e) {
      console.error('Salon creation failed:', e);
      toast(t('admin.saveError'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const seed = async () => {
    setSeeding(true);
    try {
      await seedDemoSalons();
      toast(t('admin.demoCreated'), 'success');
    } catch (e) {
      console.error('Demo seed failed:', e);
      toast(t('admin.saveError'), 'error');
    } finally {
      setSeeding(false);
    }
  };

  const assign = async () => {
    if (!assignFor) return;
    setBusy(true);
    setErr('');
    try {
      const user = await findUserByEmail(email);
      if (!user) return setErr(t('admin.userNotFound'));
      if (user.role === 'superadmin') return setErr(t('admin.userIsSuper'));
      await setManager(user.id, assignFor.id);
      toast(t('admin.managerSet', { email: user.email, salon: assignFor.name }), 'success');
      setAssignFor(null);
      setEmail('');
    } catch (e) {
      console.error('Manager assignment failed:', e);
      setErr(t('admin.saveError'));
    } finally {
      setBusy(false);
    }
  };

  const remove = (m: UserProfile) => setManager(m.id, null).then(() => toast(t('admin.managerRemoved'), 'success')).catch(() => toast(t('admin.saveError'), 'error'));

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <AdminTop title={t('admin.salons')} subtitle={t('admin.salonsSub')} action={<Button title={t('add')} icon="plus" onPress={() => (setErr(''), setCreating(true))} style={{ height: 44 }} />} />
        <View style={{ paddingHorizontal: 20, marginTop: 16 }}>
          {salons.length === 0 ? (
            <>
              <Empty icon="map-pin" title={t('admin.noSalons')} text={t('admin.noSalonsText')} />
              <Button title={t('admin.seedDemo')} variant="secondary" icon="download" onPress={seed} loading={seeding} />
            </>
          ) : null}
          {salons.map((s) => {
            const team = managers.filter((m) => m.salonId === s.id);
            return (
              <Card key={s.id} style={{ marginBottom: 14 }}>
                <View style={styles.row}>
                  <Photo photoId={s.photoId} fallback={s.image} style={styles.thumb} contentFit="cover" />
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text variant="heading" numberOfLines={1}>
                      {s.name}
                    </Text>
                    <Text variant="small" color={colors.muted} numberOfLines={1}>
                      {s.area || s.id}
                    </Text>
                    <Badge label={s.active ? t('admin.visible') : t('admin.hidden')} tone={s.active ? 'success' : 'neutral'} />
                  </View>
                </View>
                <Text variant="caption" color={colors.faint} style={{ marginTop: 14, marginBottom: 6 }}>
                  {t('admin.managers')}
                </Text>
                {team.length === 0 ? (
                  <Text variant="small" color={colors.muted}>
                    {t('admin.noManager')}
                  </Text>
                ) : (
                  team.map((m) => (
                    <View key={m.id} style={styles.manager}>
                      <Text variant="small" style={{ flex: 1 }} numberOfLines={1}>
                        {m.email}
                      </Text>
                      <Button title={t('admin.remove')} variant="ghost" onPress={() => remove(m)} style={{ height: 36 }} />
                    </View>
                  ))
                )}
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                  <Button title={t('admin.addManager')} variant="secondary" icon="user-plus" onPress={() => (setErr(''), setEmail(''), setAssignFor(s))} style={{ flex: 1, height: 44 }} />
                  <Button
                    title={t('admin.manage')}
                    icon="settings"
                    onPress={() => {
                      setSalon(s.id);
                      router.push('/admin/salon');
                    }}
                    style={{ flex: 1, height: 44 }}
                  />
                </View>
              </Card>
            );
          })}
        </View>
      </ScrollView>

      <Sheet visible={creating} onClose={() => setCreating(false)} title={t('admin.newSalon')}>
        <Input label={t('admin.salonName')} value={name} onChangeText={setName} error={err} autoCapitalize="words" />
        <Text variant="small" color={colors.muted} style={{ marginBottom: 16 }}>
          {t('admin.newSalonHint', { id: salonSlug(name) || '…' })}
        </Text>
        <Button title={t('admin.create')} onPress={create} loading={busy} />
      </Sheet>

      <Sheet visible={!!assignFor} onClose={() => setAssignFor(null)} title={t('admin.addManagerTo', { salon: assignFor?.name ?? '' })}>
        <Input label={t('auth.email')} icon="mail" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" error={err} />
        <Text variant="small" color={colors.muted} style={{ marginBottom: 16 }}>
          {t('admin.addManagerHint')}
        </Text>
        <Button title={t('admin.appoint')} onPress={assign} loading={busy} />
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  thumb: { width: 64, height: 64, borderRadius: radius.md },
  manager: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
