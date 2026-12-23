// Images: made small in the browser, checked again by the server, and shown only through the session of this person.
const MAX_SIDE = 1600;
const MAX_BYTES = 2 * 1024 * 1024;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

// Photos of a phone are often larger than the limit of the server
async function shrink(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file; // the server explains what is wrong with it
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= MAX_BYTES) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob || file), "image/webp", 0.85));
}

export function imagesOf(documentId, api) {
  const loaded = new Map();
  const path = `/documents/${documentId}/images`;
  return {
    load(id) {
      if (!loaded.has(id)) loaded.set(id, api("GET", `${path}/${id}`).then((blob) => URL.createObjectURL(blob)));
      return loaded.get(id);
    },
    async add(file) {
      const form = new FormData();
      form.append("file", await shrink(file), "image");
      return (await api("POST", path, form)).id;
    },
    close() {
      for (const address of loaded.values()) address.then(URL.revokeObjectURL, () => {});
    },
  };
}
