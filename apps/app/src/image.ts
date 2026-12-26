/** Shrinks a photo in the browser. Uploads stay small on store Wi-Fi, and camera metadata is dropped. */
export async function shrink(source: Blob, maxSide: number, square = false): Promise<Blob> {
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error("That file is not a photo this device can open"); });
    const w = img.naturalWidth, h = img.naturalHeight;
    const side = Math.min(w, h);
    const [sw, sh] = square ? [side, side] : [w, h];
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(sw * scale), height: Math.round(sh * scale) });
    canvas.getContext("2d")!.drawImage(img, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
    return await toJpeg(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const toJpeg = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The photo could not be processed"))), "image/jpeg", 0.88));

export const toDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
