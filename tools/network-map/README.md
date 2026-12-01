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

## Share links

Import and export > Share link makes a URL that carries the whole map: `<page URL>#s=<payload>`. Nothing is uploaded and no network calls are made; the map is packed into the URL fragment (the part after `#`), which browsers never send to a server.

**Format.** The map is serialised as JSON in the same shape as Export JSON (`version`, `devices`, `links`, `plans` always empty; empty fields are left out and restored on load), compressed with the built-in `CompressionStream("deflate-raw")` and encoded as base64url. A prefix names the version so the format can evolve:

- `v1.<base64url>` - plain: the deflate-raw bytes.
- `e1.<base64url>` - passphrase-protected: `salt (16 bytes) + iv (12 bytes) + AES-GCM ciphertext` of the deflate-raw bytes. The key is PBKDF2-SHA256 (600,000 iterations, random salt) of the passphrase (NFC-normalised); the AES-GCM additional data is the string `network-map share e1`. The passphrase is never part of the link.

**Options.** "Omit IP addresses" blanks management IPs and replaces anything that looks like an IPv4 or IPv6 address in names, ports, notes, site and model with a token such as `[ip-1]` (best effort: check the result, since it also catches things that merely look like addresses). "Omit notes" drops device and link notes. Floor plans are always excluded. The passphrase field is disabled, with an explanation, where `crypto.subtle` is unavailable (it needs a secure context: https or localhost; some browsers also withhold it on `file://`). If `CompressionStream` is missing, Create link is disabled with a message.

**Length.** The link length is shown after creation. Above about 2,000 characters a warning explains that some chat and email apps truncate links; above 100,000 characters the link is refused (use Export JSON). Rough sizes: the 14-device sample is about 1,550 characters (about 1,250 with IPs and notes omitted, about 1,600 encrypted); a 100-device, 129-link map with layout positions is about 4,900 (3,800 redacted). Changing the map or an option clears the link field so a stale link can't be copied.

**Opening a link.** On load (or when the hash changes) a `#s=` fragment is read and removed from the address bar with `history.replaceState`. The data is decoded and treated as untrusted: payloads over 150,000 characters are refused, decompression aborts at 5 MB (decompression bombs), more than 5,000 devices or 20,000 links are refused, strings are clipped to 1,000 characters, and the result goes through `normalizeState` (plans and preferences in a link are ignored). Names are only ever shown through escaping or `textContent`. Encrypted links ask for the passphrase in a dialog; a wrong passphrase shows a message and can be retried. A dialog then offers:

- **Open view-only** (default): the shared map is shown and the user's own map is parked in memory. Autosave is off, so localStorage and IndexedDB are not written (storage events are ignored until you return, and the corrupt-backup state is preserved). A banner offers **Return to my map** and **Import as my copy**. Editing, import, Clear map, Load sample, floor plans and Undo are disabled; layout changes and view options still work but are not saved, and the JSON/CSV/PNG/PDF exports still work.
- **Import as my copy**: takes the undo snapshot first, then replaces the map and saves it. Undo (15 seconds) restores the previous map. Existing floor plans are kept.
- **Cancel**: nothing changes.

**Privacy and caveats.**

- Anyone who has the link can read the map unless it is passphrase-protected. A link can't be revoked or made to expire. Chat/email apps, browser history, sync, proxies logging full URLs from a client or shared screens can all expose it; the URL fragment is not sent in HTTP requests or `Referer` headers (the page also sets `Referrer-Policy: no-referrer`).
- A passphrase is only as strong as it is long; an attacker holding the link can guess offline (PBKDF2 slows this down but doesn't stop it). Send the passphrase by a different route. The link length and the approximate map size are visible even for encrypted links.
- A link made from a `file://` page only opens on the same computer; make links from the https page.
- Links are not signed: whoever holds a link can alter it, and the receiver can't tell who made it.
- Links need `CompressionStream`/`DecompressionStream` with `deflate-raw` (Chrome/Edge 103+, Firefox 113+, Safari 16.4+).

## Content-Security-Policy

Scripts are limited to this origin and `cdnjs.cloudflare.com`; styles to this origin plus one hash that permits the single `<style>` element Cytoscape injects (`.__________cytoscape_container { position: relative; }`). If Cytoscape is upgraded and that rule changes, update the hash in the meta tag (the browser console reports the new one).
