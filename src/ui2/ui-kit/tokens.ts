export const UI2_FONT_SIZES_PX = [12, 13, 14, 16, 20, 28] as const;
export const UI2_FONT_WEIGHTS = [400, 500, 600] as const;
export const UI2_SPACING_PX = [4, 8, 12, 16, 24, 32, 48] as const;
export const UI2_RADII_PX = [7, 10, 14] as const;
export const UI2_SETTINGS_MAX_ROWS_PER_CARD = 7 as const;

export const UI2_DESTINATIONS = [
  "home",
  "memory",
  "archive",
  "constellation",
  "sources",
  "connections",
  "settings",
] as const;

export type Ui2Destination = (typeof UI2_DESTINATIONS)[number];

export const UI2_MAP_NAMES = [
  "Constellation",
  "Atlas",
  "Mindscape",
  "Synapse",
  "Hive",
] as const;

export type Ui2MapName = (typeof UI2_MAP_NAMES)[number];
export type Ui2ThemeMode = "system" | "light" | "dark";
export type Ui2DensityMode = "comfortable" | "compact";

export const UI2_LIGHT_TOKENS = {
  bg: "#fbf6ec",
  surface: "#fffdf8",
  sunken: "#f4ead6",
  line: "#e6dac2",
  lineStrong: "#cdbd9e",
  fg: "#1b2350",
  fg2: "#4a5178",
  fg3: "#5f6484",
  accent: "#1b2350",
  onAccent: "#f4ead6",
  warnBg: "#fdeecb",
  warnFg: "#7d5000",
  ok: "#1c6e45",
  okBg: "#e6f2e6",
  danger: "#9f2d2d",
  dangerBg: "#fbeae4",
  onDanger: "#fffdf8",
  brand: "#e8743b",
  logoTile: "#1b2350",
  logoInk: "#f4ead6",
} as const;

export const UI2_DARK_TOKENS = {
  bg: "#0c1026",
  surface: "#121735",
  sunken: "#1b2350",
  line: "#28305f",
  lineStrong: "#46518a",
  fg: "#f4ead6",
  fg2: "#bdb9c2",
  fg3: "#9a9ab2",
  accent: "#f4ead6",
  onAccent: "#1b2350",
  warnBg: "#33290f",
  warnFg: "#e8c170",
  ok: "#5ec796",
  okBg: "#10302a",
  danger: "#fca5a5",
  dangerBg: "#3a1a2a",
  onDanger: "#0c1026",
  brand: "#e8743b",
  logoTile: "#f4ead6",
  logoInk: "#1b2350",
} as const;
