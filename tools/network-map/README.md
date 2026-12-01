# Network map

A single-page, browser-only tool for mapping a network: draw physical and logical links between devices, track ports, VLANs, tentative links and outages, and overlay floor plans. Nothing is sent to a server.

## Files

- `index.html` - markup, Content-Security-Policy meta tag, and the Cytoscape CDN script (with SRI). The jsPDF scripts are added from `network-map.js` on demand, with SRI.
- `network-map.css` - all styles.
- `network-map.js` - all application code, one classic (non-module) script wrapped in an IIFE, so it also works when opened from `file://`. It is kept as one file because the sections share lexical state.
- `../device-check/` - a separate standalone page.

## Running

Open `tools/network-map/index.html` in a browser, or visit `/tools/network-map/` on GitHub Pages (the old `network-map.html` path redirects). An internet connection is needed for the CDN libraries (Cytoscape; pdf.js is loaded only when a PDF floor plan is imported; jsPDF and jspdf-autotable only when the PDF link listing is first exported). If Cytoscape fails to load, a banner explains and offers a reload.

## Data storage

Everything stays in the browser:

- `localStorage` key `network-map:v1` - the autosaved map (devices, links, positions, plan placement). A copy of unreadable data is kept under `network-map:v1:corrupt`.
- IndexedDB database `network-map` - floor plan images (too large for localStorage).

Use Export JSON for backups or to move the map to another browser; CSV import/export covers links and devices.

## PNG export and legend

Import and export > Export PNG saves the diagram as `network-map-<view>-YYYY-MM-DD.png` (2x, reduced automatically for very large maps), in the current light or dark theme and with any visible floor plans underneath. "Include legend" (next to the button, on by default, remembered in this browser) adds a separate legend strip below the map, so it never covers nodes. It shows a title, the layer view, export date and device/link counts, then only the entries present in the export: device types (shape and colour), link media (colour and line style), tentative links, device status (online, offline, unknown, each with a text label) and a floor plan note when a plan is shown. The entries come from the same code as the on-screen legend. Narrow maps are centred on a wider canvas so the legend text isn't clipped. Untick the box for the map alone. Errors appear in the message area under the buttons.

## PDF link listing

Import and export > Export links PDF writes `network-links-YYYY-MM-DD.pdf`: A4 landscape, selectable text, a repeated header row, zebra striping and "Page X of Y" footers. The first page has a title, generation time, link and device totals and a status summary. Columns: Link ID, Device A, Port A, Device B, Port B, Layer, Media, Speed, VLAN, Status, Tentative, Notes. Rows are sorted by Device A, then port (natural order), then Device B.

- **Scope** (select next to the button): "Current view" (default) applies the Physical/Logical/Both view, the Tentative links toggle and the VLAN filter; "All links" exports everything. The result message shows how many links were exported, the page count and the time taken.
- **Status** is derived, since links have no status of their own: Down if either end device is offline, Unknown if either is unknown, otherwise Up. It is printed as text with a colour cue; the Tentative column is separate.
- **Libraries**: jsPDF 4.2.1 and jspdf-autotable 5.0.9 from cdnjs, pinned with SRI (sha512) and loaded on first click. Neither needs `eval`, so the CSP is unchanged. If loading fails, an error is shown and the rest of the app keeps working. Nothing is uploaded; the PDF is built in the browser.
- **Characters**: the built-in PDF font covers Western European text (Windows-1252: accents, curly quotes, dashes, euro). Other characters are reduced to their base letter where possible (for example `ő` becomes `o`), otherwise shown as `?` (CJK, Greek, Cyrillic, emoji).
- **Size**: generation is synchronous; about 1,200 links take roughly 1 second and make about 45 pages.

## Content-Security-Policy

Scripts are limited to this origin and `cdnjs.cloudflare.com`; styles to this origin plus one hash that permits the single `<style>` element Cytoscape injects (`.__________cytoscape_container { position: relative; }`). If Cytoscape is upgraded and that rule changes, update the hash in the meta tag (the browser console reports the new one).
