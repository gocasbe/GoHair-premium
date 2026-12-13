/**
 * Numéro au format international sans « + » ni espaces, comme l'attend wa.me.
 * Les numéros saisis en format national (0470…) sont considérés belges (+32).
 * Renvoie null si le numéro est trop court pour être valide.
 */
export function toInternational(phone: string, defaultCountry = '32'): string | null {
  const raw = phone.replace(/[^\d+]/g, '');
  let digits: string;
  if (raw.startsWith('+')) digits = raw.slice(1).replace(/\D/g, '');
  else if (raw.startsWith('00')) digits = raw.slice(2);
  else if (raw.startsWith('0')) digits = defaultCountry + raw.slice(1);
  else digits = raw;
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/** Lien WhatsApp avec message prérempli. */
export const whatsappUrl = (phone: string, message: string) => {
  const n = toInternational(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(message)}` : null;
};
