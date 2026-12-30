import { Directory, File, Paths } from "expo-file-system";
import * as Crypto from "expo-crypto";

export function photosDir() {
  const dir = new Directory(Paths.document, "photos");
  if (!dir.exists) {
    dir.create({ idempotent: true });
  }
  return dir;
}

export function photoFile(name: string) {
  return new File(photosDir(), name);
}

export async function sha256File(file: File): Promise<string> {
  const bytes = await file.bytes();
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
