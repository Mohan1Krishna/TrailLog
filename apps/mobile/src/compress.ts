import { Directory, File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as Crypto from "expo-crypto";

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.7;

function photosDir() {
  const dir = new Directory(Paths.document, "photos");
  if (!dir.exists) {
    dir.create({ idempotent: true });
  }
  return dir;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function sha256File(file: File): Promise<string> {
  const bytes = await file.bytes();
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function persistAndCompress(sourceUri: string, photoId: string) {
  const dir = photosDir();
  const original = new File(dir, `${photoId}-original.jpg`);
  const compressed = new File(dir, `${photoId}.jpg`);

  const source = new File(sourceUri);
  await source.copy(original);

  const probe = await ImageManipulator.manipulate(original.uri, {
    maxWidth: MAX_EDGE,
    maxHeight: MAX_EDGE,
  }).renderAsync();
  const context = ImageManipulator.manipulate(original.uri, {
    maxWidth: MAX_EDGE,
    maxHeight: MAX_EDGE,
  });
  if (probe.width >= probe.height) {
    context.resize({ width: Math.min(MAX_EDGE, probe.width) });
  } else {
    context.resize({ height: Math.min(MAX_EDGE, probe.height) });
  }
  const rendered = await context.renderAsync();
  const result = await rendered.saveAsync({
    format: SaveFormat.JPEG,
    compress: JPEG_QUALITY,
  });

  const tmp = new File(result.uri);
  await tmp.copy(compressed);

  return {
    originalUri: original.uri,
    compressedUri: compressed.uri,
    originalBytes: original.size,
    compressedBytes: compressed.size,
    sha256: await sha256File(compressed),
  };
}
