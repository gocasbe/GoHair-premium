import { Feather } from '@expo/vector-icons';
import dayjs from 'dayjs';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Card, Chip, Empty, Header, Input } from '@/components/ui/Primitives';
import { Text } from '@/components/ui/Text';
import { L, coveredTimes, endTime, fitsBeforeClosing, fmtTime, hoursOn, slotsOn, worksOn } from '@/lib/data';
import { useI18n } from '@/lib/i18n';
import { SlotTakenError, getContact, saveContact } from '@/lib/firestore';
import { auth } from '@/lib/firebase';
import { validPhone } from '@/lib/phone';
import { store, useSalon, useSalonCatalog, useSalonDaySlots, useStore } from '@/lib/store';
import { InstallBanner } from '@/components/InstallBanner';
import { MonthCalendar } from '@/components/MonthCalendar';
import { colors, radius, shadow } from '@/lib/theme';

/** Réservation possible sur les 3 prochains mois (bandeau des jours ou calendrier du mois). */
const DAYS = 90;
const DAY_W = 72; // largeur d'un jour + espace du bandeau

/**
 * Tunnel de réservation en 3 étapes : 1 créneau → 2 récapitulatif & paiement → 3 confirmation.
 * Les prestations sont déjà choisies sur la fiche salon : aucune saisie inutile.
 */
export default function BookingScreen() {
  const { salon: salonId, services: ids, id: editingId } = useLocalSearchParams<{ salon: string; services: string; id?: string }>();
  const { t, lang, money } = useI18n();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const salon = useSalon(salonId);
  const salonsLoaded = useStore((s) => s.salonsLoaded);
  const { services: allServices, staff: team } = useSalonCatalog(salonId);
  const bookings = useStore((s) => s.bookings);

  const chosen = useMemo(() => allServices.filter((s) => (ids ?? '').split(',').includes(s.id)), [allServices, ids]);
  const total = chosen.reduce((n, s) => n + s.price, 0);
  /** Durée totale : le rendez-vous bloque autant de créneaux de 30 min que nécessaire. */
  const duration = chosen.reduce((n, s) => n + s.duration, 0);

  /** Modification d'un rendez-vous existant (bouton « Modifier » de Mes réservations). */
  const editing = useMemo(() => bookings.find((b) => b.id === editingId), [bookings, editingId]);
  const [step, setStep] = useState(0);
  const days = useMemo(() => Array.from({ length: DAYS }, (_, i) => dayjs().add(i, 'day').format('YYYY-MM-DD')), []);
  /** Jour fermé : horaires du salon, fermeture exceptionnelle (congés, jours fériés). */
  const closed = (d: string) => !salon || !hoursOn(salon, d);
  const [picked, setPicked] = useState<string | null>(editing?.date ?? null);
  // par défaut : aujourd'hui, ou le premier jour d'ouverture
  const day = picked ?? days.find((d) => !closed(d)) ?? days[0];
  const [time, setTime] = useState<string | null>(editing?.time ?? null);
  const [staffId, setStaffId] = useState<string | null>(editing?.staffId ?? null);
  const [pay, setPay] = useState<'onsite' | 'card'>(editing?.pay ?? 'onsite');
  const [note, setNote] = useState('');
  const [name, setName] = useState(editing?.name ?? '');
  const [phone, setPhone] = useState(editing?.phone ?? '');
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  /**
   * Coordonnées demandées une seule fois : à la première réservation, elles sont enregistrées
   * dans le profil ; ensuite elles sont reprises et affichées en résumé (bouton « Modifier »).
   */
  const [saved, setSaved] = useState<{ name: string; phone: string } | null>(null);
  const [editContact, setEditContact] = useState(false);
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    getContact(uid)
      .then((c) => {
        const ok = c.name && c.name.trim().length >= 2 && c.phone && validPhone(c.phone) ? { name: c.name.trim(), phone: c.phone } : null;
        if (ok) setSaved(ok);
        // modification d'un rendez-vous : on garde ses coordonnées ; sinon on préremplit
        if (!editing) {
          if (c.name) setName((v) => v || c.name!);
          if (c.phone) setPhone((v) => v || c.phone!);
        }
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const compact = !!saved && !editContact && !editing && name === saved.name && phone === saved.phone;
  const [saving, setSaving] = useState(false);
  const { slots } = useSalonDaySlots(salonId, day);
  /** Équipe présente ce jour-là (active et pas en absence). */
  const staff = team.filter((m) => worksOn(m, day));
  const hours = salon ? hoursOn(salon, day) : null;
  const daySlots = salon ? slotsOn(salon, day) : [];

  /**
   * Coiffeur·ses encore libres à cette heure (le/la choisi·e, ou toute l'équipe si « peu importe »).
   * Le créneau du rendez-vous en cours de modification ne compte pas comme pris.
   */
  const freeStaff = (slot: string) => {
    const times = new Set(coveredTimes(slot, duration));
    const busy = new Set(slots.filter((l) => times.has(l.time) && l.bookingId !== editingId).map((l) => l.staffId));
    return (staffId ? [staffId] : staff.map((m) => m.id)).filter((id) => !busy.has(id));
  };
  /** créneau indisponible : passé, finirait après la fermeture, ou aucun·e coiffeur·se libre sur toute la durée */
  const taken = (slot: string) => {
    if (day === dayjs().format('YYYY-MM-DD') && slot <= dayjs().format('HH:mm')) return true;
    if (!hours || !fitsBeforeClosing(slot, duration, hours.close)) return true;
    return freeStaff(slot).length === 0;
  };
  const free = daySlots.filter((s) => !taken(s));
  const morning = daySlots.filter((s) => s < '12:00');
  const afternoon = daySlots.filter((s) => s >= '12:00');

  // si le créneau choisi devient indisponible (changement de jour / coiffeur), on le désélectionne
  const [view, setView] = useState<'days' | 'month'>('days');
  const [month, setMonth] = useState((editing?.date ?? dayjs().format('YYYY-MM-DD')).slice(0, 7));
  const strip = useRef<ScrollViewInstance>(null);
  const pickDay = (d: string) => {
    setMonth(d.slice(0, 7));
    setPicked(d);
    setTime(null);
    // le/la coiffeur·se choisi·e est absent·e ce jour-là : retour à « peu importe »
    if (staffId && !team.some((m) => m.id === staffId && worksOn(m, d))) setStaffId(null);
  };
  const pickStaff = (id: string | null) => {
    setStaffId(id);
    setTime(null);
  };

  // le bandeau suit le jour choisi (depuis le calendrier du mois, ou à l'ouverture en modification)
  useEffect(() => {
    if (view !== 'days') return;
    const i = days.indexOf(day);
    if (i > 0) strip.current?.scrollTo({ x: Math.max(0, (i - 1) * DAY_W), animated: true });
  }, [day, view, days]);

  const back = () => (step === 0 || step === 2 ? (router.canGoBack() ? router.back() : router.replace('/home')) : setStep(step - 1));
  const next = () => {
    // un autre client peut avoir pris le créneau entre-temps (mise à jour Firestore en direct)
    if (step === 0 && (!time || taken(time))) return toast(t('book.needTime'), 'error');
    setStep(step + 1);
  };

  const confirm = async () => {
    if (!time || saving || !salon) return;
    // le salon doit pouvoir joindre le client (téléphone + nom)
    const phoneOk = validPhone(phone);
    const e = {
      name: name.trim().length >= 2 ? undefined : t('book.needName'),
      phone: phoneOk ? undefined : t('book.needPhone'),
    };
    setErrors(e);
    if (e.name || !phoneOk) {
      setEditContact(true);
      return;
    }
    setPhone(phoneOk);
    setSaving(true);
    // profil mis à jour pour les prochaines réservations (sans bloquer la réservation en cas d'échec)
    const uid = auth.currentUser?.uid;
    if (uid && (saved?.name !== name.trim() || saved?.phone !== phoneOk)) {
      saveContact(uid, { name: name.trim(), phone: phoneOk })
        .then(() => setSaved({ name: name.trim(), phone: phoneOk }))
        .catch((err) => console.warn('saveContact failed:', err));
    }
    try {
      if (editingId) {
        await store.editBooking(editingId, {
          date: day,
          time,
          serviceIds: chosen.map((s) => s.id),
          total,
          duration,
          pay,
          name: name.trim(),
          phone: phoneOk,
          customer: name.trim(),
        }, freeStaff(time));
        setStep(2);
        return;
      }
      await store.addBooking({
        salonId: salon.id,
        customer: name.trim(),
        name: name.trim(),
        phone: phoneOk,
        serviceIds: chosen.map((s) => s.id),
        date: day,
        time,
        status: 'pending',
        total,
        duration,
        pay,
      }, freeStaff(time));
      // le rappel de la veille est programmé par la synchronisation des rappels (store), à partir de Firestore
      setStep(2);
    } catch (error) {
      if (error instanceof SlotTakenError) {
        // pris entre-temps par un autre client : retour au choix du créneau
        setTime(null);
        setStep(0);
        toast(t('book.slotTaken'), 'error');
        return;
      }
      console.error('addBooking failed:', error);
      toast(t('book.error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!salon) {
    return (
      <View style={{ flex: 1, paddingTop: insets.top }}>
        <Header title={t('book.title')} />
        {salonsLoaded ? <Empty icon="map-pin" title={t('salon.notFound')} text={t('salon.notFoundText')} /> : null}
      </View>
    );
  }

  const when = `${dayjs(day).format('dddd D MMMM')} · ${time ? `${fmtTime(time, lang)} – ${fmtTime(endTime(time, duration), lang)}` : ''}`;

  return (
    <View style={{ flex: 1 }}>
      {step < 2 ? <Header title={t('book.title')} onBack={back} /> : <View style={{ height: insets.top + 24 }} />}
      {step < 2 ? <Progress step={step} labels={[t('book.step1'), t('book.step2'), t('book.step3')]} /> : null}

      {step === 0 && (
        <>
          <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 140 }} showsVerticalScrollIndicator={false}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text variant="title" style={{ flex: 1 }}>
                {t('book.pickDate')}
              </Text>
              <Chip label={t('planning.week')} selected={view === 'days'} onPress={() => setView('days')} />
              <Chip label={t('planning.month')} icon="calendar" selected={view === 'month'} onPress={() => setView('month')} />
            </View>
            {view === 'month' ? (
              <View style={{ marginTop: 14 }}>
                <MonthCalendar
                  month={month}
                  onMonth={setMonth}
                  selected={day}
                  onSelect={pickDay}
                  closedOn={closed}
                  disabledOn={(key) => !days.includes(key) || closed(key)}
                  min={days[0].slice(0, 7)}
                  max={days[days.length - 1].slice(0, 7)}
                  labels={{ prev: t('planning.prev'), next: t('planning.next') }}
                />
              </View>
            ) : (
            <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20, marginTop: 14 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 10 }}>
              {days.map((key) => {
                const d = dayjs(key);
                const on = key === day;
                const off = closed(key);
                return (
                  <Pressable
                    key={key}
                    disabled={off}
                    onPress={() => pickDay(key)}
                    accessibilityRole="button"
                    accessibilityLabel={`${d.format('dddd D MMMM')}${off ? ` · ${t('salon.closed')}` : ''}`}
                    accessibilityState={{ selected: on, disabled: off }}
                    style={[styles.day, off && { opacity: 0.4 }, on && { backgroundColor: colors.accent, borderColor: colors.accent }]}
                  >
                    <Text variant="caption" color={on ? 'rgba(255,255,255,0.8)' : colors.muted} style={{ fontSize: 10 }}>
                      {d.format('ddd')}
                    </Text>
                    <Text variant="title" color={on ? '#fff' : colors.ink}>
                      {d.format('D')}
                    </Text>
                    {off ? (
                      <Text variant="caption" color={colors.muted} style={{ fontSize: 9 }}>
                        {t('salon.closed')}
                      </Text>
                    ) : d.date() === 1 || key === days[0] ? (
                      <Text variant="caption" color={on ? 'rgba(255,255,255,0.8)' : colors.accent} style={{ fontSize: 9 }}>
                        {d.format('MMM')}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
            )}

            <Text variant="title" style={{ marginTop: 28 }}>
              {t('book.stylist')}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20, marginTop: 14 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 8 }}>
              <Chip label={t('book.any')} icon="users" selected={staffId === null} onPress={() => pickStaff(null)} />
              {staff.map((m) => (
                <Chip key={m.id} label={m.name.split(' ')[0]} selected={staffId === m.id} onPress={() => pickStaff(m.id)} />
              ))}
            </ScrollView>

            <Text variant="title" style={{ marginTop: 28 }}>
              {t('book.pickTime')}
            </Text>
            {free.length === 0 ? (
              <Text color={colors.muted} style={{ marginTop: 14 }}>
                {hours ? t('book.noSlots') : t('book.closedDay')}
              </Text>
            ) : (
              [[t('book.morning'), morning], [t('book.afternoon'), afternoon]].map(([label, slots]) => (
                <View key={label as string}>
                  <Text variant="caption" color={colors.faint} style={{ marginTop: 18, marginBottom: 10 }}>
                    {label as string}
                  </Text>
                  <View style={styles.slots}>
                    {(slots as string[]).map((s) => {
                      const off = taken(s);
                      const on = time === s;
                      return (
                        <Pressable key={s} disabled={off} onPress={() => setTime(s)} accessibilityRole="button" accessibilityState={{ selected: on, disabled: off }} style={[styles.slot, off && { opacity: 0.35 }, on && { backgroundColor: colors.ink, borderColor: colors.ink }]}>
                          <Text variant="small" weight="bold" color={on ? '#fff' : colors.ink} style={off ? { textDecorationLine: 'line-through' } : undefined}>
                            {fmtTime(s, lang)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))
            )}
          </ScrollView>
          <Footer insets={insets.bottom}>
            <Button title={t('book.next')} size="lg" iconRight="arrow-right" onPress={next} style={{ flex: 1, opacity: time ? 1 : 0.6 }} />
          </Footer>
        </>
      )}

      {step === 1 && (
        <>
          <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 160 }} showsVerticalScrollIndicator={false}>
            <Text variant="title">{t('book.recap')}</Text>
            <Card style={{ marginTop: 14, gap: 14 }}>
              <Line icon="calendar" label={t('book.when')} value={when} />
              <Line icon="map-pin" label={t('book.where')} value={`${salon.name} — ${salon.address}`} />
              <View style={{ height: 1, backgroundColor: colors.line }} />
              <Text variant="caption" color={colors.faint}>
                {t('book.what')}
              </Text>
              {chosen.map((s) => (
                <View key={s.id} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ flex: 1 }}>{L(s.name, lang)}</Text>
                  <Text weight="bold">{money(s.price)}</Text>
                </View>
              ))}
              <View style={{ height: 1, backgroundColor: colors.line }} />
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text variant="heading">{t('book.total')}</Text>
                <Text variant="title">{money(total)}</Text>
              </View>
            </Card>

            <Text variant="title" style={{ marginTop: 28, marginBottom: 6 }}>
              {t('book.contact')}
            </Text>
            <Text variant="small" color={colors.muted} style={{ marginBottom: 14 }}>
              {t('book.contactHint')}
            </Text>
            {compact ? (
              <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Feather name="user-check" size={20} color={colors.accent} />
                <View style={{ flex: 1 }}>
                  <Text weight="bold">{name}</Text>
                  <Text variant="small" color={colors.muted}>
                    {phone}
                  </Text>
                </View>
                <Pressable onPress={() => setEditContact(true)} accessibilityRole="button" hitSlop={10}>
                  <Text variant="small" weight="bold" color={colors.accent}>
                    {t('book.editContact')}
                  </Text>
                </Pressable>
              </Card>
            ) : (
              <>
                <Input label={t('book.name')} icon="user" value={name} onChangeText={setName} autoCapitalize="words" placeholder="Camille Martin" error={errors.name} />
                <Input
                  label={t('book.phone')}
                  icon="phone"
                  value={phone}
                  onChangeText={(v) => {
                    setPhone(v);
                    if (errors.phone && validPhone(v)) setErrors((x) => ({ ...x, phone: undefined }));
                  }}
                  onBlur={() => phone.trim() && setErrors((x) => ({ ...x, phone: validPhone(phone) ? undefined : t('book.needPhone') }))}
                  keyboardType="phone-pad"
                  autoComplete="tel"
                  placeholder="0470 12 34 56"
                  error={errors.phone}
                />
                {!saved ? (
                  <Text variant="small" color={colors.faint} style={{ marginTop: -4 }}>
                    {t('book.contactSaved')}
                  </Text>
                ) : null}
              </>
            )}

            <Text variant="title" style={{ marginTop: 28, marginBottom: 14 }}>
              {t('book.payment')}
            </Text>
            {([['onsite', 'credit-card', 'book.onsite', 'book.onsiteHint'], ['card', 'lock', 'book.card', 'book.cardHint']] as const).map(([k, icon, label, hint]) => (
              <Pressable key={k} onPress={() => setPay(k)} accessibilityRole="radio" accessibilityState={{ checked: pay === k }} style={[styles.pay, pay === k && { borderColor: colors.accent }]}>
                <Feather name={icon === 'credit-card' ? 'home' : icon} size={20} color={pay === k ? colors.accent : colors.muted} />
                <View style={{ flex: 1 }}>
                  <Text weight="bold">{t(label)}</Text>
                  <Text variant="small" color={colors.muted}>
                    {t(hint)}
                  </Text>
                </View>
                <View style={[styles.radio, pay === k && { borderColor: colors.accent }]}>{pay === k ? <View style={styles.dot} /> : null}</View>
              </Pressable>
            ))}
            <View style={{ marginTop: 10 }}>
              <Input value={note} onChangeText={setNote} placeholder={t('book.note')} multiline style={{ paddingVertical: 12 }} />
            </View>
          </ScrollView>
          <Footer insets={insets.bottom}>
            <View style={{ flex: 1 }}>
              <Button title={t('book.confirm', { amount: money(total) })} size="lg" icon="check" onPress={confirm} loading={saving} />
              <Text variant="small" color={colors.muted} align="center" style={{ marginTop: 8 }}>
                {t('book.free')}
              </Text>
            </View>
          </Footer>
        </>
      )}

      {step === 2 && (
        <View style={{ flex: 1, padding: 24, paddingBottom: insets.bottom + 24 }}>
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Tick />
            <Text variant="display" align="center" style={{ marginTop: 28 }}>
              {t('book.doneTitle')}
            </Text>
            <Text color={colors.muted} align="center" style={{ marginTop: 8, maxWidth: 320 }}>
              {t('book.doneSub')}
            </Text>
            <Card style={{ alignSelf: 'stretch', marginTop: 28, gap: 12 }}>
              <Line icon="calendar" label={t('book.when')} value={when} />
              <Line icon="map-pin" label={t('book.where')} value={salon.name} />
              <Line icon="scissors" label={t('book.what')} value={chosen.map((s) => L(s.name, lang)).join(' · ')} />
            </Card>
            <View style={{ alignSelf: 'stretch', marginTop: 16 }}>
              <InstallBanner dismissible={false} offerKey="gohair-install-offered" />
            </View>
          </View>
          <Button title={t('book.viewBookings')} size="lg" onPress={() => router.replace('/bookings')} />
          <Button title={t('book.home')} variant="ghost" onPress={() => router.replace('/home')} style={{ marginTop: 6 }} />
        </View>
      )}
    </View>
  );
}

function Progress({ step, labels }: { step: number; labels: string[] }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 20, marginTop: 4 }}>
      {labels.map((l, i) => (
        <View key={l} style={{ flex: 1 }}>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: i <= step ? colors.accent : colors.line }} />
          <Text variant="small" weight={i === step ? 'bold' : 'regular'} color={i <= step ? colors.ink : colors.faint} style={{ marginTop: 6, fontSize: 12 }}>
            {i + 1}. {l}
          </Text>
        </View>
      ))}
    </View>
  );
}

function Line({ icon, label, value }: { icon: keyof typeof Feather.glyphMap; label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
      <View style={styles.lineIcon}>
        <Feather name={icon} size={16} color={colors.accent} />
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="small" color={colors.muted}>
          {label}
        </Text>
        <Text weight="semibold" style={{ textTransform: 'none' }}>
          {value}
        </Text>
      </View>
    </View>
  );
}

function Footer({ children, insets }: { children: React.ReactNode; insets: number }) {
  return <View style={[styles.footer, shadow.lift, { paddingBottom: insets + 14 }]}>{children}</View>;
}

/** Coche animée de confirmation (ressort + halo). */
function Tick() {
  const [scale] = useState(() => new Animated.Value(0.4));
  const [halo] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.parallel([Animated.spring(scale, { toValue: 1, friction: 5, useNativeDriver: true }), Animated.timing(halo, { toValue: 1, duration: 600, useNativeDriver: true })]).start();
  }, [scale, halo]);
  return (
    <Animated.View style={{ width: 120, height: 120, borderRadius: 60, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center', opacity: halo, transform: [{ scale }] }}>
      <View style={{ width: 76, height: 76, borderRadius: 38, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
        <Feather name="check" size={40} color="#fff" />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  day: { width: 62, height: 78, borderRadius: 20, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  slot: { minWidth: 88, height: 44, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  pay: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.surface, marginBottom: 10 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  lineIcon: { width: 32, height: 32, borderRadius: 10, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', paddingHorizontal: 20, paddingTop: 14, backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
});
