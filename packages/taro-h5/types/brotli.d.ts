declare module 'brotli/dec/streams' {
  export class BrotliInput {
    constructor(buffer: Uint8Array)
  }
  export class BrotliOutput {
    constructor(buffer: Uint8Array)
    buffer: Uint8Array
    pos: number
  }
}

declare module 'brotli/dec/decode' {
  import type { BrotliInput, BrotliOutput } from 'brotli/dec/streams'
  export function BrotliDecompress(input: BrotliInput, output: BrotliOutput): void
}
