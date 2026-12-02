/** Browser-backed offscreen canvas. A requested context can be unavailable. */
export interface H5OffscreenCanvas {
  width: number
  height: number
  createImage(): HTMLImageElement
  getContext(contextType: '2d'): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  getContext(contextType: 'webgl'): WebGLRenderingContext | null
  getContext(contextType: '2d' | 'webgl'): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | WebGLRenderingContext | null
}
