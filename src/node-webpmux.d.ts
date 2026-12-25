declare module 'node-webpmux' {
  class WebpImage {
    exif: Buffer | null;
    load(data: Buffer | string): Promise<void>;
    save(path: string | null): Promise<Buffer>;
  }

  const webp: {
    Image: typeof WebpImage;
  };
  export default webp;
}
