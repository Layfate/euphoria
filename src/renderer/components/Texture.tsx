import { memo, useMemo } from 'react';
import type { TextureId } from '../../shared/types';

/** Runtime-generated texture tiles: grain sits UNDER the UI (panels are translucent over it). */
function makeTile(kind: TextureId, dark: boolean): string | null {
  if (kind === 'none') return null;
  const size = kind === 'dither' ? 4 : 220;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  if (kind === 'dither') {
    const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    for (let i = 0; i < 16; i++) {
      const on = bayer[i] < 6;
      const v = dark ? 255 : 0;
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
      d[i * 4 + 3] = on ? 150 : 0;
    }
  } else if (kind === 'grain') {
    // fine film grain: per-pixel, mid-heavy distribution
    for (let i = 0; i < size * size; i++) {
      const r = (Math.random() + Math.random() + Math.random()) / 3; // ~gaussian
      const light = r > 0.5;
      const v = dark ? (light ? 255 : 0) : light ? 255 : 0;
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
      d[i * 4 + 3] = Math.min(255, Math.abs(r - 0.5) * 2 * 255 * (dark ? 1 : 0.8));
    }
  } else {
    // stochastic: coarser 2px cells with random intensity + occasional bright specks
    for (let y = 0; y < size; y += 2)
      for (let x = 0; x < size; x += 2) {
        const r = Math.random();
        const speck = Math.random() > 0.985;
        const v = speck ? (dark ? 255 : 0) : r > 0.5 ? 255 : 0;
        const a = speck ? 200 : Math.abs(r - 0.5) * 150;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const i = ((y + dy) * size + x + dx) * 4;
            d[i] = d[i + 1] = d[i + 2] = v;
            d[i + 3] = a;
          }
      }
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

/** `still` freezes the grain: moving it redraws the whole window ~12 times a second, which terminals need for typing. */
export const Texture = memo(function Texture({ kind, amount, dark, still }: { kind: TextureId; amount: number; dark: boolean; still: boolean }) {
  const url = useMemo(() => makeTile(kind, dark), [kind, dark]);
  // kept subtle: at 100% it is still a texture, not noise over the UI
  const opacity = kind === 'dither' ? 0.02 + amount * 0.06 : (dark ? 0.025 : 0.02) + amount * (dark ? 0.09 : 0.07);
  return (
    <div className="texture" aria-hidden>
      <div className="volumetric" />
      {url && (
        <div
          className={`grain grain-${kind}${still ? ' still' : ''}`}
          style={{ backgroundImage: `url(${url})`, opacity, backgroundSize: kind === 'dither' ? '8px 8px' : '220px 220px' }}
        />
      )}
    </div>
  );
});
