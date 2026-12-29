import QRCode from 'qrcode';
import React, { useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Feedback';
import { Card } from '@/components/ui/Primitives';
import { Text } from '@/components/ui/Text';
import { useI18n } from '@/lib/i18n';
import { colors } from '@/lib/theme';

const isWeb = Platform.OS === 'web' && typeof window !== 'undefined';
const INK = '#12201E';

/** Lien du QR code : page d'accueil publique, qui mène à la fiche du salon (après inscription si besoin). */
export const salonLink = (salonId: string) => `${isWeb ? window.location.origin : 'https://mymfc.be'}/welcome?salon=${encodeURIComponent(salonId)}`;

/** QR code dessiné en vues (aucune dépendance native) : une ligne = des carrés contigus fusionnés. */
function QrView({ value, size }: { value: string; size: number }) {
  const rows = useMemo(() => {
    const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const n = modules.size;
    const out: { y: number; x: number; w: number }[] = [];
    for (let y = 0; y < n; y++) {
      let x = 0;
      while (x < n) {
        if (!modules.get(x, y)) {
          x++;
          continue;
        }
        const start = x;
        while (x < n && modules.get(x, y)) x++;
        out.push({ y, x: start, w: x - start });
      }
    }
    return { n, out };
  }, [value]);
  const quiet = 2; // marge blanche autour du code, indispensable à la lecture
  const cell = size / (rows.n + quiet * 2);
  return (
    <View style={{ width: size, height: size, backgroundColor: '#fff' }} accessibilityRole="image" accessibilityLabel={value}>
      {rows.out.map((r, i) => (
        <View key={i} style={{ position: 'absolute', left: (r.x + quiet) * cell, top: (r.y + quiet) * cell, width: r.w * cell + 0.5, height: cell + 0.5, backgroundColor: INK }} />
      ))}
    </View>
  );
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Carte « QR code du salon » de l'espace gérant : aperçu, affiche A4 à imprimer, PNG, lien. */
export function SalonQr({ salonId, salonName }: { salonId: string; salonName: string }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const link = salonLink(salonId);

  const png = () => QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 2, width: 1200, color: { dark: INK, light: '#FFFFFF' } });

  const download = async () => {
    const a = document.createElement('a');
    a.href = await png();
    a.download = `qr-${salonId}.png`;
    a.click();
  };

  /** Affiche A4 dans une nouvelle fenêtre, puis la boîte d'impression du navigateur (ou « Enregistrer en PDF »). */
  const print = async () => {
    const qr = await png();
    const w = window.open('', '_blank');
    if (!w) return toast(t('admin.saveError'), 'error');
    w.document.write(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${escape(salonName)} — QR</title>
<style>
@page { size: A4; margin: 0 }
* { box-sizing: border-box; margin: 0 }
body { font-family: 'Nunito', 'Segoe UI', Arial, sans-serif; color: ${INK}; background: #FBFAF8; }
.page { width: 210mm; height: 297mm; padding: 22mm 20mm; display: flex; flex-direction: column; align-items: center; text-align: center; }
.brand { font-size: 13pt; letter-spacing: 4pt; text-transform: uppercase; color: #2E6F65; font-weight: 700; }
h1 { font-size: 34pt; margin-top: 10mm; line-height: 1.1; }
.salon { font-size: 22pt; color: #B8935A; font-weight: 700; margin-top: 4mm; }
.sub { font-size: 15pt; color: #5B6866; margin-top: 3mm; }
.qr { width: 120mm; height: 120mm; margin-top: 12mm; padding: 6mm; background: #fff; border-radius: 8mm; box-shadow: 0 2mm 8mm rgba(18,32,30,.12); }
.qr img { width: 100%; height: 100%; }
.scan { font-size: 16pt; font-weight: 700; margin-top: 10mm; }
.steps { font-size: 12.5pt; color: #5B6866; margin-top: 4mm; max-width: 150mm; line-height: 1.45; }
.url { font-size: 11pt; color: #2E6F65; margin-top: auto; }
</style></head><body><div class="page">
<div class="brand">GoHair</div>
<h1>${escape(t('qr.poster.title'))}</h1>
<div class="salon">${escape(salonName)}</div>
<div class="sub">${escape(t('qr.poster.sub'))}</div>
<div class="qr"><img src="${qr}" alt=""></div>
<div class="scan">📱 ${escape(t('qr.poster.scan'))}</div>
<div class="steps">${escape(t('qr.poster.steps'))}</div>
<div class="url">${escape(link.replace(/^https?:\/\//, ''))}</div>
</div><script>window.onload = () => setTimeout(() => window.print(), 300);</script></body></html>`);
    w.document.close();
  };

  const copy = () =>
    navigator.clipboard
      .writeText(link)
      .then(() => toast(t('qr.copied'), 'success'))
      .catch(() => toast(t('admin.saveError'), 'error'));

  return (
    <Card style={{ gap: 12 }}>
      <Text variant="heading">{t('qr.title')}</Text>
      <Text variant="small" color={colors.muted}>
        {t('qr.text')}
      </Text>
      <View style={styles.preview}>
        <QrView value={link} size={180} />
      </View>
      <Text variant="small" color={colors.accent} align="center" selectable>
        {link.replace(/^https?:\/\//, '')}
      </Text>
      {isWeb ? (
        <View style={{ gap: 8 }}>
          <Button title={t('qr.print')} icon="printer" onPress={print} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title={t('qr.download')} variant="secondary" icon="download" style={{ flex: 1 }} onPress={download} />
            <Button title={t('qr.copy')} variant="secondary" icon="link" style={{ flex: 1 }} onPress={copy} />
          </View>
        </View>
      ) : (
        <Text variant="small" color={colors.faint}>
          {t('qr.webOnly')}
        </Text>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  preview: { alignSelf: 'center', padding: 8, borderRadius: 16, backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line },
});
