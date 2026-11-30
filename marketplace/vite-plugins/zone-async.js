/**
 * Vite Plugin: Zone-aware async/await
 *
 * zone.js can't follow native async/await: code after an `await` runs outside Angular's zone, so
 * plain fields changed there don't update the page until something else refreshes it. Angular's
 * own build converts async/await to generators and promises, which zone.js can follow. Vite
 * doesn't, so do the same for this app's code, in builds and in development.
 *
 * Not needed if the app moves to zoneless change detection.
 */

import { transform } from 'esbuild';

const APP_CODE = /\/src\/(app\/.*|main)\.ts(\?|$)/;

export function zoneAsyncPlugin() {
  return {
    name: 'zone-async',
    // After the Angular plugin has compiled the TypeScript
    enforce: 'post',

    async transform(code, id) {
      if (!APP_CODE.test(id) || !/\basync\b/.test(code)) return;
      const result = await transform(code, {
        loader: 'js',
        target: 'es2022',
        supported: {
          'async-await': false,
          'async-generator': false,
          'for-await': false,
          // Same workaround as Angular's build: when minifying, esbuild can wrongly drop the catch
          // variable of a converted for-await loop
          'optional-catch-binding': false,
        },
        sourcefile: id,
        sourcemap: true,
      });
      return { code: result.code, map: result.map };
    },
  };
}
