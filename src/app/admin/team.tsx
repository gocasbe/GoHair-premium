import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AdminTop } from '@/components/AdminTop';
import { DayPicker, upcoming } from '@/components/DayPicker';
import { PickSalon, SalonFilter, useAdminSalonId } from '@/components/SalonFilter';
import dayjs from 'dayjs';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Avatar, Badge, Input, Toggle } from '@/components/ui/Primitives';
import { Sheet } from '@/components/ui/Sheet';
import { Text } from '@/components/ui/Text';
import { L, Staff } from '@/lib/data';
import { useI18n } from '@/lib/i18n';
import { store, useSalonCatalog } from '@/lib/store';
import { colors, radius, shadow } from '@/lib/theme';

type Draft = { id: string | null; name: string; role: string; active: boolean; absences: string[] };

/** Gestion de l'équipe : disponibilité à la réservation, création / édition / suppression. */
export default function Team() {
  const salonId = useAdminSalonId();
  const { t } = useI18n();
  if (!salonId) return <PickSalon title={t('admin.team')} />;
  return <TeamOf salonId={salonId} />;
}

function TeamOf({ salonId }: { salonId: string }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const { staff } = useSalonCatalog(salonId);
  const today = dayjs().format('YYYY-MM-DD');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState('');

  const open = (s?: Staff) => {
    setErr('');
    setDraft(s ? { id: s.id, name: s.name, role: L(s.role, lang), active: s.active, absences: upcoming(s.absences) } : { id: null, name: '', role: '', active: true, absences: [] });
  };
  const save = () => {
    if (!draft) return;
    if (!draft.name.trim()) return setErr(t('admin.needName'));
    const prev = staff.find((s) => s.id === draft.id);
    store
      .upsertStaff(salonId, {
        id: draft.id ?? `e${Date.now()}`,
        name: draft.name.trim(),
        role: prev && L(prev.role, lang) === draft.role ? prev.role : { fr: draft.role.trim(), en: draft.role.trim() },
        active: draft.active,
        absences: upcoming(draft.absences),
      })
      .then(() => toast(t('admin.saved'), 'success'))
      .catch(() => toast(t('admin.saveError'), 'error'));
    setDraft(null);
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <AdminTop title={t('admin.team')} action={<Button title={t('add')} icon="plus" onPress={() => open()} style={{ height: 44 }} />} />
        <SalonFilter all={false} />
        <View style={{ paddingHorizontal: 20, marginTop: 18 }}>
          {staff.map((s) => (
            <Pressable key={s.id} onPress={() => open(s)} accessibilityRole="button" style={[styles.row, shadow.soft, !s.active && { opacity: 0.6 }]}>
              <Avatar name={s.name} size={52} tone={colors.goldSoft} color={colors.gold} />
              <View style={{ flex: 1 }}>
                <Text variant="heading" numberOfLines={1}>
                  {s.name}
                </Text>
                <Text variant="small" color={colors.muted} numberOfLines={1}>
                  {L(s.role, lang)}
                </Text>
                {(s.absences ?? []).includes(today) ? (
                  <View style={{ marginTop: 4 }}>
                    <Badge label={t('admin.absentToday')} tone="warning" />
                  </View>
                ) : upcoming(s.absences).length ? (
                  <Text variant="small" color={colors.muted} style={{ marginTop: 4 }}>
                    {t('admin.absences', { n: upcoming(s.absences).length })}
                  </Text>
                ) : null}
              </View>
              <Toggle value={s.active} onChange={(v) => store.upsertStaff(salonId, { ...s, active: v }).catch(() => toast(t('admin.saveError'), 'error'))} label={t('admin.available')} />
            </Pressable>
          ))}
        </View>
      </ScrollView>

      <Sheet visible={!!draft} onClose={() => setDraft(null)} title={draft?.id ? t('admin.editStaff') : t('admin.newStaff')}>
        {draft ? (
          <>
            <Input label={t('admin.staffName')} value={draft.name} onChangeText={(v) => setDraft({ ...draft, name: v })} error={err} autoCapitalize="words" />
            <Input label={t('admin.staffRole')} value={draft.role} onChangeText={(v) => setDraft({ ...draft, role: v })} />
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <Text weight="semibold">{t('admin.available')}</Text>
              <Toggle value={draft.active} onChange={(v) => setDraft({ ...draft, active: v })} label={t('admin.available')} />
            </View>
            <Text weight="semibold">{t('admin.absenceDays')}</Text>
            <Text variant="small" color={colors.muted} style={{ marginBottom: 8 }}>
              {t('admin.absenceHint')}
            </Text>
            <View style={{ marginBottom: 20 }}>
              <DayPicker value={draft.absences} onChange={(absences) => setDraft({ ...draft, absences })} label={t('admin.absenceDays')} />
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {draft.id ? (
                <Button
                  title={t('delete')}
                  variant="danger"
                  icon="trash-2"
                  onPress={() => {
                    store
                      .removeStaff(salonId, draft.id!)
                      .then(() => toast(t('admin.deleted'), 'success'))
                      .catch(() => toast(t('admin.saveError'), 'error'));
                    setDraft(null);
                  }}
                  style={{ flex: 1 }}
                />
              ) : null}
              <Button title={t('save')} onPress={save} style={{ flex: 1 }} />
            </View>
          </>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, backgroundColor: colors.surface, borderRadius: radius.md, marginBottom: 12 },
});
