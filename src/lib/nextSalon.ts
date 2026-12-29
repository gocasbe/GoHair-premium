import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Salon visé par un QR code scanné avant d'avoir un compte (mymfc.be/welcome?salon=<id>) :
 * gardé sur l'appareil pendant l'inscription / la connexion, puis le client arrive sur sa fiche.
 */
const KEY = 'next_salon';
const VALID = /^[a-z0-9-]{1,40}$/;

export const isSalonId = (v: unknown): v is string => typeof v === 'string' && VALID.test(v);

export async function rememberSalon(id: string): Promise<void> {
  if (isSalonId(id)) await AsyncStorage.setItem(KEY, id).catch(() => {});
}

/** Lit puis oublie le salon visé (une seule redirection). */
export async function takeNextSalon(): Promise<string | null> {
  const id = await AsyncStorage.getItem(KEY).catch(() => null);
  if (id) await AsyncStorage.removeItem(KEY).catch(() => {});
  return isSalonId(id) ? id : null;
}

/** Page d'arrivée d'un client après connexion : le salon du QR code, sinon l'accueil. */
export async function clientHome(): Promise<string> {
  const id = await takeNextSalon();
  return id ? `/salon/${id}` : '/home';
}
