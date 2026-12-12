import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import { scaleFontSizes } from './postcss-font-scale.js';

export default {
  plugins: [tailwindcss(), scaleFontSizes(), autoprefixer()]
};
