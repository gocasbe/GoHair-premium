import { 
  createUserWithEmailAndPassword, 
  signInWithEmailAndPassword, 
  signInWithPopup, 
  GoogleAuthProvider, 
  sendEmailVerification,
  sendPasswordResetEmail,
  onAuthStateChanged,
  signOut as firebaseSignOut,
  User,
  UserCredential
} from 'firebase/auth';
import { doc, setDoc, getDoc } from 'firebase/firestore';
import { Platform } from 'react-native';
import { auth, db } from './firebase';

/** client · admin = gérant d'un salon (salonId) · superadmin = GOCAS, tous les salons. */
export type Role = 'client' | 'admin' | 'superadmin';

/** Salon géré par défaut par un ancien compte gérant (avant le multi-salons, sans salonId). */
export const LEGACY_SALON_ID = 'studio-lumiere';

/** Lit le rôle (et le salon géré) dans Firestore ; 'client' par défaut (document absent ou erreur réseau). */
async function fetchRole(uid: string): Promise<{ role: Role; salonId: string | null }> {
  try {
    const data = (await getDoc(doc(db, 'users', uid))).data();
    if (data?.role === 'superadmin') return { role: 'superadmin', salonId: null };
    if (data?.role === 'admin') return { role: 'admin', salonId: typeof data.salonId === 'string' ? data.salonId : LEGACY_SALON_ID };
    return { role: 'client', salonId: null };
  } catch (e) {
    console.warn('Unable to read user role:', e);
    return { role: 'client', salonId: null };
  }
}

/**
 * Crée le profil Firestore s'il manque (inscription interrompue, ancien bug de casse de l'e-mail) :
 * sans lui, le super-admin ne retrouve pas le compte pour le nommer gérant. Ne bloque jamais la connexion.
 */
async function ensureProfile(user: User): Promise<void> {
  try {
    const ref = doc(db, 'users', user.uid);
    if ((await getDoc(ref)).exists() || !user.email) return;
    await setDoc(ref, { email: user.email, role: 'client', createdAt: new Date().toISOString() });
  } catch (e) {
    console.warn('Unable to create user profile:', e);
  }
}

/** Clé de traduction lisible pour une erreur Firebase Auth. */
export function authErrorKey(error: unknown, fallback: string): string {
  const code = (error as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/email-already-in-use': return 'auth.err.emailInUse';
    case 'auth/invalid-email': return 'auth.invalidEmail';
    case 'auth/weak-password': return 'auth.shortPassword';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found': return 'auth.err.wrongCredentials';
    case 'auth/too-many-requests': return 'auth.err.tooMany';
    case 'auth/network-request-failed': return 'auth.err.network';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request': return 'auth.err.popupClosed';
    case 'auth/user-disabled': return 'auth.err.disabled';
    default: return fallback;
  }
}

/**
 * Message d'erreur affiché à l'utilisateur. Pour une erreur non prévue, le code est ajouté
 * entre parenthèses (ex. « Erreur de connexion (permission-denied) ») : sans lui, impossible
 * de diagnostiquer un échec signalé par un client.
 */
export function authErrorText(t: (key: string) => string, error: unknown, fallback: string): string {
  const key = authErrorKey(error, fallback);
  const code = (error as { code?: string })?.code;
  return key === fallback && code ? `${t(key)} (${code})` : t(key);
}

/** Firebase compare les e-mails sans tenir compte de la casse et les enregistre en minuscules. */
const normalizeEmail = (email: string) => email.trim().toLowerCase();

export interface AuthUser {
  uid: string;
  email: string;
  role: Role;
  /** Salon géré (rôle admin uniquement). */
  salonId: string | null;
  emailVerified: boolean;
}

/**
 * Créer un compte utilisateur avec email/mot de passe
 * Envoie un email de validation automatiquement
 * Le rôle est toujours 'client' par défaut (les admins sont créés manuellement)
 */
export async function registerWithEmail(email: string, password: string, name?: string): Promise<AuthUser> {
  const userCredential: UserCredential = await createUserWithEmailAndPassword(auth, normalizeEmail(email), password);

  // Sauvegarder le profil dans Firestore (rôle toujours 'client'). L'e-mail doit être celui du
  // jeton (en minuscules) : les règles le vérifient, une majuscule faisait échouer l'inscription.
  const role: Role = 'client';
  await setDoc(doc(db, 'users', userCredential.user.uid), {
    email: userCredential.user.email ?? normalizeEmail(email),
    ...(name ? { name } : {}),
    role,
    createdAt: new Date().toISOString()
  });

  // Email de validation : un échec d'envoi ne doit pas faire échouer l'inscription (le compte existe déjà)
  await sendEmailVerification(userCredential.user).catch((e) => console.warn('sendEmailVerification failed:', e));
  
  return {
    uid: userCredential.user.uid,
    email: userCredential.user.email!,
    role,
    salonId: null,
    emailVerified: userCredential.user.emailVerified
  };
}

/**
 * Connecter un utilisateur avec email/mot de passe
 */
export async function signInWithEmail(email: string, password: string): Promise<AuthUser> {
  const userCredential: UserCredential = await signInWithEmailAndPassword(auth, normalizeEmail(email), password);

  await ensureProfile(userCredential.user);
  const { role, salonId } = await fetchRole(userCredential.user.uid);
  
  return {
    uid: userCredential.user.uid,
    email: userCredential.user.email!,
    role,
    salonId,
    emailVerified: userCredential.user.emailVerified
  };
}

/**
 * signInWithPopup ne fonctionne que sur le web. Sur iOS/Android il faut un
 * module natif (dev build) — pas encore configuré, donc le bouton est masqué.
 */
export const googleSignInAvailable = Platform.OS === 'web';

/**
 * Connecter un utilisateur avec Google
 */
export async function signInWithGoogle(): Promise<AuthUser> {
  if (!googleSignInAvailable) throw new Error('Google sign-in is only available on web for now');
  const provider = new GoogleAuthProvider();
  const userCredential: UserCredential = await signInWithPopup(auth, provider);
  
  // Vérifier si l'utilisateur existe déjà dans Firestore
  const userDoc = await getDoc(doc(db, 'users', userCredential.user.uid));
  
  let role: Role = 'client';
  let salonId: string | null = null;
  if (!userDoc.exists()) {
    // Nouvel utilisateur, créer le document
    role = 'client';
    await setDoc(doc(db, 'users', userCredential.user.uid), {
      email: userCredential.user.email,
      role,
      createdAt: new Date().toISOString()
    });
  } else {
    ({ role, salonId } = await fetchRole(userCredential.user.uid));
  }
  
  return {
    uid: userCredential.user.uid,
    email: userCredential.user.email!,
    role,
    salonId,
    emailVerified: userCredential.user.emailVerified
  };
}

/**
 * Envoyer un email de réinitialisation du mot de passe
 */
export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email);
}

/**
 * Renvoyer l'email de validation
 */
export async function resendVerificationEmail(): Promise<void> {
  const user = auth.currentUser;
  if (user) {
    await sendEmailVerification(user);
  }
}

/**
 * Déconnexion
 */
export async function signOut(): Promise<void> {
  await firebaseSignOut(auth);
}

/**
 * Observer les changements d'authentification
 */
export function onAuthStateChange(callback: (user: AuthUser | null) => void): () => void {
  return onAuthStateChanged(auth, async (firebaseUser: User | null) => {
    if (firebaseUser) {
      const { role, salonId } = await fetchRole(firebaseUser.uid);
      callback({
        uid: firebaseUser.uid,
        email: firebaseUser.email ?? '',
        role,
        salonId,
        emailVerified: firebaseUser.emailVerified
      });
    } else {
      callback(null);
    }
  });
}
