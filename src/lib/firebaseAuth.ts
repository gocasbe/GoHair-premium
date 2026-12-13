import type { FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';

/** Web : Firebase garde la session dans IndexedDB par défaut. */
export const createAuth = (app: FirebaseApp): Auth => getAuth(app);
