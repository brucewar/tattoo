import coverUrl from './cover.png';

export { coverUrl };
export const assetPrefix = 'tattoo:demo:asset:';
export const coverId = '00000000-0000-4000-8000-000000000001';

export function demoAssetUrl(id: string, storage?: Pick<Storage, 'getItem'>): string | null {
  if (id === coverId) return coverUrl;
  try {
    const data = (storage ?? localStorage).getItem(`${assetPrefix}${id}`);
    if (data && /^data:image\/(png|jpeg);base64,/.test(data)) return data;
  } catch {
    // Local storage may be unavailable for this tab.
  }
  return null;
}
