// Unit conversions from the 24data guide. Game knots != real knots.
export const STUDS_PER_NM = 3307.14286;
export const FT_PER_STUD = 1.8372;
export const GAME_KT_TO_KT = 0.592172785;
/** Game knots -> studs/sec (in-game). Use for dead reckoning on groundSpeed. */
export const GAME_KT_TO_STUDS_S = 0.5442765;
export const KT_TO_STUDS_S = 0.918650795;

export interface XY {
  x: number;
  y: number;
}

export const studsToNM = (s: number) => s / STUDS_PER_NM;
export const gameKtToKt = (k: number) => k * GAME_KT_TO_KT;
export const distanceNM = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y) / STUDS_PER_NM;

/** Shortest-arc interpolation between two headings (degrees). */
export function lerpHeading(a: number, b: number, k: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return (a + d * k + 360) % 360;
}
