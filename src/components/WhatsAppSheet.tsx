import { Feather, FontAwesome } from '@expo/vector-icons';
import dayjs from 'dayjs';
import React from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useToast } from '@/components/ui/Feedback';
import { Badge } from '@/components/ui/Primitives';
import { Sheet } from '@/components/ui/Sheet';
import { Text } from '@/components/ui/Text';
import { Booking, fmtTime } from '@/lib/data';
import { useI18n } from '@/lib/i18n';
import { whatsappUrl } from '@/lib/phone';
import { colors, radius } from '@/lib/theme';

/** Messages types, dans l'ordre d'affichage. Le texte vient des traductions : admin.wa.<id>.label / .text */
const TEMPLATES = ['confirm', 'reminder', 'late', 'reschedule', 'thanks', 'free'] as const;
type Template = (typeof TEMPLATES)[number];
const ICONS: Record<Template, keyof typeof Feather.glyphMap> = {
  confirm: 'check-circle',
  reminder: 'bell',
  late: 'clock',
  reschedule: 'calendar',
  thanks: 'heart',
  free: 'edit-3',
};

/** Message le plus utile selon l'état du rendez-vous : mis en tête et marqué « suggéré ». */
function suggested(b: Booking): Template {
  if (b.status === 'pending') return 'confirm';
  if (b.status === 'done') return 'thanks';
  const at = dayjs(`${b.date}T${b.time}`);
  if (b.status === 'confirmed' && at.isAfter(dayjs()) && at.diff(dayjs(), 'hour') < 3) return 'late';
  if (b.status === 'confirmed') return 'reminder';
  return 'free';
}

/**
 * Choix d'un message WhatsApp prérempli pour un client.
 * Le message reste modifiable dans WhatsApp avant l'envoi.
 */
export function WhatsAppSheet({ booking: b, customer, salon, maps, review, phone, onClose }: { booking: Booking; customer: string; salon: string; maps: string | null; review: string | null; phone: string; onClose: () => void }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const first = suggested(b);
  const order = [first, ...TEMPLATES.filter((k) => k !== first)];
  const vars = { name: customer.split(' ')[0], salon, date: dayjs(b.date).format('dddd D MMMM'), time: fmtTime(b.time, lang) };
  /** Lien ajouté en fin de message : itinéraire pour le rappel, avis Google pour le remerciement. */
  const extra: Partial<Record<Template, { text: string; hint: string; icon: keyof typeof Feather.glyphMap }>> = {
    ...(maps ? { reminder: { text: t('admin.wa.route', { url: maps }), hint: t('admin.wa.withMaps'), icon: 'map-pin' } } : {}),
    ...(review ? { thanks: { text: t('admin.wa.review', { url: review }), hint: t('admin.wa.withReview'), icon: 'star' } } : {}),
  };
  const message = (k: Template) => t(`admin.wa.${k}.text`, vars) + (extra[k] ? `\n\n${extra[k].text}` : '');

  const send = (k: Template) => {
    const url = whatsappUrl(phone, message(k));
    if (!url) return toast(t('admin.waError'), 'error');
    onClose();
    Linking.openURL(url).catch(() => toast(t('admin.waError'), 'error'));
  };

  return (
    <Sheet visible onClose={onClose} title={t('admin.waTitle', { name: customer })}>
      <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 10 }} showsVerticalScrollIndicator={false}>
        {order.map((k) => (
          <Pressable key={k} onPress={() => send(k)} accessibilityRole="button" accessibilityLabel={t(`admin.wa.${k}.label`)} style={({ pressed }) => [styles.option, k === first && styles.optionFirst, pressed && { opacity: 0.7 }]}>
            <View style={styles.icon}>
              <Feather name={ICONS[k]} size={17} color={colors.accent} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text weight="bold">{t(`admin.wa.${k}.label`)}</Text>
                {k === first ? <Badge label={t('admin.waSuggested')} tone="success" /> : null}
              </View>
              <Text variant="small" color={colors.muted} numberOfLines={2}>
                {t(`admin.wa.${k}.text`, vars)}
              </Text>
              {extra[k] ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }}>
                  <Feather name={extra[k].icon} size={12} color={colors.accent} />
                  <Text variant="small" weight="semibold" color={colors.accent} style={{ fontSize: 12 }}>
                    {extra[k].hint}
                  </Text>
                </View>
              ) : null}
            </View>
            <FontAwesome name="whatsapp" size={20} color="#1FA855" />
          </Pressable>
        ))}
      </ScrollView>
      <Text variant="small" color={colors.faint} align="center" style={{ marginTop: 12 }}>
        {t('admin.waHint')}
      </Text>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  optionFirst: { borderColor: '#1FA855', borderWidth: 1.5 },
  icon: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' },
});
