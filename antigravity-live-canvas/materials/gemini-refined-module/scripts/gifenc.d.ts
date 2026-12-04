declare module 'gifenc' {
  const gifenc: {
    GIFEncoder: () => {
      writeFrame: (
        index: Uint8Array,
        width: number,
        height: number,
        options?: {
          palette?: number[][];
          delay?: number;
          transparent?: boolean;
          transparentIndex?: number;
          dispose?: number;
          repeat?: number;
        }
      ) => void;
      finish: () => void;
      bytes: () => Uint8Array;
    };
    quantize: (data: Uint8Array, maxColors: number, opts?: { format?: string }) => number[][];
    applyPalette: (data: Uint8Array, palette: number[][], format?: string) => Uint8Array;
  };
  export default gifenc;
}
