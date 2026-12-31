import * as THREE from 'three';

/**
 * Binary assets ship as base64 text (`<name>.b64`) because the GitHub
 * push route used for this repo only accepts UTF-8 files (same reason
 * the Apex car models are split into text parts). Decoding happens
 * once at load; if no .b64 sibling exists (local dev drop), the raw
 * binary URL is fetched directly.
 */
export async function fetchBinaryAsset(
  url: string,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const res = await fetch(`${url}.b64`, { signal });
  if (!res.ok) {
    const raw = await fetch(url, { signal });
    if (!raw.ok) throw new Error(`${url} ${raw.status}`);
    return raw.arrayBuffer();
  }
  const text = (await res.text()).replace(/\s+/g, '');
  const bin = atob(text);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export async function loadBinaryTexture(
  url: string,
  signal?: AbortSignal
): Promise<THREE.Texture> {
  const buf = await fetchBinaryAsset(url, signal);
  const mime = url.endsWith('.webp') ? 'image/webp' : 'application/octet-stream';
  const objectUrl = URL.createObjectURL(new Blob([buf], { type: mime }));
  try {
    return await new THREE.TextureLoader().loadAsync(objectUrl);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
