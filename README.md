# Network map

A single-page, browser-only tool for mapping a network: draw physical and logical links between devices, track ports, VLANs, tentative links and outages, and overlay floor plans. Nothing is sent to a server.

## Files

- `network-map.html` - markup, Content-Security-Policy meta tag, and the Cytoscape CDN script (with SRI).
- `network-map.css` - all styles.
- `network-map.js` - all application code, one classic (non-module) script wrapped in an IIFE, so it also works when opened from `file://`. It is kept as one file because the sections share lexical state.
- `device-check.html` - a separate standalone page.

## Running

Open `network-map.html` in a browser, or visit it on GitHub Pages. An internet connection is needed for the CDN libraries (Cytoscape; pdf.js is loaded only when a PDF floor plan is imported). If Cytoscape fails to load, a banner explains and offers a reload.

## Data storage

Everything stays in the browser:

- `localStorage` key `network-map:v1` - the autosaved map (devices, links, positions, plan placement). A copy of unreadable data is kept under `network-map:v1:corrupt`.
- IndexedDB database `network-map` - floor plan images (too large for localStorage).

Use Export JSON for backups or to move the map to another browser; CSV import/export covers links and devices.

## Content-Security-Policy

Scripts are limited to this origin and `cdnjs.cloudflare.com`; styles to this origin plus one hash that permits the single `<style>` element Cytoscape injects (`.__________cytoscape_container { position: relative; }`). If Cytoscape is upgraded and that rule changes, update the hash in the meta tag (the browser console reports the new one).
