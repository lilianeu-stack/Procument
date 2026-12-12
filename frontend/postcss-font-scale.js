const FONT_SIZE_SCALE = 1.15;
const FONT_SIZE_UNITS = 'rem|em|px|pt|pc|in|cm|mm|q|ch|ex|cap|ic|lh|rlh|vw|vh|vi|vb|vmin|vmax|svw|svh|svi|svb|svmin|svmax|lvw|lvh|lvi|lvb|lvmin|lvmax|dvw|dvh|dvi|dvb|dvmin|dvmax|%';
const FONT_SIZE_DIMENSION = new RegExp(
  `(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+))(${FONT_SIZE_UNITS})`,
  'gi'
);

export function scaleFontSizes() {
  return {
    postcssPlugin: 'pims-font-size-scale',
    Once(root) {
      root.walkDecls('font-size', (declaration) => {
        declaration.value = declaration.value.replace(
          FONT_SIZE_DIMENSION,
          (dimension, value, unit) => `${Number((Number(value) * FONT_SIZE_SCALE).toFixed(3))}${unit}`
        );
      });
    }
  };
}
