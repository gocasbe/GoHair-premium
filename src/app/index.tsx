import { Redirect } from 'expo-router';
import { useSession } from '@/lib/session';

/** Aiguillage : visiteur → bienvenue, gérant ou super-admin → /admin, client → accueil. */
export default function Index() {
  const { uid, isStaff } = useSession();
  if (!uid) return <Redirect href="/welcome" />;
  return <Redirect href={isStaff ? '/admin' : '/home'} />;
}
