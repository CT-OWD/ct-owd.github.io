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

Use Export JSON (or a floor-plan bundle) for backups or to move the map to another browser; CSV import/export covers links and devices.

## Port tag declutter

Where many links meet one device their port tags would pile up. With Options > "Declutter labels" (on by default, remembered in this browser) each tag is slid along its own link, away from the device, to the first spot that clears the other tags, the speed tags and the device symbols and names. The result is recomputed after a layout, a drag, an edit and when Port tags or Speeds change; it works in graph units, so it holds at every zoom level. A tag that fits nowhere is hidden (a speed tag that lands on another speed tag or a device is hidden too). Hovering or selecting a device or link shows its hidden tags, placed on top at the first free spot. The PNG export draws what is on screen, so tags hidden by declutter are not in the image unless their device or link is selected; the message under the export buttons says how many were left out. Untick the option to get every tag at its fixed position, as before. The work is per link end with a spatial grid, not pairwise over all tags (about 80 ms for 400 devices and 680 links).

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

**Creation time.** The JSON also carries `c`, the creation time as epoch seconds (a number, about 13 characters of link length), inside the encrypted part for `e1` links so a passphrase link doesn't leak it. The prefixes are unchanged: older readers ignore the extra field, and links made before this change have no `c` and open normally, just without a date. On opening, `c` is untrusted: it is used only if it is a finite number between 2020-01-01 and now + 1 day, otherwise it is ignored (no date shown). The open dialog says "Shared map from <date> (<relative>)" and the view-only banner repeats it, formatted in the viewer's locale and time zone with `Intl.DateTimeFormat` / `Intl.RelativeTimeFormat` and set with `textContent`. Over 30 days old, a hint says the link may be out of date. After Create link the share panel says when the link was made and that later changes won't appear in it. The time is self-reported by the sender's clock and links are not signed, so it is a convenience for telling versions apart, not a guarantee. The viewer's own saved map is not compared with it.

**Options.** "Omit IP addresses" blanks management IPs and replaces anything that looks like an IPv4 or IPv6 address in names, ports, notes, site and model with a token such as `[ip-1]` (best effort: check the result, since it also catches things that merely look like addresses). "Omit notes" drops device and link notes. Floor plans are always excluded. **Passphrase.** A passphrase must be at least 12 characters (counted as Unicode characters); shorter ones are refused with a message. **Generate passphrase** fills in 7 random words from an embedded 256-word list using `crypto.getRandomValues` (one random byte per word, no modulo bias: 56 bits), shown in clear text so it can be copied. Because the link itself contains the ciphertext, the passphrase is the only protection: anyone who gets the link can guess passphrases offline, limited only by PBKDF2 and their hardware. Use the generated one or a long unique phrase, and send it by a different route than the link. The passphrase field is disabled, with an explanation, where `crypto.subtle` is unavailable (it needs a secure context: https or localhost; some browsers also withhold it on `file://`). If `CompressionStream` is missing, Create link is disabled with a message.

**Length.** The link length is shown after creation. Above about 2,000 characters a warning explains that some chat and email apps truncate links; above 100,000 characters the link is refused (use Export JSON). Rough sizes: the 14-device sample is about 1,550 characters (about 1,250 with IPs and notes omitted, about 1,600 encrypted); a 100-device, 129-link map with layout positions is about 4,900 (3,800 redacted). Changing the map or an option clears the link field so a stale link can't be copied.

**Opening a link.** On load (or when the hash changes) a `#s=` fragment is read and removed from the address bar with `history.replaceState`. The data is decoded and treated as untrusted: payloads over 150,000 characters are refused, decompression aborts at 5 MB (decompression bombs), more than 1,000 devices or 5,000 links are refused (checked again after parsing, because links naming unknown devices create devices), positions and floor-plan numbers are clamped to +-1e6, strings are clipped to 1,000 characters, and the result goes through `normalizeState` (plans and preferences in a link are ignored). Names are only ever shown through escaping or `textContent`. Encrypted links ask for the passphrase in a dialog; a wrong passphrase shows a message and can be retried. A dialog then offers:

- **Open view-only** (default): any pending autosave of your own edit is flushed first, then the shared map is shown. Autosave is off, so localStorage and IndexedDB are not written. **Return to my map** reloads your map from localStorage (the source of truth), so a save made by another tab meanwhile is not overwritten. Your own floor plans are hidden and are not drawn into PNG exports while viewing, and come back on return. A banner offers **Return to my map** and **Import as my copy**. Editing, import, Clear map, Load sample, floor plans and Undo are disabled; layout changes and view options still work but are not saved, and the JSON/CSV/PNG/PDF exports still work.
- **Import as my copy**: the dialog and banner say what is replaced ("Replaces your map (14 devices, 23 links)"). Before replacing, the saved map and its floor-plan metadata are copied to the localStorage key `network-map:v1:before-import` (a failed write, e.g. a full quota, is reported and you are asked whether to replace anyway), then the undo snapshot is taken, the map is replaced and saved. Existing floor plans are kept.

**Restore from backup.** JSON import (plain or with floor plans), Import as my copy, and Restore all write that backup first. Import and export shows **Restore map from before last import** (and **Discard backup**) until the backup is used or discarded. Restoring first backs up the map it replaces, so pressing it again swaps back. Only the latest backup is kept: a second import overwrites the backup of the first. The backup holds floor-plan metadata but not the images (they live in IndexedDB), so images return only if they are still stored in this browser; a JSON import that carries floor plans replaces them. Load sample and Clear map are not backed up (they ask for confirmation and have Undo).
- **Cancel**: nothing changes.

**Privacy and caveats.**

- Anyone who has the link can read the map unless it is passphrase-protected. A link can't be revoked or made to expire. Chat/email apps, browser history, sync, proxies logging full URLs from a client or shared screens can all expose it; the URL fragment is not sent in HTTP requests or `Referer` headers (the page also sets `Referrer-Policy: no-referrer`).
- A passphrase is only as strong as it is long; an attacker holding the link can guess offline (PBKDF2 slows this down but doesn't stop it). Send the passphrase by a different route. The link length and the approximate map size are visible even for encrypted links.
- A link made from a `file://` page only opens on the same computer; make links from the https page.
- Links are not signed: whoever holds a link can alter it, and the receiver can't tell who made it.
- Links need `CompressionStream`/`DecompressionStream` with `deflate-raw` (Chrome/Edge 103+, Firefox 113+, Safari 16.4+).

## Floor-plan bundle

**What Export JSON already carries.** Export JSON writes `{ version: 1, devices, links, plans }` where each plan is `{ id, name, x, y, w, h, scale, opacity, visible, image }` (`image` is the stored data URL, or `null` if it is missing from this browser; plan order is drawing order). Positions of devices are in the devices. Import JSON restores plans that have a valid image (`IMG_RE`: PNG, JPEG, WebP or GIF data URL), after the confirmation and the pre-import backup. It has no size or count limits, no encryption and no redaction. That format and its import are unchanged.

**Bundle.** Import and export > Floor-plan bundle > Export bundle writes `network-map-bundle-YYYY-MM-DD.json` (`network-map-bundle-encrypted-...` with a passphrase):

```
{ "format": "network-map-bundle", "version": 1, "created": "<ISO time>",
  "map":   { "version": 1, "devices": [...], "links": [...] },        // the Export JSON shape, without plans
  "plans": [ { "id", "name", "x", "y", "w", "h", "scale", "opacity", "visible", "image": "data:image/png|jpeg|webp|gif;base64,..." } ] }
```

With a passphrase the whole object above is encrypted and the file is `{ "format": "network-map-bundle", "version": 1, "encrypted": true, "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": <base64, 16 bytes> }, "cipher": "AES-GCM", "iv": <base64, 12 bytes>, "data": <base64 ciphertext> }`. AES-GCM additional data is `network-map bundle v1`. The passphrase rules, the **Generate passphrase** words and the "needs a secure page" behaviour are the same as for share links (at least 12 characters; the field is disabled with an explanation where `crypto.subtle` is missing). "Omit IP addresses" and "Omit notes" work as for share links (default off; plan names are scrubbed of IP-like text too, images are not touched). **Include floor plans** (default on) can be unticked. The result message shows the file size and warns above 25 MB (email and chat often refuse such files); plans whose image is missing in this browser are named in the message, never dropped silently. Images are the already-downscaled plan images (at most 2000 px). Plain bundles are readable by anyone who has the file; a lost passphrase can't be recovered.

**Importing.** The normal **Import JSON, bundle or CSV** control recognises a bundle by its `format` field (a file over 64 MB is refused for every file type). Encrypted bundles open an inline dialog for the passphrase; a wrong one shows a message and can be retried. Everything is validated before anything changes: at most 1,000 devices, 5,000 links and 20 plans (more refuses the whole bundle), PBKDF2 iterations must be 600,000 to 5,000,000, each image at most 12 MB of base64, `IMG_RE`, magic bytes matching the declared type, header pixel size and then an `Image` decode (onload/onerror, 20 s timeout) both at most 8,000 px per side; map data goes through `normalizeState`, plans through `normalizePlan`, and names are only shown with `textContent`. A plan that fails is skipped and listed in the dialog before you confirm; the other plans still import. The dialog then says "Replaces your map (N devices, M links, K floor plans)" and offers **Import floor plans** (untick to keep your current plans). On **Replace my map**: the saved map is copied to `network-map:v1:before-import` (reason "bundle import"), all new images are written in one IndexedDB transaction (if it fails nothing changes), then the undo snapshot is taken and the map is swapped in and saved. Imported plans get new ids; the images of the plans being replaced stay in IndexedDB until the next bundle import, so Restore and Undo find them. Import is disabled in view-only mode and in frames.

**Limits and caveats.** Large bundles are held in memory several times over while they are built or checked (a 13 MB bundle with three noisy images takes about 0.5 s to check and 0.15 s to apply; a 39 MB export about 1 s). Header sniffing covers PNG, GIF, JPEG and WebP; the final decode check relies on the browser. Floor plans are not included in share links: the share panel and the view-only banner say so, and a bundle file is the way to send them.

## Framing (clickjacking)

GitHub Pages can't send response headers, and `frame-ancestors` is ignored in a `<meta>` CSP, so this page can't forbid being framed. Instead, when `window.top !== window.self` the page shows a notice with an **Open in a new tab** link (`target="_blank" rel="noopener"`, carrying any `#s=` link that was being opened), never opens the share dialog, and disables Import, Load sample, Clear map, floor-plan upload, Share link and Restore.

## Content-Security-Policy

Scripts are limited to this origin and `cdnjs.cloudflare.com`; styles to this origin plus one hash that permits the single `<style>` element Cytoscape injects (`.__________cytoscape_container { position: relative; }`). If Cytoscape is upgraded and that rule changes, update the hash in the meta tag (the browser console reports the new one).
