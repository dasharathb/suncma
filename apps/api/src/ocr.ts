import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { createWorker, PSM, type Worker } from "tesseract.js";
import { AppError, badRequest } from "./errors.ts";
import type { OcrLine } from "./receipt.ts";

// The language data ships with the app, so scanning works without internet access.
const langPath = join(dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");

// Photos are handled one at a time, on one thread and with nothing cached, so several arriving together fit in a 512 MB server.
sharp.cache(false);
sharp.concurrency(1);
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

let worker: Promise<Worker> | null = null;

async function getWorker(): Promise<Worker> {
  worker ??= (async () => {
    const w = await createWorker("eng", 1, { langPath, cacheMethod: "none", errorHandler: () => {} });
    await w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    return w;
  })();
  worker.catch(() => { worker = null; });
  return worker;
}

/** Straightens, shrinks and re-encodes a photo. Also proves the bytes really are an image. */
export async function normalisePhoto(input: Buffer): Promise<Buffer> {
  try {
    return await inTurn(() => sharp(input, { limitInputPixels: 60_000_000 }).rotate()
      .resize({ width: 2400, height: 6000, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer());
  } catch {
    throw badRequest("That file is not a photo we can read. Use a JPEG or PNG.", "bad_image");
  }
}

/** Joins two photos of one receipt into a single picture, one under the other. */
export function joinPhotos(top: Buffer, bottom: Buffer): Promise<Buffer> {
  return inTurn(async () => {
    const sizes = [await sharp(top).metadata(), await sharp(bottom).metadata()];
    const ratio = sizes.reduce((sum, s) => sum + s.height / s.width, 0);
    const width = Math.floor(Math.min(1600, ...sizes.map((s) => s.width), 12_000 / ratio)); // keeps many parts within a safe size
    const a = await sharp(top).resize({ width }).jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    const b = await sharp(bottom).resize({ width }).jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    return sharp({ create: { width, height: a.info.height + b.info.height, channels: 3, background: "#000" } })
      .composite([{ input: a.data, left: 0, top: 0 }, { input: b.data, left: 0, top: a.info.height }]).jpeg({ quality: 82 }).toBuffer();
  });
}

export async function readLines(photo: Buffer): Promise<OcrLine[]> {
  let result;
  try {
    result = await inTurn(async () => {
      const { width = 0 } = await sharp(photo).metadata();
      const prepared = await sharp(photo).greyscale()
        .resize({ width: Math.min(2400, Math.max(1400, width)), kernel: "cubic" }).normalise().sharpen().png().toBuffer();
      try {
        return await (await getWorker()).recognize(prepared, {}, { blocks: true, text: false });
      } finally {
        await stopOcr(); // the reader never gives memory back while it runs, and starting it again takes under a second
      }
    });
  } catch (e) {
    console.error("OCR failed", e);
    throw new AppError(500, "ocr_failed", "The photo could not be read. Try again.");
  }
  return (result.data.blocks ?? []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines)
    .map((l) => ({ words: l.words.map((w) => ({ text: w.text, confidence: w.confidence })) }));
}

export async function stopOcr(): Promise<void> {
  if (worker) await (await worker.catch(() => null))?.terminate();
  worker = null;
}
