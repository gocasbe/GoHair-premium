import AsyncStorage from '@react-native-async-storage/async-storage';
import type { FirebaseApp } from 'firebase/app';
import * as FirebaseAuth from 'firebase/auth';
import type { Auth, Persistence } from 'firebase/auth';

/**
 * iOS / Android : sans persistance explicite, Firebase garde la session en mémoire
 * et le client doit se reconnecter à chaque lancement de l'app.
 * `getReactNativePersistence` n'existe que dans la version React Native du SDK
 * (celle que Metro charge), d'où l'absence de type dans les définitions par défaut.
 */
const { getReactNativePersistence } = FirebaseAuth as unknown as {
  getReactNativePersistence: (storage: typeof AsyncStorage) => Persistence;
};

export function createAuth(app: FirebaseApp): Auth {
  try {
    return FirebaseAuth.initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) });
  } catch {
    return FirebaseAuth.getAuth(app); // déjà initialisé (rechargement à chaud)
  }
}
