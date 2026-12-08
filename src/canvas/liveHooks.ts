import type { PenKind, StrokeObj } from '@/lib/types';

/**
 * Optional tap on the pen. InkCanvas calls these while a stroke is being written so a live session can stream it as it
 * happens. Nothing here stores anything: it is a one-way feed of the samples the canvas already has in memory.
 */
export interface LiveInkHooks {
  /** a stroke started. `d` holds its first sample(s). */
  begin(head: { id: string; pen: PenKind; color: string; size: number; opacity: number; gain: number }, d: LiveInkData): void;
  /** the arrays in `d` have grown (read from where you stopped last time) */
  points(id: string, d: LiveInkData): void;
  /** the pen lifted. `full` = the points changed retroactively (straightened highlight, patched pressure): resend them all. */
  end(stroke: StrokeObj, d: LiveInkData, full: boolean): void;
  /** the stroke was abandoned (e.g. a second finger turned it into a pinch) */
  cancel(id: string): void;
}
/** parallel arrays: points = [x, y, pressure, …] · t = ms since the stroke began (1 per point) · tilt = [tiltX, tiltY, …] degrees (2 per point) */
export interface LiveInkData { points: number[]; t: number[]; tilt: number[] }
