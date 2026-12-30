import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InstallBanner } from '@/components/InstallBanner';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { Button } from '@/components/ui/Button';
import { Avatar, Badge, Card, Input, Toggle } from '@/components/ui/Primitives';
import { useToast } from '@/components/ui/Feedback';
import { Text } from '@/components/ui/Text';
import { useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { resyncReminders, useStore } from '@/lib/store';
import { getNotificationPreferences, setNotificationPreferences, type NotificationPreferences } from '@/lib/notifications';
import { disablePush, enablePush, getPushStatus, updatePushPrefs, type PushStatus } from '@/lib/push';
import { colors } from '@/lib/theme';
import { auth } from '@/lib/firebase';
import { getContact, saveContact } from '@/lib/firestore';
import { validPhone } from '@/lib/phone';

/** Compte : identité, chiffres clés, réglages (langue, notifications), déconnexion. */
export default function Account() {
  const { t, lang } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { email, isStaff, signOut } = useSession();
  const bookings = useStore((s) => s.bookings);
  const favorites = useStore((s) => s.favorites);
  const [notificationPrefs, setNotificationPrefs] = useState<NotificationPreferences>({ promos: true, availability: true, reminders: true });
  const [push, setPush] = useState<PushStatus | null>(null);
  const [activating, setActivating] = useState(false);
  const mine = bookings.filter((b) => b.mine).length;
  const [contact, setContact] = useState<{ name: string; phone: string }>({ name: '', phone: '' });
  const name = contact.name || (email || 'client').split('@')[0].replace(/[._-]+/g, ' ');

  useEffect(() => {
    getNotificationPreferences().then(setNotificationPrefs).catch(() => {});
    const uid = auth.currentUser?.uid;
    if (uid) getContact(uid).then((c) => setContact({ name: c.name ?? '', phone: c.phone ?? '' })).catch(() => {});
    // pas de demande d'autorisation à l'ouverture : seulement quand le client touche « Activer »
    getPushStatus().then(setPush).catch(() => setPush('unsupported'));
  }, []);

  const activate = async () => {
    setActivating(true);
    try {
      const status = await enablePush({ promos: notificationPrefs.promos, availability: notificationPrefs.availability }, lang);
      setPush(status);
      if (status === 'on') {
        toast(t('push.enabled'), 'success');
        resyncReminders(); // l'autorisation permet maintenant de programmer les rappels
      }
    } catch (error) {
      console.error('enablePush failed:', error);
      toast(t('push.error'), 'error');
    } finally {
      setActivating(false);
    }
  };

  const updateNotificationPref = async (key: keyof NotificationPreferences, value: boolean) => {
    const updated = { ...notificationPrefs, [key]: value };
    setNotificationPrefs(updated);
    await setNotificationPreferences(updated);
    if (key === 'reminders') resyncReminders();
    else updatePushPrefs({ promos: updated.promos, availability: updated.availability }).catch(() => {});
  };

  const logout = async () => {
    router.replace('/welcome');
    await disablePush(); // avant la déconnexion : il faut être connecté pour supprimer l'inscription
    await signOut();
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, paddingTop: insets.top + 16, paddingBottom: 32 }}>
      <Text variant="display">{t('account.title')}</Text>
      <View style={styles.id}>
        <Avatar name={name} size={64} />
        <View style={{ flex: 1 }}>
          <Text variant="title" style={{ textTransform: 'capitalize' }}>
            {name}
          </Text>
          <Text color={colors.muted} numberOfLines={1}>
            {email}
          </Text>
        </View>
      </View>

      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Card style={styles.stat}>
          <Text variant="display">{mine}</Text>
          <Text variant="small" color={colors.muted}>
            {t('account.bookings')}
          </Text>
        </Card>
        <Card style={styles.stat}>
          <Text variant="display">{favorites.length}</Text>
          <Text variant="small" color={colors.muted}>
            {t('account.favorites')}
          </Text>
        </Card>
      </View>

      <InstallBanner dismissible={false} />

      {!isStaff ? (
        <>
          <Text variant="caption" color={colors.faint} style={{ marginTop: 28, marginBottom: 10 }}>
            {t('account.contact')}
          </Text>
          <ContactCard contact={contact} onSaved={setContact} />
        </>
      ) : null}

      <Text variant="caption" color={colors.faint} style={{ marginTop: 28, marginBottom: 10 }}>
        {t('account.settings')}
      </Text>
      <Card style={{ paddingVertical: 4 }}>
        <Row icon="globe" label={t('account.language')} right={<LanguageSwitch />} />
        <Row
          icon="bell"
          label={t('account.notifications')}
          hint={push && push !== 'on' && push !== 'off' ? t(`push.${push}`) : undefined}
          right={
            push === 'on' ? (
              <Badge label={t('push.on')} tone="success" />
            ) : push === 'off' ? (
              <Button title={t('push.enable')} onPress={activate} loading={activating} style={{ height: 36, paddingHorizontal: 14 }} />
            ) : null
          }
        />
        <Row icon="tag" label={t('account.promoNotifications')} right={<Toggle value={notificationPrefs.promos} onChange={(v) => updateNotificationPref('promos', v)} label={t('account.promoNotifications')} />} />
        <Row icon="clock" label={t('account.availabilityNotifications')} right={<Toggle value={notificationPrefs.availability} onChange={(v) => updateNotificationPref('availability', v)} label={t('account.availabilityNotifications')} />} />
        {Platform.OS !== 'web' ? <Row icon="alert-circle" label={t('account.reminderNotifications')} right={<Toggle value={notificationPrefs.reminders} onChange={(v) => updateNotificationPref('reminders', v)} label={t('account.reminderNotifications')} />} /> : null}
        {isStaff ? <Row icon="briefcase" label={t('admin.space')} onPress={() => router.push('/admin')} chevron last /> : <Row icon="help-circle" label={t('account.help')} chevron last />}
      </Card>

      <Button title={t('account.logout')} variant="secondary" icon="log-out" onPress={logout} style={{ marginTop: 28 }} />
    </ScrollView>
  );
}

/** « Mes coordonnées » : nom et téléphone utilisés pour les réservations (vérifiés, au format international). */
function ContactCard({ contact, onSaved }: { contact: { name: string; phone: string }; onSaved: (c: { name: string; phone: string }) => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  const [saving, setSaving] = useState(false);
  const empty = !contact.name && !contact.phone;

  const start = () => {
    setName(contact.name);
    setPhone(contact.phone);
    setErrors({});
    setEditing(true);
  };
  const save = async () => {
    const ok = validPhone(phone);
    const e = { name: name.trim().length >= 2 ? undefined : t('book.needName'), phone: ok ? undefined : t('book.needPhone') };
    setErrors(e);
    const uid = auth.currentUser?.uid;
    if (e.name || !ok || !uid) return;
    setSaving(true);
    try {
      await saveContact(uid, { name: name.trim(), phone: ok });
      onSaved({ name: name.trim(), phone: ok });
      setEditing(false);
      toast(t('account.contactSaved'), 'success');
    } catch {
      toast(t('admin.saveError'), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <Card style={{ gap: 4 }}>
        <Input label={t('book.name')} icon="user" value={name} onChangeText={setName} autoCapitalize="words" placeholder="Camille Martin" error={errors.name} />
        <Input label={t('book.phone')} icon="phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" placeholder="0470 12 34 56" error={errors.phone} />
        <Text variant="small" color={colors.muted} style={{ marginBottom: 8 }}>
          {t('account.contactHint')}
        </Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button title={t('cancel')} variant="secondary" style={{ flex: 1 }} onPress={() => setEditing(false)} />
          <Button title={t('save')} icon="check" style={{ flex: 1 }} loading={saving} onPress={save} />
        </View>
      </Card>
    );
  }
  return (
    <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Feather name={empty ? 'user-plus' : 'user-check'} size={20} color={colors.accent} />
      <View style={{ flex: 1 }}>
        {empty ? (
          <Text color={colors.muted}>{t('account.contactEmpty')}</Text>
        ) : (
          <>
            <Text weight="bold">{contact.name || '—'}</Text>
            <Text variant="small" color={contact.phone && validPhone(contact.phone) ? colors.muted : colors.danger}>
              {contact.phone ? (validPhone(contact.phone) ? contact.phone : `${contact.phone} · ${t('account.phoneInvalid')}`) : t('account.phoneMissing')}
            </Text>
          </>
        )}
      </View>
      <Pressable onPress={start} accessibilityRole="button" hitSlop={10}>
        <Text variant="small" weight="bold" color={colors.accent}>
          {empty ? t('add') : t('book.editContact')}
        </Text>
      </Pressable>
    </Card>
  );
}

function Row({ icon, label, hint, right, onPress, chevron, last }: { icon: keyof typeof Feather.glyphMap; label: string; hint?: string; right?: React.ReactNode; onPress?: () => void; chevron?: boolean; last?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={[styles.row, !last && { borderBottomWidth: 1, borderBottomColor: colors.line }]}>
      <Feather name={icon} size={19} color={colors.muted} />
      <View style={{ flex: 1, paddingVertical: hint ? 10 : 0 }}>
        <Text weight="semibold">{label}</Text>
        {hint ? (
          <Text variant="small" color={colors.muted}>
            {hint}
          </Text>
        ) : null}
      </View>
      {right}
      {chevron ? <Feather name="chevron-right" size={18} color={colors.faint} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  id: { flexDirection: 'row', alignItems: 'center', gap: 16, marginVertical: 24 },
  stat: { flex: 1, alignItems: 'flex-start' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56 },
});
