# The renderer CSP allows unsafe-inline styles in dev only

`index.html` allows `style-src 'unsafe-inline'` because the Vite HMR client injects CSS by creating `<style>` elements from script, and `style-src` governs them. The built renderer loads `styles.css` as a plain stylesheet, so the `stripDevOnlyCSP` plugin in `electron.vite.config.ts` removes `'unsafe-inline'` at build time. The shipped app gets the strict policy.
