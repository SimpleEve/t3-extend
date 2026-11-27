// fork: a preset's own fills follow the look's interface transparency when a background image is
// shown. --theme-surface-fill is only defined then; without it the color is used as written.
export const fill = (color: string) =>
  `color-mix(in srgb, ${color} var(--theme-surface-fill, 100%), transparent)`;
