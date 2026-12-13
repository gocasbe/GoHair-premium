import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { SalonFilter, useSalonFilter } from '@/components/SalonFilter';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Card, Header, Input, Toggle } from '@/components/ui/Primitives';
import { Text } from '@/components/ui/Text';
import { useI18n } from '@/lib/i18n';
import { sendPush } from '@/lib/push';
import { salonName, store, useStore } from '@/lib/store';
import { colors } from '@/lib/theme';

/**
 * Promotions d'un salon : l'annonce est enregistrée dans Firestore (visible dans l'app des clients)
 * et envoyée en notification push aux clients du salon qui l'acceptent.
 * Super-admin sans salon choisi : annonce GoHair pour tous les clients.
 */
export default function AdminPromos() {
  const { t } = useI18n();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const { salonId, superadmin } = useSalonFilter();
  // gérant : ses promos uniquement ; super-admin : celles du salon choisi, ou toutes
  const promos = useStore((s) => s.promos).filter((p) => (superadmin && !salonId) || p.salonId === salonId);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  const publish = async () => {
    if (!title.trim() || !body.trim()) {
      toast(t('promos.needAll'), 'error');
      return;
    }
    setBusy(true);
    try {
      await store.publishPromo(salonId, title.trim(), body.trim());
      // la notification est un plus : un échec d'envoi ne remet pas en cause la publication
      const res = await sendPush('promos', title.trim(), body.trim(), salonId ? `/salon/${salonId}` : '/home', salonId ?? undefined).catch(() => null);
      toast(res ? t('promos.publishedPush', { n: res.sent }) : t('promos.publishedNoPush'), 'success');
      setTitle('');
      setBody('');
    } catch {
      toast(t('promos.publishError'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header onBack={() => router.back()} right={<LanguageSwitch />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <Text variant="display" style={{ marginTop: 12 }}>
          {t('promos.title')}
        </Text>
        <Text color={colors.muted} style={{ marginTop: 8, marginBottom: 12 }}>
          {salonId ? t('promos.subSalon', { salon: salonName(salonId) }) : t('promos.sub')}
        </Text>
        <View style={{ marginHorizontal: -20, marginBottom: 12 }}>
          <SalonFilter />
        </View>

        <Input label={t('promos.fieldTitle')} icon="tag" value={title} onChangeText={setTitle} placeholder={t('promos.titlePlaceholder')} />
        <Input label={t('promos.fieldBody')} icon="file-text" value={body} onChangeText={setBody} multiline numberOfLines={4} placeholder={t('promos.bodyPlaceholder')} style={{ minHeight: 100 }} />

        <Button title={t('promos.publish')} size="lg" onPress={publish} loading={busy} style={{ marginTop: 12 }} />

        <Text variant="heading" style={{ marginTop: 28, marginBottom: 12 }}>
          {t('promos.sent')}
        </Text>
        {promos.length === 0 ? (
          <Text color={colors.muted} variant="small">
            {t('promos.none')}
          </Text>
        ) : (
          promos.map((p) => (
            <Card key={p.id} style={{ marginBottom: 12 }}>
              <Text variant="heading">{p.title}</Text>
              <Text variant="small" color={colors.muted} style={{ marginTop: 4 }}>
                {p.body}
              </Text>
              <Text variant="caption" color={colors.faint} style={{ marginTop: 6 }}>
                {new Date(p.createdAt).toLocaleDateString()} · {p.active ? t('promos.online') : t('promos.offline')}
                {superadmin && !salonId ? ` · ${p.salonId ? salonName(p.salonId) : 'GoHair'}` : ''}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12, gap: 12 }}>
                <Toggle
                  value={p.active}
                  label={t('promos.online')}
                  onChange={(v) => store.setPromoActive(p.id, v).catch(() => toast(t('admin.saveError'), 'error'))}
                />
                <View style={{ flex: 1 }} />
                <Button title={t('delete')} variant="ghost" onPress={() => store.removePromo(p.id).catch(() => toast(t('admin.saveError'), 'error'))} />
              </View>
            </Card>
          ))
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
