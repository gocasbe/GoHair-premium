import { Image } from 'expo-image';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { AdminTop } from '@/components/AdminTop';
import { DayPicker, upcoming } from '@/components/DayPicker';
import { Photo } from '@/components/Photo';
import { SalonQr } from '@/components/SalonQr';
import { PickSalon, SalonFilter, useAdminSalonId } from '@/components/SalonFilter';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Card, Chip, Input, Toggle } from '@/components/ui/Primitives';
import { Text } from '@/components/ui/Text';
import { Category, DEFAULT_HOURS, Salon, WEEKDAYS, WeekHours, Weekday } from '@/lib/data';
import { useI18n } from '@/lib/i18n';
import { pickPhoto, replacePhoto } from '@/lib/photos';
import { store, useSalon } from '@/lib/store';
import { FONT, colors, radius } from '@/lib/theme';

const CATS: Category[] = ['women', 'men', 'kids', 'care'];
/** Heure valide sur la grille de 30 min (contrôlée aussi par les règles Firestore). */
const HOUR = /^([01]\d|2[0-3]):(00|30)$/;

/** Fiche du salon : infos affichées aux clients, horaires, fermetures exceptionnelles, photo. */
export default function SalonSettings() {
  const salonId = useAdminSalonId();
  const salon = useSalon(salonId);
  const { t } = useI18n();
  if (!salonId) return <PickSalon title={t('admin.salon')} />;
  if (!salon) return <AdminTop title={t('admin.salon')} />;
  // la clé remet le formulaire à zéro quand le super-admin change de salon
  return <SalonForm key={salon.id} salon={salon} />;
}

type Hours = Record<Weekday, { on: boolean; open: string; close: string }>;
const toForm = (h: WeekHours | undefined): Hours =>
  Object.fromEntries(WEEKDAYS.map((d) => [d, { on: !!h?.[d], open: h?.[d]?.open ?? DEFAULT_HOURS['1']!.open, close: h?.[d]?.close ?? DEFAULT_HOURS['1']!.close }])) as Hours;

function SalonForm({ salon }: { salon: Salon }) {
  const { t } = useI18n();
  const toast = useToast();
  const [name, setName] = useState(salon.name);
  const [area, setArea] = useState(salon.area);
  const [address, setAddress] = useState(salon.address);
  const [tags, setTags] = useState<Category[]>(salon.tags);
  const [placeId, setPlaceId] = useState(salon.googlePlaceId ?? '');
  const [active, setActive] = useState(salon.active);
  const [hours, setHours] = useState<Hours>(() => toForm(salon.hours));
  const [closures, setClosures] = useState<string[]>(() => upcoming(salon.closures));
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);

  const setDay = (d: Weekday, patch: Partial<Hours[Weekday]>) => setHours((h) => ({ ...h, [d]: { ...h[d], ...patch } }));
  const badHours = WEEKDAYS.filter((d) => hours[d].on && (!HOUR.test(hours[d].open) || !HOUR.test(hours[d].close) || hours[d].open >= hours[d].close));

  const choosePhoto = async () => {
    setPicking(true);
    try {
      const p = await pickPhoto();
      if (p) setPhoto(p);
    } catch {
      toast(t('admin.photoError'), 'error');
    } finally {
      setPicking(false);
    }
  };

  const save = async () => {
    if (name.trim().length < 2) return toast(t('admin.needName'), 'error');
    if (badHours.length) return toast(t('admin.badHours', { day: t(`wd.${badHours[0]}`) }), 'error');
    setBusy(true);
    try {
      const photoId = photo ? await replacePhoto(salon.id, photo, salon.photoId) : (salon.photoId ?? null);
      await store.saveSalon(salon.id, {
        name: name.trim(),
        area: area.trim(),
        address: address.trim(),
        tags,
        googlePlaceId: placeId.trim(),
        active,
        hours: Object.fromEntries(WEEKDAYS.map((d) => [d, hours[d].on ? { open: hours[d].open, close: hours[d].close } : null])) as WeekHours,
        closures: upcoming(closures),
        photoId,
      });
      setPhoto(null);
      toast(t('admin.saved'), 'success');
    } catch (e) {
      console.error('Salon save failed:', e);
      toast(t('admin.saveError'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 48 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <AdminTop title={t('admin.salon')} subtitle={t('admin.salonSub')} />
      <SalonFilter all={false} />
      <View style={{ paddingHorizontal: 20, marginTop: 16, gap: 16 }}>
        <Card>
          <View style={styles.photo}>
            {photo ? (
              <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} contentFit="cover" />
            ) : (
              <Photo photoId={salon.photoId} fallback={salon.image} style={StyleSheet.absoluteFill} contentFit="cover" />
            )}
          </View>
          <Button title={t('admin.changePhoto')} variant="secondary" icon="image" onPress={choosePhoto} loading={picking} style={{ marginTop: 12 }} />
          <Text variant="small" color={colors.muted} style={{ marginTop: 8 }}>
            {t('admin.photoHint')}
          </Text>
        </Card>

        <Card>
          <Input label={t('admin.salonName')} value={name} onChangeText={setName} />
          <Input label={t('admin.salonArea')} value={area} onChangeText={setArea} placeholder="Mons centre" />
          <Input label={t('admin.salonAddress')} icon="map-pin" value={address} onChangeText={setAddress} placeholder="Rue de Nimy 12, 7000 Mons" />
          <Text variant="small" weight="semibold" color={colors.muted} style={{ marginBottom: 8 }}>
            {t('admin.category')}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
            {CATS.map((c) => (
              <Chip key={c} label={t(`cat.${c}`)} selected={tags.includes(c)} onPress={() => setTags((x) => (x.includes(c) ? x.filter((i) => i !== c) : [...x, c]))} />
            ))}
          </View>
          <Input label={t('admin.placeId')} value={placeId} onChangeText={setPlaceId} autoCapitalize="none" placeholder="ChIJ…" />
          <Text variant="small" color={colors.muted} style={{ marginTop: -6, marginBottom: 12 }}>
            {t('admin.placeIdHint')}
          </Text>
          <View style={styles.between}>
            <View style={{ flex: 1 }}>
              <Text weight="semibold">{t('admin.salonVisible')}</Text>
              <Text variant="small" color={colors.muted}>
                {t('admin.salonVisibleHint')}
              </Text>
            </View>
            <Toggle value={active} onChange={setActive} label={t('admin.salonVisible')} />
          </View>
        </Card>

        <Card>
          <Text variant="heading" style={{ marginBottom: 12 }}>
            {t('salon.hours')}
          </Text>
          {WEEKDAYS.map((d) => (
            <View key={d} style={styles.hourRow}>
              <Toggle value={hours[d].on} onChange={(on) => setDay(d, { on })} label={t(`wd.${d}`)} />
              <Text weight="semibold" color={badHours.includes(d) ? colors.danger : colors.ink} style={{ width: 84 }} numberOfLines={1}>
                {t(`wd.${d}`)}
              </Text>
              {hours[d].on ? (
                <View style={styles.times}>
                  <TimeInput value={hours[d].open} onChange={(open) => setDay(d, { open })} label={`${t(`wd.${d}`)} · ${t('admin.opens')}`} />
                  <Text color={colors.muted}>–</Text>
                  <TimeInput value={hours[d].close} onChange={(close) => setDay(d, { close })} label={`${t(`wd.${d}`)} · ${t('admin.closes')}`} />
                </View>
              ) : (
                <Text color={colors.muted}>{t('salon.closed')}</Text>
              )}
            </View>
          ))}
          <Text variant="small" color={colors.muted} style={{ marginTop: 4 }}>
            {t('admin.hoursHint')}
          </Text>
        </Card>

        <Card>
          <Text variant="heading">{t('admin.closures')}</Text>
          <Text variant="small" color={colors.muted} style={{ marginTop: 4, marginBottom: 10 }}>
            {t('admin.closuresHint')}
          </Text>
          <DayPicker value={closures} onChange={setClosures} days={120} label={t('admin.closures')} />
        </Card>

        <Button title={t('save')} size="lg" icon="check" onPress={save} loading={busy} />

        <SalonQr salonId={salon.id} salonName={salon.name} />
      </View>
    </ScrollView>
  );
}

function TimeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={(v) => {
          const digits = v.replace(/\D/g, '').slice(0, 4);
          onChange(digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits);
        }}
        keyboardType="number-pad"
        maxLength={5}
        placeholder="09:00"
        placeholderTextColor={colors.faint}
        style={styles.time}
      />
  );
}

const styles = StyleSheet.create({
  photo: { height: 170, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.line },
  between: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  hourRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  times: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  time: { flex: 1, minWidth: 0, height: 44, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.surface, textAlign: 'center', fontFamily: FONT.semibold, fontSize: 15, color: colors.ink },
});
