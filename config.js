// Where the API lives. On GitHub Pages (tian-is-taken.github.io) the page calls
// the TVP server on Tian's laptop through Tailscale Funnel; anywhere else (the
// server serving the page itself) it uses the same origin.
// If the laptop's Tailscale name changes, change this address too.
window.QT_API = location.hostname.endsWith('github.io') ? 'https://laptop-pebh74ep.tail01b464.ts.net' : '';
