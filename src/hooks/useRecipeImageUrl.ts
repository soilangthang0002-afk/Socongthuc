import { useEffect, useState } from 'react';
import { imageRepository } from '../repositories/imageRepository';

export function useRecipeImageUrl(imageId: string | null | undefined): {
  url: string | null;
  loading: boolean;
} {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(imageId));

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    if (!imageId) {
      setUrl(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    imageRepository
      .getById(imageId)
      .then((record) => {
        if (!active) return;
        if (record && record.blob) {
          objectUrl = URL.createObjectURL(record.blob);
          setUrl(objectUrl);
        } else {
          setUrl(null);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setUrl(null);
        setLoading(false);
      });

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [imageId]);

  return { url, loading };
}
