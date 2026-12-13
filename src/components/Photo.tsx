import { Image, type ImageProps, type ImageSource } from 'expo-image';
import React from 'react';
import { usePhoto } from '@/lib/photos';

/** Image d'un salon ou d'une prestation : photo envoyée par le gérant, sinon visuel par défaut. */
export function Photo({ photoId, fallback, ...rest }: Omit<ImageProps, 'source'> & { photoId?: string | null; fallback: ImageSource }) {
  const source = usePhoto(photoId, fallback);
  return <Image source={source} {...rest} />;
}
