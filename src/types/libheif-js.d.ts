declare module "libheif-js/wasm-bundle" {
  interface HeifPixels {
    data: Uint8ClampedArray;
    width: number;
    height: number;
  }

  interface HeifImageHandle {
    get_width(): number;
    get_height(): number;
    is_primary?(): boolean;
    has_alpha_channel?(): boolean;
    display(target: HeifPixels, callback: (result: HeifPixels | null) => void): void;
    free?(): void;
  }

  interface HeifDecoderInstance {
    decode(source: Uint8Array): HeifImageHandle[];
  }

  const libheif: {
    HeifDecoder: new () => HeifDecoderInstance;
  };

  export = libheif;
}
