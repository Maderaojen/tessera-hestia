// How the web frontend is served, wherever it is served from: the
// Cloudflare Worker and this backend's own copy for
// the browser on the same machine (api/src/local-web/). Plain values,
// imports nothing.

// The HTML preview's frame (web features/file-preview/htmlFrame.ts): its own
// policy instead of the app's — the previewed page may load and run what it
// likes, in a sandbox (`sandbox allow-scripts`: an opaque origin, nothing of
// the app's) that only the app's own pages may frame. `.htm`, not `.html`:
// the desktop apps (Tauri) put their own policy on every `.html` they serve,
// which would stop the page's scripts; the assets serve `.htm` by its name.
export const PREVIEW_FRAME_PATH = '/file-preview/frame.htm';
// The iframe's own `sandbox` attribute (HtmlPreview.vue) and the frame's policy say the same.
export const PREVIEW_FRAME_SANDBOX = 'allow-scripts';
export const PREVIEW_FRAME_POLICY = `sandbox ${PREVIEW_FRAME_SANDBOX}; default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'`;
// A previewed page that had files of its own written in (web
// features/file-preview/inlineResources.ts) gets this as well, as a <meta>
// first in its head, on top of the frame's: no network at all — nothing it
// read can be sent out by a request, a picture or a nested frame. Its own
// inline scripts, styles and data:/blob: pictures still work.
export const PREVIEW_PAGE_OFFLINE_POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; worker-src data: blob:; connect-src 'none'; form-action 'none'";
