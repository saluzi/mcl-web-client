export type ResolvedTheme = 'light' | 'dark';

export interface Palette {
  body: number;
  bodyRoughness: number;
  bodyMetalness: number;
  edge: number;
  edgeOpacity: number;
  vertex: number;
  accent: number;
  hover: number;
  grid: number;
  gridCenter: number;
  gridOpacity: number;
  environmentIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  keyIntensity: number;
  fillIntensity: number;
  exposure: number;
}

export const PALETTES: Record<ResolvedTheme, Palette> = {
  light: {
    body: 0xd8dee8,
    bodyRoughness: 0.52,
    bodyMetalness: 0.06,
    edge: 0x46536a,
    edgeOpacity: 0.72,
    vertex: 0x5c6c85,
    accent: 0x4a63f5,
    hover: 0x7f92ff,
    grid: 0xc7d1de,
    gridCenter: 0x9dabc0,
    gridOpacity: 0.55,
    environmentIntensity: 0.5,
    hemiSky: 0xffffff,
    hemiGround: 0x9daabd,
    hemiIntensity: 0.5,
    keyIntensity: 2.15,
    fillIntensity: 0.75,
    exposure: 1,
  },
  dark: {
    body: 0x5d6b80,
    bodyRoughness: 0.46,
    bodyMetalness: 0.1,
    edge: 0xaebbd0,
    edgeOpacity: 0.6,
    vertex: 0x9dafc8,
    accent: 0x6d8cff,
    hover: 0x97acff,
    grid: 0x263140,
    gridCenter: 0x3d4e66,
    gridOpacity: 0.65,
    environmentIntensity: 0.32,
    hemiSky: 0x9fb9ff,
    hemiGround: 0x070a0f,
    hemiIntensity: 0.32,
    keyIntensity: 1.75,
    fillIntensity: 0.55,
    exposure: 1.12,
  },
};