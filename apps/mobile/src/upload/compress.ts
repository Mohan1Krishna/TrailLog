import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { photoFile, sha256File } from "../storage/files";

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.7;

export async function persistAndCompress(sourceUri: string, photoId: string) {
  const original = photoFile(`${photoId}-original.jpg`);
  const compressed = photoFile(`${photoId}.jpg`);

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
