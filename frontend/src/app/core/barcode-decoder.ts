/**
 * Reads a food barcode from a video frame or a still image. One pipeline for all three ways:
 * live camera (every ~200 ms), "Photo of barcode" and an uploaded image file.
 *
 * Order of attempts (the first one that finds a valid code wins):
 *  1. the browser's own BarcodeDetector, where it exists (Android/macOS Chrome): fast and good
 *  2. ZXing on the guide-box crop, scaled up 2x (small barcodes on a laptop webcam need this)
 *  3. ZXing on the full frame (the barcode is outside the box, e.g. an uploaded phone photo)
 *  4. ZXing on the guide-box area turned 90° (the package is held vertically)
 * ZXing is loaded with import() only when barcode mode opens (~400 KB, not in the first page load).
 */
import type { BrowserMultiFormatReader } from '@zxing/browser';

/** EAN-8, UPC-A (12), EAN-13, GTIN-14: the same rule as the backend. */
export const BARCODE_PATTERN = /^\d{8,14}$/;

/** The guide box drawn in the frame, as fractions of the frame (a wide box in the middle). */
export const GUIDE = { x: 0.1, y: 0.3, w: 0.8, h: 0.4 };

const CROP_SCALE = 2; // the crop is drawn 2x bigger...
const MAX_SIDE = 2400; // ...but never wider than this (a 1080p crop x2 would be slow to decode)
const FULL_MAX_SIDE = 1920; // big phone photos (4000 px) are shrunk: faster, still readable

type Source = CanvasImageSource;

export interface DecodeResult {
  code: string | null;
  method: string; // which attempt found it (for the console)
  reasons: string[]; // why each attempt failed (for the console)
}

/** Minimal typing: BarcodeDetector is not in TypeScript's DOM types yet. */
interface NativeDetector {
  detect(source: Source): Promise<{ rawValue: string }[]>;
}
const NATIVE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];

export class BarcodeDecoder {
  private canvas = document.createElement('canvas');
  // willReadFrequently: the browser keeps the pixels in memory, reading them every 200 ms is faster
  private ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;

  constructor(
    private zxing: BrowserMultiFormatReader,
    private native: NativeDetector | null,
  ) {}

  /** The browser's BarcodeDetector is used (shown in the console). */
  get hasNative(): boolean {
    return !!this.native;
  }

  /** width/height = the real pixel size of the source (video.videoWidth or image.width). */
  async decode(source: Source, width: number, height: number): Promise<DecodeResult> {
    const reasons: string[] = [];

    if (this.native) {
      try {
        const found = await this.native.detect(source);
        const code = found.map((b) => b.rawValue).find((v) => BARCODE_PATTERN.test(v));
        if (code) return { code, method: 'BarcodeDetector', reasons };
        reasons.push(found.length ? `BarcodeDetector: read ${found.map((b) => b.rawValue)} (not a food code)` : 'BarcodeDetector: nothing');
      } catch (e) {
        reasons.push(`BarcodeDetector error: ${e}`);
      }
    }

    // The guide box in pixels of this source
    const box = { x: GUIDE.x * width, y: GUIDE.y * height, w: GUIDE.w * width, h: GUIDE.h * height };
    // Same area turned 90°: a tall box in the middle (a vertical barcode fits in it)
    const tall = { w: Math.min(box.h, width), h: Math.min(box.w, height) };
    const vertical = { x: (width - tall.w) / 2, y: (height - tall.h) / 2, ...tall };

    const attempts: [string, () => void][] = [
      ['guide box x2', () => this.draw(source, box, Math.min(CROP_SCALE, MAX_SIDE / box.w), false)],
      ['full frame', () => this.draw(source, { x: 0, y: 0, w: width, h: height }, Math.min(1, FULL_MAX_SIDE / width), false)],
      ['guide box rotated 90°', () => this.draw(source, vertical, Math.min(CROP_SCALE, MAX_SIDE / vertical.h), true)],
    ];
    for (const [name, draw] of attempts) {
      draw();
      try {
        const text = quietZxing(() => this.zxing.decodeFromCanvas(this.canvas).getText());
        if (BARCODE_PATTERN.test(text)) return { code: text, method: `ZXing, ${name}`, reasons };
        reasons.push(`${name}: read "${text}" (not 8–14 digits)`);
      } catch (e) {
        // NotFoundException = no barcode seen; ChecksumException / FormatException = seen but blurry
        reasons.push(`${name}: ${(e as Error)?.name || e}`);
      }
    }
    return { code: null, method: '', reasons };
  }

  /** Copies one area of the source to the canvas, scaled, and turned 90° if asked. */
  private draw(source: Source, area: { x: number; y: number; w: number; h: number }, scale: number, rotate: boolean): void {
    const w = Math.max(1, Math.round(area.w * scale));
    const h = Math.max(1, Math.round(area.h * scale));
    this.canvas.width = rotate ? h : w;
    this.canvas.height = rotate ? w : h;
    this.ctx.save();
    if (rotate) {
      this.ctx.translate(h, 0);
      this.ctx.rotate(Math.PI / 2);
    }
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.drawImage(source, area.x, area.y, area.w, area.h, 0, 0, w, h);
    this.ctx.restore();
  }
}

/**
 * ZXing 0.23 prints a console.warn with a stack trace for every "no barcode here" (5 times a second
 * while scanning), which hides our own once-a-second log. We hide only that one message, and only
 * while ZXing runs (decodeFromCanvas is synchronous, so nothing else can log meanwhile).
 */
function quietZxing<T>(fn: () => T): T {
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('MultiFormatReader:')) return;
    warn(...args);
  };
  try {
    return fn();
  } finally {
    console.warn = warn;
  }
}

let decoder: Promise<BarcodeDecoder> | null = null;

/** Loads ZXing (once) and checks for the browser's BarcodeDetector. */
export function getBarcodeDecoder(): Promise<BarcodeDecoder> {
  decoder ??= createDecoder().catch((e) => {
    decoder = null; // e.g. no internet while loading the chunk: try again next time
    throw e;
  });
  return decoder;
}

async function createDecoder(): Promise<BarcodeDecoder> {
  const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
    import('@zxing/browser'),
    import('@zxing/library'),
  ]);
  const hints = new Map<number, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128]],
    [DecodeHintType.TRY_HARDER, true], // looks at more rows of the image: slower, finds more
  ]);
  const zxing = new BrowserMultiFormatReader(hints as never);
  return new BarcodeDecoder(zxing, await nativeDetector());
}

async function nativeDetector(): Promise<NativeDetector | null> {
  const Detector = (window as unknown as { BarcodeDetector?: any }).BarcodeDetector;
  if (!Detector) return null;
  try {
    // Chrome on Windows has the class but supports no formats: then we use ZXing only
    const supported: string[] = await Detector.getSupportedFormats();
    const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
    return formats.length ? new Detector({ formats }) : null;
  } catch {
    return null;
  }
}

/**
 * A still photo from the running camera at its full resolution. ImageCapture.takePhoto() (Chrome)
 * uses the sensor's photo resolution, often higher than the video; elsewhere we take the video frame.
 */
export async function takeStill(stream: MediaStream, video: HTMLVideoElement): Promise<ImageBitmap> {
  const track = stream.getVideoTracks()[0];
  if (track && 'ImageCapture' in window) {
    try {
      const blob = await new ImageCapture(track).takePhoto();
      return await createImageBitmap(blob);
    } catch {
      // some cameras refuse takePhoto(): fall back to the video frame
    }
  }
  return createImageBitmap(video);
}

/** A small JPEG of the frame where the barcode was found (shown frozen with the green box). */
export function snapshotUrl(source: Source, width: number, height: number): string | null {
  const scale = Math.min(1, 960 / width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}

/** Short beep + vibration (phones) when a barcode is found. Silent if the browser refuses. */
export function successFeedback(): void {
  navigator.vibrate?.(120);
  try {
    const audio = new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 1200;
    gain.gain.value = 0.08; // quiet
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.12);
    osc.onended = () => audio.close();
  } catch {
    // no sound: the green box is enough
  }
}
