# JSketcher runtime (third-party)

The files in `vendor/` and `lib-assets/` come from the JSketcher project:

- Upstream: <https://github.com/xibyte/jsketcher>
- Branch: `external/embedded_sketcher`
- Build: `npx webpack --config webpack.config.js --mode production`
  (no source changes)
- Bundled files: `vendor/component.bundle.js`, the React 16 / ReactDOM 16 UMD
  builds, `vendor/verb.js`, `vendor/toolkit.css`, and the Font Awesome assets.

`embed.html`, `embed.css` and `host.js` are mcl-web-client integration files;
they host the unmodified bundle in a same-origin iframe, map its colours and
layout onto the application theme, redraw its toolbar icons, add a CAD grid
behind the canvas and theme its popup windows. They do not modify JSketcher
source.

JSketcher is licensed under the terms in [LICENSE](LICENSE). The licence
requires any modification of the JSketcher software to be submitted upstream
with an irrevocable copyright assignment, or a commercial licence purchased
from Autodrop3d LLC. Keep this build unmodified unless that condition has been
resolved.