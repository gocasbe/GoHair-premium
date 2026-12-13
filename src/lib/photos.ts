import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import type { ImageSource } from 'expo-image';
import { useEffect, useState } from 'react';
import { deletePhoto, loadPhoto, savePhoto } from './firestore';

/**
 * Photos des salons et prestations, stockées dans Firestore (pas de Firebase Storage : forfait gratuit).
 * L'image est réduite à 800 px de large et compressée en JPEG (~100 Ko) avant l'envoi ;
 * les règles Firestore refusent tout document photo de plus de 300 Ko.
 */
const MAX_WIDTH = 800;
const MAX_CHARS = 290_000;

/** Choisit une image dans la galerie et la compresse. null si annulé. */
export async function pickPhoto(): Promise<string | null> {
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [4, 3], quality: 1 });
  if (res.canceled || !res.assets?.[0]) return null;
  const asset = res.assets[0];
  for (const compress of [0.7, 0.5, 0.35]) {
    const ref = await ImageManipulator.manipulate(asset.uri)
      .resize({ width: Math.min(MAX_WIDTH, asset.width || MAX_WIDTH) })
      .renderAsync();
    const out = await ref.saveAsync({ base64: true, compress, format: SaveFormat.JPEG });
    const uri = `data:image/jpeg;base64,${out.base64}`;
    if (uri.length < MAX_CHARS) return uri;
  }
  throw new Error('photo-too-large');
}

/** Enregistre la photo du salon et supprime l'ancienne ; renvoie l'identifiant du document. */
export async function replacePhoto(salonId: string, data: string, previousId?: string | null): Promise<string> {
  const id = await savePhoto(salonId, data);
  cache.set(id, data);
  if (previousId) deletePhoto(previousId).catch(() => {});
  return id;
}

// Cache mémoire : une photo n'est téléchargée qu'une fois par session.
const cache = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
const fetchPhoto = (id: string) => {
  if (!pending.has(id))
    pending.set(
      id,
      loadPhoto(id)
        .catch(() => null)
        .then((data) => {
          cache.set(id, data);
          return data;
        }),
    );
  return pending.get(id)!;
};

/** Image à afficher : la photo envoyée si elle existe, sinon le visuel par défaut. */
export function usePhoto(photoId: string | null | undefined, fallback: ImageSource): ImageSource {
  const [data, setData] = useState<{ id: string; uri: string | null } | null>(null);
  useEffect(() => {
    if (!photoId || cache.has(photoId)) return;
    let live = true;
    fetchPhoto(photoId).then((uri) => live && setData({ id: photoId, uri }));
    return () => {
      live = false;
    };
  }, [photoId]);
  if (!photoId) return fallback;
  const uri = cache.get(photoId) ?? (data?.id === photoId ? data.uri : null);
  return uri ? { uri } : fallback;
}
