(function () {
document.getElementById("libReload").addEventListener("click", () => location.reload());
if (!window.cytoscape) {
  document.getElementById("libBanner").hidden = false;
  return;
}
/* A share link carries the whole map in the URL fragment. Take it and clear the address bar straight away,
   so it isn't kept in the visible URL, bookmarks made later, or the history entry the user keeps working in. */
function takeShareHash() {
  const h = location.hash;
  if (!/^#s=/i.test(h)) return null;
  const payload = h.slice(3).trim();
  try { history.replaceState(history.state, "", location.pathname + location.search); }
  catch { try { location.hash = ""; } catch {} }
  return payload;
}
const initialShare = takeShareHash();
/* ---------- Vocabulary ----------
   Null-prototype lookup tables: untrusted data may name a type, status or medium "constructor", "toString" or
   "__proto__", which must read as "unknown" rather than resolve to something inherited from Object.prototype. */
const EMPTY = Object.freeze(Object.create(null));
const nullo = o => Object.assign(Object.create(null), o);
const TYPES = nullo({
  router: "Router", switch: "Switch", firewall: "Firewall", server: "Server",
  ap: "Access point", wan: "WAN / ISP", "patch-panel": "Patch panel", other: "Other"
});
const SHAPES = nullo({
  router: "ellipse", switch: "round-rectangle", firewall: "octagon", server: "rectangle",
  ap: "triangle", wan: "barrel", "patch-panel": "rectangle", other: "diamond"
});
const MEDIA = nullo({
  physical: nullo({ copper: "Copper", "fiber-sm": "Fiber, single-mode", "fiber-mm": "Fiber, multimode",
              dac: "DAC / twinax", wireless: "Wireless", other: "Other" }),
  logical:  nullo({ routing: "Routing adjacency", tunnel: "Tunnel / VPN", lag: "LAG / port-channel",
              l2: "L2 / VLAN path", other: "Other" })
});

function dark() { return window.matchMedia("(prefers-color-scheme: dark)").matches; }
function palette() {
  const cs = getComputedStyle(document.documentElement);
  const v = n => cs.getPropertyValue(n).trim();
  const d = dark();
  return {
    ink: v("--ink"), muted: v("--muted"), surface: v("--surface"), line: v("--line"),
    accent: v("--accent"), tag: v("--tag"), bg: v("--bg"), down: v("--down"), warn: v("--warn"), group: v("--group"),
    type: nullo(d ? {
      router: "#5B9BE0", switch: "#45B48F", firewall: "#E0625A", server: "#9C8BD0",
      ap: "#E3A33B", wan: "#8E9AA6", "patch-panel": "#7C8A99", other: "#A7B1BB"
    } : {
      router: "#2F6FB3", switch: "#2A8467", firewall: "#BF3A30", server: "#6A58A3",
      ap: "#C9820F", wan: "#6E7B87", "patch-panel": "#55606C", other: "#8A96A1"
    }),
    // Physical colors follow common cable-jacket conventions
    media: nullo(d ? {
      copper: "#5D9CEC", "fiber-sm": "#E8C62E", "fiber-mm": "#3CC8C8", dac: "#9AA5B1",
      wireless: "#B38BE0", other: "#A0A8B0",
      routing: "#C084FC", tunnel: "#F28C3C", lag: "#4FD1A5", l2: "#7AA7FF"
    } : {
      copper: "#2F6FD0", "fiber-sm": "#C9A400", "fiber-mm": "#129E9E", dac: "#4F5A66",
      wireless: "#8E5CC7", other: "#7D8792",
      routing: "#8E3FD0", tunnel: "#D2691E", lag: "#1F8A68", l2: "#3B64C8"
    })
  };
}

/* ---------- State ---------- */
let state = { devices: [], links: [] };
const ui = { view: "physical", vlan: "", layout: "cose", groupSites: false, showPorts: true, showSpeed: false, declutter: true, showTentative: true, exportLegend: true, outageFocus: false, dirty: false };
const STATUS = nullo({ online: "Online", offline: "Offline", unknown: "Unknown" });
const stOf = d => (d && STATUS[d.status]) ? d.status : "online";
let idCounter = 1;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/* O(1) lookups. Indexes rebuild when the state arrays change identity/length, on a miss, or on demand. */
const idx = { dArr: null, dLen: -1, lArr: null, lLen: -1, dev: new Map(), devCI: new Map(), lnk: new Map() };
function rebuildIndex() {
  idx.dev = new Map(); idx.devCI = new Map(); idx.lnk = new Map();
  state.devices.forEach(d => { idx.dev.set(d.name, d); if (!idx.devCI.has(d.name.toLowerCase())) idx.devCI.set(d.name.toLowerCase(), d); });
  state.links.forEach(l => idx.lnk.set(l.id, l));
  idx.dArr = state.devices; idx.dLen = state.devices.length; idx.lArr = state.links; idx.lLen = state.links.length;
}
const idxStale = () => idx.dArr !== state.devices || idx.dLen !== state.devices.length || idx.lArr !== state.links || idx.lLen !== state.links.length;
function lookup(map, key, ok) {
  if (idxStale()) rebuildIndex();
  let v = map().get(key);
  if (v && ok(v)) return v;
  rebuildIndex();
  v = map().get(key);
  return v && ok(v) ? v : undefined;
}
const dev = name => lookup(() => idx.dev, name, d => d.name === name);
const lnk = id => lookup(() => idx.lnk, id, l => l.id === id);
const nid = name => "n:" + name;
const eid = id => "e:" + id;
const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });

function newId() {
  let id;
  do { id = "L" + (idCounter++); } while (lnk(id));
  return id;
}
/* ---------- Undo (one in-memory snapshot) ---------- */
let undoSnap = null, undoTimer = null, undoGuard = false;
/* Clickjacking: GitHub Pages can't send frame-ancestors, so when the page is framed, the import and share controls are switched off. */
const framed = (() => { try { return window.top !== window.self; } catch { return true; } })();
let ro = false, roStash = null;   // view-only mode (shared map): nothing is saved, the user's own map is parked in roStash
function clearUndo() {
  undoSnap = null; clearTimeout(undoTimer); undoTimer = null;
  const b = $("undoBtn"); if (b) b.hidden = true;
}
function takeSnapshot(label) {
  if (ro) return;
  try { savePositions(); } catch {}
  undoSnap = {
    label, state: JSON.parse(JSON.stringify(state)), plans: JSON.parse(JSON.stringify(plans)), imgs: new Map(planImgs),
    cyView: null
  };
  // The edit that follows calls setDirty(); keep this snapshot through that one call (and any in the same tick).
  undoGuard = true; setTimeout(() => { undoGuard = false; }, 0);
  const b = $("undoBtn");
  b.textContent = "Undo"; b.setAttribute("aria-label", "Undo: " + label); b.title = "Undo: " + label + " (Ctrl+Z)";
  b.hidden = false;
  clearTimeout(undoTimer); undoTimer = setTimeout(clearUndo, 15000);
}
function doUndo() {
  const snap = undoSnap;
  if (!snap || ro) return false;
  clearUndo(); undoGuard = false;
  stopPlanEdit();
  const planIdsNow = plans.map(p => p.id).join("|"), planIdsThen = snap.plans.map(p => p.id).join("|");
  state = snap.state; plans = snap.plans;
  planImgs.clear(); snap.imgs.forEach((v, k) => planImgs.set(k, v));
  if (planIdsNow !== planIdsThen) {
    idb.clear().then(() => Promise.all([...planImgs].map(([k, v]) => idb.put(k, v)))).catch(() => {});
  }
  saveBlocked = false; focusNode = null;
  reconcileForms(); renderPlans(); render(); clearSelection(); saveNow(); invalidateShare();
  status("Undone: " + snap.label);
  return true;
}
$("undoBtn").onclick = () => doUndo();
document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z" || !undoSnap) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault(); doUndo();
});

/* ---------- Autosave (browser localStorage) ---------- */
const STORE_KEY = "network-map:v1";
const storage = (() => {
  try { const k = "__nm_test"; localStorage.setItem(k, "1"); localStorage.removeItem(k); return localStorage; }
  catch { return null; }
})();
let saveTimer = null;
function status(text, warn) { $("saveStatus").textContent = text; $("saveStatus").classList.toggle("warn", !!warn); }
const clock = t => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
let saveBlocked = false;   // set when stored data was unreadable; cleared on the user's next action
function setDirty() {
  if (ro) return;   // view-only: never schedule a save, never touch saveBlocked
  invalidateShare();
  if (undoGuard) undoGuard = false; else clearUndo();
  saveBlocked = false;
  ui.dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (ro || saveBlocked) return;
  if (!storage) { status("Autosave isn't available here. Export JSON to keep changes.", true); return; }
  try {
    savePositions();
    const now = Date.now();
    storage.setItem(STORE_KEY, JSON.stringify({
      version: 1, savedAt: now, devices: state.devices, links: state.links, plans,
      prefs: { view: ui.view, layout: ui.layout, groupSites: ui.groupSites, showPorts: ui.showPorts, showSpeed: ui.showSpeed, declutter: ui.declutter, showTentative: ui.showTentative, exportLegend: ui.exportLegend }
    }));
    ui.dirty = false;
    status("Saved " + clock(now));
    if ($("data_msg").dataset.quota) { $("data_msg").dataset.quota = ""; msg("data_msg", ""); }
  } catch (err) {
    status("Autosave failed (browser storage may be full). Export JSON to keep changes.", true);
    const quota = err && (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED" || err.code === 22 || err.code === 1014);
    if (quota) { msg("data_msg", "Browser storage is full, so autosave stopped. Export JSON now to keep your changes.", true); $("data_msg").dataset.quota = "1"; }
  }
}
function loadSaved() {
  if (!storage) return false;
  let raw = null;
  try {
    raw = storage.getItem(STORE_KEY);
    if (!raw) return false;
    const d = normalizeState(JSON.parse(raw));
    if (!d) throw new Error("Saved data has no devices and links arrays.");
    state = { devices: d.devices, links: d.links };
    plans = d.plans;
    loadPlanImages();
    const p = d.prefs || {};
    if (MEDIA[p.view] || p.view === "both") setView(p.view, true);
    if (typeof p.layout === "string" && p.layout && [...$("layout").options].some(o => o.value === p.layout)) { ui.layout = p.layout; $("layout").value = p.layout; }
    ui.groupSites = !!p.groupSites; $("groupSites").checked = ui.groupSites;
    ui.showPorts = p.showPorts !== false; $("showPorts").checked = ui.showPorts;
    ui.showSpeed = !!p.showSpeed; $("showSpeed").checked = ui.showSpeed;
    ui.declutter = p.declutter !== false; $("declutter").checked = ui.declutter;
    ui.showTentative = p.showTentative !== false; $("showTentative").checked = ui.showTentative;
    ui.exportLegend = p.exportLegend !== false; $("exLegend").checked = ui.exportLegend;
    render({ fit: true });
    status(d.savedAt ? "Restored, saved " + new Date(d.savedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "Restored from this browser");
    return true;
  } catch (err) {
    try { if (raw) storage.setItem(STORE_KEY + ":corrupt", raw); } catch {}
    saveBlocked = true;
    state = { devices: [], links: [] }; plans = [];
    loadSavedError = "The map saved in this browser couldn't be read, so it was left untouched (a copy is kept under " + STORE_KEY + ":corrupt). Import a backup or make an edit to start over.";
    return false;
  }
}
let loadSavedError = "";

/* ---------- Backup before a map is replaced ----------
   Anything that replaces the map from outside (JSON import, shared-map import, restore) first copies the saved map,
   with its floor-plan metadata (not the images, which live in IndexedDB), to BACKUP_KEY. It is kept until it is
   discarded, used, or replaced by the next backup. */
const BACKUP_KEY = STORE_KEY + ":before-import";
const BACKUP_WHY = { "shared map import": "shared map import", "JSON import": "JSON import", "bundle import": "bundle import", restore: "restore" };
function savedMapForBackup() {
  if (!ro) { try { savePositions(); } catch {} if (saveTimer) saveNow(); }   // persist a pending edit first
  let raw = null;
  try { raw = storage && storage.getItem(STORE_KEY); } catch {}
  const mem = (st, pl) => ({ version: 1, savedAt: Date.now(), devices: st.devices, links: st.links, plans: pl, prefs: {} });
  if (!ro && (ui.dirty || !raw)) return mem(state, plans);                    // storage failed or holds nothing yet
  if (raw) { try { const o = JSON.parse(raw); if (normalizeState(o)) return o; } catch {} return null; }   // unreadable: already kept as :corrupt
  return ro && roStash ? mem(roStash.state, roStash.plans) : null;
}
function mySummary() {
  let n = ro ? null : state;
  if (!n) { const o = savedMapForBackupReadOnly(); n = o || (roStash && roStash.state) || { devices: [], links: [] }; }
  return plural(n.devices.length, "device") + ", " + plural(n.links.length, "link");
}
function savedMapForBackupReadOnly() {
  try { const raw = storage && storage.getItem(STORE_KEY); return raw ? normalizeState(JSON.parse(raw)) : null; } catch { return null; }
}
const replacesText = () => "Replaces your map (" + mySummary() + ").";
function backupFailed(why) {
  const text = "Couldn't save a backup of your current map first (" + why + ").";
  status(text, true); msg("data_msg", text + " Export JSON if you want to keep it.", true);
  return confirm(text + "\n\nReplace your map anyway? Undo works for 15 seconds. Press Cancel to keep your map; you can export JSON first.");
}
/* Returns true when it is OK to go ahead and replace the map. */
function backupBeforeReplace(reason) {
  const o = savedMapForBackup();
  if (!o) return true;
  const n = normalizeState(o);
  if (!n || (!n.devices.length && !n.links.length)) return true;   // nothing to protect; an earlier backup stays
  if (!storage) return backupFailed("browser storage isn't available here");
  try {
    storage.setItem(BACKUP_KEY, JSON.stringify({ version: 1, backedUpAt: Date.now(), reason, devices: o.devices, links: o.links, plans: o.plans || [], prefs: o.prefs || {} }));
  } catch (err) {
    const quota = err && (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED" || err.code === 22 || err.code === 1014);
    return backupFailed(quota ? "browser storage is full" : "browser storage refused the write");
  }
  showRestoreBox();
  return true;
}
function readBackup() {
  let raw = null;
  try { raw = storage && storage.getItem(BACKUP_KEY); } catch {}
  if (!raw) return null;
  try { const rec = JSON.parse(raw), n = normalizeState(rec); return n ? { rec, n } : { bad: true }; } catch { return { bad: true }; }
}
function showRestoreBox() {
  const b = readBackup(), box = $("restoreBox");
  box.hidden = !b;
  if (!b) return;
  $("restoreBtn").disabled = !!b.bad || ro || framed;
  if (b.bad) { $("restoreText").textContent = "A backup is stored in this browser, but it can't be read. You can discard it."; return; }
  const when = b.rec.backedUpAt ? new Date(b.rec.backedUpAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "earlier";
  $("restoreText").textContent = "Your previous map is backed up in this browser: " + plural(b.n.devices.length, "device") + ", " + plural(b.n.links.length, "link") +
    ", taken " + when + " before a " + (BACKUP_WHY[b.rec.reason] || "replacement") + "." +
    (b.n.plans.length ? " Floor plan images come back only if they are still stored in this browser." : "") +
    " Restoring keeps a backup of the map it replaces.";
}

/* ---------- Normalizing untrusted data (storage, JSON import) ---------- */
const str = v => (typeof v === "string" || typeof v === "number" || typeof v === "boolean") ? String(v).trim() : "";
const fin = (v, dflt, lo, hi) => {
  if (v === null || v === "" || typeof v === "boolean") return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, n));
};
const COORD_MAX = 1e6;   // positions and plan geometry are clamped to +-1e6 graph units
const IMG_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+\/]*={0,2}$/;
function normalizePlan(raw, opts) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const hasImg = typeof raw.image === "string" && IMG_RE.test(raw.image);
  if (opts && opts.requireImage && !hasImg) return null;
  const id = str(raw.id) || "P" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const out = {
    id, name: str(raw.name) || "Floor plan",
    x: fin(raw.x, 0, -COORD_MAX, COORD_MAX), y: fin(raw.y, 0, -COORD_MAX, COORD_MAX),
    w: fin(raw.w, 100, 1, COORD_MAX), h: fin(raw.h, 100, 1, COORD_MAX),
    scale: fin(raw.scale, 1, 0.001, 1000), opacity: fin(raw.opacity, 0.6, 0, 1),
    visible: raw.visible !== false
  };
  if (hasImg) out.image = raw.image;
  return out;
}
function normalizeState(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.devices) || !Array.isArray(raw.links)) return null;
  const devices = [], byLower = new Map();
  raw.devices.forEach(r => {
    if (!r || typeof r !== "object") return;
    const name = str(r.name);
    if (!name || byLower.has(name.toLowerCase())) return;
    const d = { name, type: TYPES[str(r.type)] ? str(r.type) : "other", site: str(r.site), model: str(r.model),
                mgmt_ip: str(r.mgmt_ip), status: STATUS[str(r.status)] ? str(r.status) : "online", notes: str(r.notes) };
    if (r.x !== undefined && r.y !== undefined && Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.y)) && r.x !== null && r.y !== null && r.x !== "" && r.y !== "") { d.x = fin(r.x, 0, -COORD_MAX, COORD_MAX); d.y = fin(r.y, 0, -COORD_MAX, COORD_MAX); }
    devices.push(d); byLower.set(name.toLowerCase(), d);
  });
  const canon = n => { const k = str(n); if (!k) return ""; let d = byLower.get(k.toLowerCase());
    if (!d) { d = { name: k, type: "other", site: "", model: "", mgmt_ip: "", status: "online", notes: "" }; devices.push(d); byLower.set(k.toLowerCase(), d); }
    return d.name; };
  const ids = new Set(); let n = 1;
  const links = [];
  raw.links.forEach(r => {
    if (!r || typeof r !== "object") return;
    if (!str(r.a) || !str(r.b) || str(r.a).toLowerCase() === str(r.b).toLowerCase()) return;
    let id = str(r.id);
    if (id) { if (ids.has(id)) return; }
    else { do { id = "L" + n++; } while (ids.has(id)); }
    ids.add(id);
    const layer = str(r.layer) === "logical" ? "logical" : "physical";
    const media = str(r.media);
    links.push({ id, a: canon(r.a), a_port: str(r.a_port), b: canon(r.b), b_port: str(r.b_port), layer,
      media: MEDIA[layer][media] ? media : (layer === "logical" ? "other" : "copper"),
      speed: str(r.speed), vlans: str(r.vlans), notes: str(r.notes), tentative: r.tentative === true || r.tentative === "true" });
  });
  const plans = Array.isArray(raw.plans) ? raw.plans.map(p => normalizePlan(p)).filter(Boolean) : [];
  const seenP = new Set();
  const uniquePlans = plans.filter(p => !seenP.has(p.id) && seenP.add(p.id));
  const prefs = raw.prefs && typeof raw.prefs === "object" ? raw.prefs : {};
  return { devices, links, plans: uniquePlans, prefs, savedAt: Number.isFinite(Number(raw.savedAt)) ? Number(raw.savedAt) : 0 };
}
const devCI = name => { const k = String(name ?? "").trim().toLowerCase(); return lookup(() => idx.devCI, k, d => d.name.toLowerCase() === k); };

window.addEventListener("beforeunload", e => {
  if (saveTimer) saveNow();
  if (!storage && ui.dirty) { e.preventDefault(); e.returnValue = ""; }
});
window.addEventListener("pagehide", () => { if (saveTimer) saveNow(); });
window.addEventListener("storage", e => {
  if (ro) return;   // view-only keeps nothing of its own to protect; the saved map is reloaded on return
  if (e.key === STORE_KEY && e.storageArea === storage)
    status("Another tab changed this map. Reload to see it; saving here will overwrite it.", true);
});
document.addEventListener("visibilitychange", () => { if (document.hidden && saveTimer) saveNow(); });

function ensureDevice(name) {
  if (!devCI(name)) { state.devices.push({ name, type: "other", site: "", model: "", mgmt_ip: "", notes: "" }); return true; }
  return false;
}

function vlanSet(str) {
  const set = new Set();
  String(str || "").split(/[,\s;]+/).forEach(part => {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return;
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (b - a > 4094) return;
    for (let i = a; i <= b; i++) set.add(i);
  });
  return set;
}

/* ---------- Graph ---------- */
const FONT = getComputedStyle(document.body).fontFamily;
function buildStyle() {
  const c = palette();
  return [
    { selector: "node", style: {
      label: "data(label)", "font-family": FONT, "font-size": 11, color: c.ink,
      "text-valign": "bottom", "text-margin-y": 5, "text-wrap": "wrap", "text-max-width": 130,
      width: 30, height: 30, shape: "data(shape)", "background-color": "data(color)",
      "border-width": 2, "border-color": c.surface, "min-zoomed-font-size": 6,
      "text-background-color": c.bg, "text-background-opacity": 0.85, "text-background-padding": 1, "font-weight": 500
    }},
    { selector: 'node[type="patch-panel"]', style: { width: 54, height: 12 } },
    { selector: 'node[type="wan"]', style: { width: 40, height: 26 } },
    { selector: ":parent", style: {
      shape: "round-rectangle", "background-color": c.group, "background-opacity": 1,
      "border-width": 1, "border-color": c.line, "text-valign": "top", "text-margin-y": -6,
      "font-size": 13, "font-weight": 600, color: c.muted, padding: 28
    }},
    { selector: "edge", style: {
      width: 2.5, "line-color": "data(color)", "curve-style": "bezier", "font-family": FONT,
      "source-label": "data(a_port)", "target-label": "data(b_port)",
      "source-text-offset": "data(so)", "target-text-offset": "data(to)",
      "font-size": 8.5, color: c.ink,
      "text-background-color": c.tag, "text-background-opacity": 1,
      "text-background-padding": 2, "text-background-shape": "roundrectangle",
      "text-border-width": 1, "text-border-color": "data(color)", "text-border-opacity": 1,
      "min-zoomed-font-size": 7
    }},
    /* Parallel links between the same two devices: each gets its own curve (see parallelInfo) so lines and labels never stack. */
    { selector: "edge[pcount > 1]", style: { "curve-style": "unbundled-bezier", "control-point-weights": 0.5, "control-point-distances": "data(cpd)" } },
    { selector: 'edge[layer="logical"]', style: { "line-style": "dashed", "line-dash-pattern": [7, 4] } },
    { selector: 'edge[media="wireless"]', style: { "line-style": "dotted" } },
    { selector: "edge", style: {
      label: "data(mid)", "text-rotation": "autorotate",
      "text-background-color": c.surface, "text-background-opacity": 1, "text-background-padding": 1
    }},
    /* Declutter (see declutterLabels): crowded tags are hidden (hs/ht/hm) and shown again while their device or link is hovered or selected (rv). */
    { selector: "edge.hs", style: { "source-label": "" } },
    { selector: "edge.ht", style: { "target-label": "" } },
    { selector: "edge.hm", style: { label: "" } },
    { selector: "edge.rv", style: { "z-index": 50 } },
    { selector: "edge[?tentative]", style: {
      "line-style": "dashed", "line-dash-pattern": [2, 6], "line-cap": "round", width: 2.5, "line-opacity": 0.85,
      "font-weight": 700, "font-size": 9.5, color: c.warn
    }},
    { selector: 'node[status="offline"]', style: {
      "background-color": c.line, "border-color": c.down, "border-width": 4, color: c.down, "font-weight": 700
    }},
    { selector: 'node[status="unknown"]', style: {
      "background-color": c.line, "border-color": c.warn, "border-width": 4, "border-style": "dashed", color: c.warn, "font-weight": 700
    }},
    { selector: "edge.noports", style: { "source-label": "", "target-label": "" } },
    { selector: "node:selected", style: { "underlay-color": c.accent, "underlay-opacity": 0.4, "underlay-padding": 7, "underlay-shape": "ellipse" } },
    { selector: "edge:selected", style: { width: 4.5, "underlay-color": c.accent, "underlay-opacity": 0.35, "underlay-padding": 4 } },
    { selector: "edge.hl", style: { width: 4.5 } },
    { selector: ".faded", style: { opacity: 0.12 } },
    { selector: ":parent.faded", style: { opacity: 0.5 } }
  ];
}

const cy = cytoscape({
  container: $("cy"), style: buildStyle(),
  minZoom: 0.05, maxZoom: 4, boxSelectionEnabled: false
});

function visibleLinks() {
  return state.links.filter(l =>
    (ui.view === "both" || l.layer === ui.view) && (ui.showTentative || !l.tentative) && dev(l.a) && dev(l.b));
}

const linkInVlans = (l, vs) => [...vlanSet(l.vlans)].some(x => vs.has(x));
/* The links the diagram currently shows: layer view, tentative toggle and the VLAN filter. */
function currentViewLinks() {
  const vs = vlanSet(ui.vlan);
  return visibleLinks().filter(l => !vs.size || linkInVlans(l, vs));
}

/* Parallel links. Edges between the same two devices are sorted by link id (stable across re-renders) and each is
   given its own bow: neighbouring curves are at least PAR_GAP apart at the middle (more than the widest line, with room
   for the speed tags), and the groups of 3+ also stagger their port tags along the line so neighbours can't collide
   where the curves converge on the devices (2 tiers, 3 from seven links). Index and count live in edge data (pidx/pcount); cpd is the signed
   control-point distance (a quadratic bezier's midpoint sits half way to its control point, hence the factor 2). */
const PAR_GAP = 22, PAR_GAP_FEW = 30, TAG_NEAR = 40;
const cmpLid = (a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function parallelInfo(links) {
  const groups = new Map();
  links.forEach(l => {
    const key = l.a < l.b ? l.a + "\u0000" + l.b : l.b + "\u0000" + l.a;
    (groups.get(key) || groups.set(key, []).get(key)).push(l);
  });
  const info = new Map();
  groups.forEach(g => {
    g.sort(cmpLid);
    const n = g.length, gap = n <= 2 ? PAR_GAP_FEW : n <= 4 ? 26 : PAR_GAP;
    const tiers = n >= 7 ? 3 : n >= 3 ? 2 : 1;
    let step = 0;
    if (tiers > 1) {
      const A = tagPos(g[0].a), B = tagPos(g[0].b);
      const len = A && B ? Math.hypot(A.x - B.x, A.y - B.y) : 300;
      step = Math.max(0, Math.min(34, (len / 2 - 55 - TAG_NEAR) / (tiers - 1)));
    }
    g.forEach((l, i) => {
      const sign = l.a < l.b ? 1 : -1;
      info.set(l.id, { pidx: i, pcount: n, cpd: n > 1 ? Math.round(sign * 2 * (i - (n - 1) / 2) * gap * 100) / 100 : 0,
                       toff: Math.round(TAG_NEAR + (i % tiers) * step) });
    });
  });
  return info;
}
function tagPos(name) {
  const n = cy.getElementById(nid(name));
  if (n.length) return n.position();
  const d = dev(name);
  return d && hasPos(d) ? d : null;
}
/* Node positions change on layout and drag; re-derive the tag offsets for the multi-link groups then. */
function refreshParallel() {
  const info = parallelInfo(visibleLinks());
  cy.batch(() => cy.edges("[pcount > 2]").forEach(e => {
    const p = info.get(e.data("lid"));
    if (p && p.toff !== e.data("toff")) e.data("toff", p.toff);
  }));
  declutterLabels();
}

/* ---------- Label declutter ----------
   Port tags sit on their own line, toff px from the device. Where many links meet one device they pile up, so after every
   layout, drag and render each tag is slid along its own line (never sideways, so it stays on its link) to the first spot
   that clears the tags already placed, the speed tags, and the device bodies and names. Tags that fit nowhere are hidden
   (class hs/ht/hm) and come back while their device or link is hovered or selected. Everything is in graph units, as are
   the label sizes, so the result holds at every zoom level and in the PNG export. Work is per tag with a spatial grid
   (cost ~ number of links), not pairwise over all tags. */
const TAG_STEP = 6, TAG_MIN = 14, TAG_MAX = 150, TAG_MAX_REVEAL = 260, TAG_FONT = 8.5, TAG_FONT_TENT = 9.5;
const textCtx = document.createElement("canvas").getContext("2d");
const textW = (font, t) => { textCtx.font = font; return textCtx.measureText(t).width; };
const edgeFont = e => e.data("tentative") ? `700 ${TAG_FONT_TENT}px ${FONT}` : `${TAG_FONT}px ${FONT}`;
const boxOf = (cx, cy, w, h, a) => ({ x: cx, y: cy, w, h, a: a || 0 });
function aabb(b) {
  if (!b.a) return { x1: b.x - b.w / 2, y1: b.y - b.h / 2, x2: b.x + b.w / 2, y2: b.y + b.h / 2 };
  const c = Math.abs(Math.cos(b.a)), s = Math.abs(Math.sin(b.a)), hw = (b.w * c + b.h * s) / 2, hh = (b.w * s + b.h * c) / 2;
  return { x1: b.x - hw, y1: b.y - hh, x2: b.x + hw, y2: b.y + hh };
}
function corners(b) {
  const c = Math.cos(b.a), s = Math.sin(b.a), hw = b.w / 2, hh = b.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [b.x + x * c - y * s, b.y + x * s + y * c]);
}
function boxesHit(A, B) {
  const a = A.bb || (A.bb = aabb(A)), b = B.bb || (B.bb = aabb(B));
  if (a.x2 <= b.x1 || b.x2 <= a.x1 || a.y2 <= b.y1 || b.y2 <= a.y1) return false;
  if (!A.a && !B.a) return true;
  const PA = corners(A), PB = corners(B);
  for (const P of [PA, PB]) for (let i = 0; i < 2; i++) {
    const ax = [P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]];
    const pr = Q => { let lo = Infinity, hi = -Infinity; Q.forEach(p => { const d = p[0] * ax[0] + p[1] * ax[1]; lo = Math.min(lo, d); hi = Math.max(hi, d); }); return [lo, hi]; };
    const ra = pr(PA), rb = pr(PB), n = Math.hypot(ax[0], ax[1]) || 1;
    if (ra[1] <= rb[0] + 0.5 * n || rb[1] <= ra[0] + 0.5 * n) return false;
  }
  return true;
}
function makeGrid() {
  const cell = 48, cells = new Map();
  const keys = bb => { const k = []; for (let i = Math.floor(bb.x1 / cell); i <= Math.floor(bb.x2 / cell); i++) for (let j = Math.floor(bb.y1 / cell); j <= Math.floor(bb.y2 / cell); j++) k.push(i + "," + j); return k; };
  return {
    add(b) { b.bb = aabb(b); keys(b.bb).forEach(k => (cells.get(k) || cells.set(k, []).get(k)).push(b)); },
    hits(b) { b.bb = aabb(b); for (const k of keys(b.bb)) { const l = cells.get(k); if (l) for (const o of l) if (o !== b && boxesHit(b, o)) return true; } return false; }
  };
}
/* Points along the drawn line of an edge, source end first: straight, or the quadratic of a parallel link. */
function edgePoly(e) {
  const A = e.sourceEndpoint(), B = e.targetEndpoint(), cpd = e.data("pcount") > 1 ? e.data("cpd") : 0;
  if (!cpd) return [[A.x, A.y], [B.x, B.y]];
  const sp = e.source().position(), tp = e.target().position(), dx = tp.x - sp.x, dy = tp.y - sp.y, len = Math.hypot(dx, dy) || 1;
  const cx = (sp.x + tp.x) / 2 - dy / len * cpd, cy2 = (sp.y + tp.y) / 2 + dx / len * cpd, pts = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10, u = 1 - t;
    pts.push([u * u * A.x + 2 * u * t * cx + t * t * B.x, u * u * A.y + 2 * u * t * cy2 + t * t * B.y]);
  }
  return pts;
}
function polyLen(poly) { let L = 0; for (let i = 1; i < poly.length; i++) L += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]); return L; }
/* Point at arc length d from the first point, and the line's angle there. */
function polyAt(poly, d) {
  let acc = 0;
  for (let i = 1; i < poly.length; i++) {
    const dx = poly[i][0] - poly[i - 1][0], dy = poly[i][1] - poly[i - 1][1], seg = Math.hypot(dx, dy);
    if (acc + seg >= d || i === poly.length - 1) { const f = seg ? (d - acc) / seg : 0; return { x: poly[i - 1][0] + dx * f, y: poly[i - 1][1] + dy * f, ang: Math.atan2(dy, dx) }; }
    acc += seg;
  }
  return { x: poly[0][0], y: poly[0][1], ang: 0 };
}
function nodeObstacles(grids) {
  const grid = { add: b => grids.forEach(g => g.add(b)) };
  cy.nodes().forEach(n => {
    if (n.isParent()) return;
    const p = n.position(), w = n.outerWidth(), h = n.outerHeight();
    grid.add(boxOf(p.x, p.y, w + 2, h + 2));
    const lines = String(n.data("label") || "").split("\n");
    let rows = 0, wid = 0;
    lines.forEach(t => { const tw = textW(`500 11px ${FONT}`, t); rows += Math.max(1, Math.ceil(tw / 130)); wid = Math.max(wid, Math.min(130, tw)); });
    if (wid) grid.add(boxOf(p.x, p.y + h / 2 + 5 + rows * 6.5, wid + 4, rows * 13 + 2));
  });
}
/* One tag per link end: geometry, size and the offsets it may use. */
function tagEnds(e) {
  const ends = [];
  const font = edgeFont(e), fs = e.data("tentative") ? TAG_FONT_TENT : TAG_FONT;
  const poly = edgePoly(e), L = polyLen(poly), rev = poly.slice().reverse();
  [["s", e.data("a_port"), poly, "so"], ["t", e.data("b_port"), rev, "to"]].forEach(([side, text, pl, key]) => {
    if (text && ui.showPorts) ends.push({ e, side, key, poly: pl, L, base: e.data("toff"),
      w: textW(font, text) + 10, h: fs * 1.2 + 7 });
  });
  return ends;
}
function midBox(e) {
  const t = e.data("mid");
  if (!t) return null;
  const poly = edgePoly(e), m = polyAt(poly, polyLen(poly) / 2), font = edgeFont(e), fs = e.data("tentative") ? TAG_FONT_TENT : TAG_FONT;
  let a = m.ang; if (a > Math.PI / 2) a -= Math.PI; else if (a <= -Math.PI / 2) a += Math.PI;
  return boxOf(m.x, m.y, textW(font, t) + 4, fs * 1.2 + 4, a);
}
/* First offset (preferring the current one, then further out, then nearer in) whose box is free; null if none. */
function findSpot(end, grid, maxT, reach) {
  const hi = Math.min(maxT, end.L * (reach || 0.42)), cands = [end.base];
  for (let t = end.base + TAG_STEP; t <= hi; t += TAG_STEP) cands.push(t);
  for (let t = end.base - TAG_STEP; t >= TAG_MIN; t -= TAG_STEP) cands.push(t);
  for (const t of cands) {
    const p = polyAt(end.poly, t), b = boxOf(p.x, p.y, end.w, end.h);
    if (!grid.hits(b)) return { t: Math.round(t), box: b };
  }
  return null;
}
let tagBase = new Map();   // edge id -> the declutter result: { so, to, hs, ht, hm }
let tagGrid = null, tagNodeGrid = null, tagHidden = 0;
function declutterLabels() {
  const t0 = performance.now();
  const edges = cy.edges(), res = new Map();
  tagHidden = 0; tagGrid = null;
  if (!ui.declutter) {
    edges.forEach(e => res.set(e.id(), { so: e.data("toff"), to: e.data("toff"), hs: false, ht: false, hm: false }));
  } else {
    const grid = makeGrid(), ends = [];
    tagNodeGrid = makeGrid();
    nodeObstacles([grid, tagNodeGrid]);
    edges.forEach(e => { res.set(e.id(), { so: e.data("toff"), to: e.data("toff"), hs: false, ht: false, hm: false }); });
    // speed tags first: they stay where they are; one that lands on another speed tag or on a device is hidden
    edges.forEach(e => {
      const b = midBox(e);
      if (!b) return;
      if (grid.hits(b)) { res.get(e.id()).hm = true; return; }
      grid.add(b);
    });
    edges.forEach(e => tagEnds(e).forEach(x => { x.node = x.side === "s" ? e.source().id() : e.target().id(); ends.push(x); }));
    // busiest devices first, then by link id, so the result doesn't depend on drawing order
    ends.forEach(x => { x.ndeg = cy.getElementById(x.node).degree(false); });
    ends.sort((a, b) => b.ndeg - a.ndeg || (a.node < b.node ? -1 : a.node > b.node ? 1 : 0) || cmpLid({ id: a.e.data("lid") }, { id: b.e.data("lid") }));
    ends.forEach(x => {
      const r = res.get(x.e.id()), spot = findSpot(x, grid, TAG_MAX);
      if (!spot) { r[x.side === "s" ? "hs" : "ht"] = true; tagHidden++; return; }
      grid.add(spot.box); x.box = spot.box;
      r[x.key] = spot.t;
    });
    tagGrid = grid;
  }
  cy.batch(() => edges.forEach(e => {
    const r = res.get(e.id());
    ["so", "to"].forEach(k => { if (e.data(k) !== r[k]) e.data(k, r[k]); });
    [["hs", r.hs], ["ht", r.ht], ["hm", r.hm]].forEach(([c, on]) => { if (e.hasClass(c) !== on) e.toggleClass(c, on); });
    if (e.hasClass("rv")) e.removeClass("rv");
  }));
  tagBase = res; revealed = [];
  declutterLabels.ms = performance.now() - t0;
  applyReveal();
}
/* Hover and selection: hidden tags of the hovered/selected devices and links are shown, each at the first free spot
   (further out than usual); the tags already on screen stay where they are. */
let revealed = [], hoverEl = null, revealQueued = false;
function queueReveal() {
  if (revealQueued) return;
  revealQueued = true;
  requestAnimationFrame(() => { revealQueued = false; applyReveal(); });
}
function applyReveal() {
  cy.batch(() => {
    revealed.forEach(e => {
      if (!e.inside()) return;
      const r = tagBase.get(e.id());
      if (!r) return;
      ["so", "to"].forEach(k => { if (e.data(k) !== r[k]) e.data(k, r[k]); });
      e.toggleClass("hs", r.hs).toggleClass("ht", r.ht).toggleClass("hm", r.hm).removeClass("rv");
    });
    revealed = [];
    if (!ui.declutter || !tagGrid) return;
    let want = cy.collection();
    const addNode = n => { if (n.length && !n.isParent()) want = want.union(n.connectedEdges()); };
    if (hoverEl) { if (hoverEl.isNode()) addNode(hoverEl); else if (hoverEl.inside()) want = want.union(hoverEl); }
    if (focusNode) addNode(cy.getElementById(nid(focusNode)));
    want = want.union(cy.edges(":selected"));
    const local = makeGrid(), placed = [];
    want.forEach(e => {
      const r = tagBase.get(e.id());
      if (!r || !(r.hs || r.ht || r.hm)) return;
      revealed.push(e);
      if (r.hm) e.removeClass("hm");
      tagEnds(e).forEach(x => {
        if (!(x.side === "s" ? r.hs : r.ht)) return;
        const both = { hits: b => tagGrid.hits(b) || local.hits(b), add: b => local.add(b) };
        // free spot first; failing that, one that only clashes with other links' tags (the revealed ones are drawn on top)
        const onTop = { hits: b => tagNodeGrid.hits(b) || local.hits(b) };
        const spot = findSpot(x, both, TAG_MAX_REVEAL, 0.85) || findSpot(x, onTop, TAG_MAX_REVEAL, 0.85);
        const t = spot ? spot.t : x.base;
        if (spot) local.add(spot.box);
        e.data(x.key, t); e.removeClass(x.side === "s" ? "hs" : "ht");
      });
      e.addClass("rv");
    });
  });
}
cy.on("mouseover", "node, edge", e => { hoverEl = e.target; queueReveal(); });
cy.on("mouseout", "node, edge", () => { hoverEl = null; queueReveal(); });
cy.on("select unselect", "edge", queueReveal);
cy.container().addEventListener("mouseleave", () => { if (hoverEl) { hoverEl = null; queueReveal(); } });

function render(opts = {}) {
  if (curLayout) { try { curLayout.stop(); } catch {} curLayout = null; }
  const c = palette();
  const els = [];
  rebuildIndex();
  const anyPlaced = state.devices.some(hasPos);
  if (anyPlaced) placeNewDevices();
  if (ui.groupSites) {
    [...new Set(state.devices.map(d => d.site).filter(Boolean))].forEach(s =>
      els.push({ group: "nodes", data: { id: "site::" + s, label: s, isSite: true, color: c.group, shape: "round-rectangle" } }));
  }
  state.devices.forEach(d => {
    const st = stOf(d);
    const data = { id: nid(d.name), name: d.name, status: st, label: d.name + (st === "offline" ? "\n(offline)" : st === "unknown" ? "\n(status unknown)" : ""), type: d.type, color: c.type[d.type] || c.type.other, shape: SHAPES[d.type] || "diamond" };
    if (ui.groupSites && d.site) data.parent = "site::" + d.site;
    const el = { group: "nodes", data };
    if (d.x != null && d.y != null) el.position = { x: d.x, y: d.y };
    els.push(el);
  });
  const vlinks = visibleLinks(), par = parallelInfo(vlinks);
  vlinks.forEach(l => els.push({ group: "edges", data: {
    ...par.get(l.id), so: par.get(l.id).toff, to: par.get(l.id).toff,
    id: eid(l.id), lid: l.id, source: nid(l.a), target: nid(l.b), a_port: l.a_port || "", b_port: l.b_port || "",
    layer: l.layer, media: l.media, speed: l.speed || "", tentative: !!l.tentative,
    mid: [ui.showSpeed ? l.speed : "", l.tentative ? "?" : ""].filter(Boolean).join(" "),
    color: c.media[l.media] || c.media.other
  }}));

  syncGraph(els);
  declutterLabels();
  applyFocus();
  updateCounts();
  renderLegend();
  refreshLists();
  renderIssues();
  renderOutage();
  $("empty").style.display = state.devices.length ? "none" : "grid";

  if (opts.layout || !anyPlaced) runLayout(opts.layout || ui.layout, opts.markDirty !== false && !!opts.layout);
  else if (opts.fit) cy.fit(undefined, 40);
}

/* Diff desired elements against the live graph (by n:/e: ids) and only touch what changed.
   Compound (group-by-site) structure changes fall back to a full rebuild. */
function sameVal(a, b) { return a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b)); }
function fullRebuild(els) {
  const selected = cy.$(":selected").map(e => e.id());
  cy.batch(() => {
    cy.elements().remove();
    cy.add(els);
    cy.edges().toggleClass("noports", !ui.showPorts);
    selected.forEach(id => cy.getElementById(id).select());
  });
}
function syncGraph(els) {
  const wantSites = els.filter(e => e.group === "nodes" && e.data.isSite).map(e => e.data.id).sort().join("\u0000");
  const haveSites = cy.nodes().filter(n => n.data("isSite")).map(n => n.id()).sort().join("\u0000");
  let rebuild = wantSites !== haveSites;
  if (!rebuild) {
    for (const e of els) {
      if (e.group !== "nodes" || e.data.isSite) continue;
      const n = cy.getElementById(e.data.id);
      if (n.length && (n.data("parent") || undefined) !== e.data.parent) { rebuild = true; break; }
    }
  }
  if (rebuild) return fullRebuild(els);
  const want = new Map(els.map(e => [e.data.id, e]));
  cy.batch(() => {
    const drop = cy.elements().filter(x => {
      const w = want.get(x.id());
      if (!w) return true;
      return x.isEdge() && (x.data("source") !== w.data.source || x.data("target") !== w.data.target);
    });
    if (drop.length) drop.remove();
    const add = [];
    els.forEach(e => {
      const x = cy.getElementById(e.data.id);
      if (!x.length) { add.push(e); return; }
      const patch = {};
      for (const k in e.data) if (!sameVal(x.data(k), e.data[k])) patch[k] = e.data[k];
      if (Object.keys(patch).length) x.data(patch);
      if (e.position && x.isNode()) {
        const q = x.position();
        if (q.x !== e.position.x || q.y !== e.position.y) x.position(e.position);
      }
    });
    // parents first so children can attach
    add.sort((a, b) => (a.data.isSite ? 0 : 1) - (b.data.isSite ? 0 : 1) || (a.group === "edges") - (b.group === "edges"));
    if (add.length) cy.add(add);
    cy.edges().forEach(x => { if (x.hasClass("noports") === ui.showPorts) x.toggleClass("noports", !ui.showPorts); });
  });
}

const hasPos = d => Number.isFinite(d.x) && Number.isFinite(d.y);
/* Put devices without a position next to a placed neighbor (or the viewport centre) instead of re-running layout. */
function placeNewDevices() {
  const ext = cy.extent();
  const centre = { x: (ext.x1 + ext.x2) / 2, y: (ext.y1 + ext.y2) / 2 };
  const kids = new Map();
  state.devices.filter(d => !hasPos(d)).forEach(d => {
    const nb = state.links.map(l => l.a === d.name ? dev(l.b) : l.b === d.name ? dev(l.a) : null).find(x => x && hasPos(x));
    const key = nb ? nb.name : "\u0000centre", count = kids.get(key) || 0;
    kids.set(key, count + 1);
    const base = nb || centre, ang = count * 2.4 + 0.6;
    const r = nb ? 110 + 15 * Math.floor(count / 6) : count * 30;
    d.x = Math.round(base.x + Math.cos(ang) * r);
    d.y = Math.round(base.y + Math.sin(ang) * r);
  });
}

let curLayout = null;
const BIG_MAP = 300;
function runLayout(name, markDirty) {
  if (curLayout) { try { curLayout.stop(); } catch {} curLayout = null; }
  if (!cy.nodes().length) return;
  const big = cy.nodes().length > BIG_MAP;
  let o;
  if (name === "breadthfirst") {
    const leaves = cy.nodes().filter(n => !n.isParent());
    let roots = leaves.filter('[type="wan"]');
    if (!roots.length) roots = leaves.filter('[type="router"]');
    o = { name: "breadthfirst", directed: false, spacingFactor: 1.5, avoidOverlap: true, roots: roots.length ? roots : undefined };
  } else if (name === "concentric") {
    o = { name: "concentric", concentric: n => n.degree(), levelWidth: () => 2, spacingFactor: 1.1, minNodeSpacing: 30 };
  } else if (name === "grid") {
    o = { name: "grid", avoidOverlap: true, spacingFactor: 1.2 };
  } else {
    o = { name: "cose", idealEdgeLength: () => 140, nodeRepulsion: () => 1000000, nodeOverlap: 40, edgeElasticity: () => 60,
          gravity: 0.25, numIter: big ? 600 : 2500, componentSpacing: 120, nestingFactor: 1.2, randomize: true };
  }
  // Large force-directed layouts run in animation frames so the page stays responsive.
  const incremental = big && name !== "breadthfirst" && name !== "concentric" && name !== "grid";
  o.animate = incremental ? true : false; o.padding = 40; o.fit = true;
  if (incremental) { o.refresh = 30; o.animationDuration = 0; }
  const layout = cy.layout(o);
  curLayout = layout;
  const prevText = $("saveStatus").textContent, prevWarn = $("saveStatus").classList.contains("warn");
  let done = false;
  const finish = () => {
    if (done) return; done = true;
    if (curLayout === layout) curLayout = null;
    savePositions(); refreshParallel();
    if (markDirty) setDirty();
    else if (big && $("saveStatus").textContent === "Laying out\u2026") status(prevText, prevWarn);
  };
  layout.one("layoutstop", finish);
  if (big) {
    status("Laying out\u2026");
    // let the status paint before the (partly synchronous) setup work begins
    setTimeout(() => { if (curLayout === layout) layout.run(); }, 30);
  } else layout.run();
}

function savePositions() {
  cy.nodes().forEach(n => {
    if (n.isParent()) return;
    const d = dev(n.data("name"));
    if (d) { const p = n.position(); d.x = Math.round(p.x); d.y = Math.round(p.y); }
  });
}
cy.on("dragfree", "node", () => { savePositions(); refreshParallel(); setDirty(); });

/* Focus: VLAN filter or selected-device neighborhood */
let focusNode = null;
function applyFocus() {
  queueReveal();
  cy.elements().removeClass("faded hl");
  const vs = vlanSet(ui.vlan);
  if (focusNode) {
    const n = cy.getElementById(nid(focusNode));
    if (n.length) {
      cy.elements().not(":parent").addClass("faded");
      n.closedNeighborhood().removeClass("faded");
      return;
    }
  }
  if (ui.outageFocus) {
    const bad = cy.nodes().filter(n => !n.isParent() && n.data("status") !== "online");
    cy.elements().not(":parent").addClass("faded");
    const near = bad.closedNeighborhood();
    near.removeClass("faded");
    bad.connectedEdges().addClass("hl");
    return;
  }
  if (vs.size) {
    const keep = cy.edges().filter(e => { const l = lnk(e.data("lid")); return l && linkInVlans(l, vs); });
    cy.elements().addClass("faded");
    keep.removeClass("faded").addClass("hl");
    keep.connectedNodes().removeClass("faded");
    keep.connectedNodes().ancestors().removeClass("faded");
  }
}

cy.on("tap", "node", e => {
  const n = e.target;
  if (n.isParent()) { focusNode = null; cy.$(":selected").unselect(); applyFocus(); clearSelection(); return; }
  focusNode = n.data("name"); applyFocus(); showDevice(focusNode);
});
cy.on("tap", "edge", e => { focusNode = null; applyFocus(); showLink(e.target.data("lid")); });
cy.on("tap", e => {
  if (e.target === cy) { focusNode = null; applyFocus(); clearSelection(); }
});

/* ---------- Side panel: selection ---------- */
function clearSelection() {
  $("selBody").innerHTML = '<p class="hint">Click a device to see its ports and neighbors, or a link to see both ends.</p>';
}
function selectDevice(name, opts) {
  const n = cy.getElementById(nid(name));
  cy.$(":selected").unselect();
  if (n.length) { n.select(); cy.animate({ center: { eles: n }, zoom: Math.max(cy.zoom(), 1.1) }, { duration: 250 }); }
  focusNode = name; applyFocus(); showDevice(name, opts);
}
function selectLink(id, opts) {
  const l = lnk(id);
  if (!l) return;
  if (ui.view !== "both" && l.layer !== ui.view) setView("both");
  const e = cy.getElementById(eid(id));
  cy.$(":selected").unselect();
  if (e.length) { e.select(); cy.animate({ center: { eles: e } }, { duration: 250 }); }
  focusNode = null; applyFocus(); showLink(id, opts);
}

function focusHeading(opts) {
  if (opts && opts.focus) { const h = $("selBody").querySelector("h2.sel"); if (h) h.focus(); }
}
function showDevice(name, opts) {
  const d = dev(name);
  if (!d) return;
  const rows = state.links.filter(l => l.a === name || l.b === name).map(l => {
    const local = l.a === name;
    return { id: l.id, port: local ? l.a_port : l.b_port, nbr: local ? l.b : l.a,
             nbrPort: local ? l.b_port : l.a_port, l };
  }).sort((x, y) => natural(x.port || "~", y.port || "~"));
  $("selBody").innerHTML = `
    <h2 class="sel" tabindex="-1">${esc(d.name)}</h2>
    <div class="seg status-seg" role="group" aria-label="Status">
      ${Object.entries(STATUS).map(([k, v]) => `<button data-st="${k}" aria-pressed="${stOf(d) === k}">${v}</button>`).join("")}
    </div>
    <dl class="kv">
      <dt>Type</dt><dd>${esc(TYPES[d.type] || d.type)}</dd>
      ${d.site ? `<dt>Site</dt><dd>${esc(d.site)}</dd>` : ""}
      ${d.model ? `<dt>Model</dt><dd>${esc(d.model)}</dd>` : ""}
      ${d.mgmt_ip ? `<dt>Mgmt IP</dt><dd>${esc(d.mgmt_ip)}</dd>` : ""}
      ${d.notes ? `<dt>Notes</dt><dd>${esc(d.notes)}</dd>` : ""}
    </dl>
    <div class="actions">
      <button id="sel_edit">Edit device</button>
      <button id="sel_link">Add link from here</button>
      <button class="danger" id="sel_del">Delete</button>
    </div>
    ${rows.length ? `<table>
      <thead><tr><th>Port</th><th>Neighbor</th><th>Their port</th><th>Type</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td class="port"><button type="button" class="linklike" data-link="${esc(r.id)}">${esc(r.port || "(none)")}</button></td>
        <td class="port"><button type="button" class="linklike" data-dev="${esc(r.nbr)}">${esc(r.nbr)}</button></td>
        <td class="port">${esc(r.nbrPort || "")}</td>
        <td>${r.l.tentative ? "<strong>Tentative</strong><br>" : ""}${esc((MEDIA[r.l.layer] || EMPTY)[r.l.media] || r.l.media)}${r.l.layer === "logical" ? " (logical)" : ""}${r.l.vlans ? "<br>VLAN " + esc(r.l.vlans) : ""}</td>
      </tr>`).join("")}</tbody></table>` : '<p class="hint">No links yet.</p>'}`;
  $("selPanel").open = true;
  $("selBody").querySelectorAll(".status-seg button").forEach(b => b.onclick = () => {
    const st = b.dataset.st;
    d.status = st; setDirty(); render(); showDevice(name);
    const nb = $("selBody").querySelector(`.status-seg button[data-st="${st}"]`); if (nb) nb.focus();
  });
  $("sel_edit").onclick = () => editDevice(name);
  $("sel_link").onclick = () => { clearLinkForm(); $("l_a").value = name; $("linkPanel").open = true; $("l_a_port").focus(); };
  $("sel_del").onclick = () => {
    const n = state.links.filter(l => l.a === name || l.b === name).length;
    if (!confirm(`Delete ${name}${n ? ` and its ${n} link${n > 1 ? "s" : ""}` : ""}?`)) return;
    takeSnapshot("delete device " + name);
    state.links = state.links.filter(l => l.a !== name && l.b !== name);
    state.devices = state.devices.filter(x => x.name !== name);
    focusNode = null; reconcileForms(); setDirty(); render(); clearSelection();
  };
  wireLinks($("selBody"));
  if (ro) lockSelection();
  focusHeading(opts);
}

function showLink(id, opts) {
  const l = lnk(id);
  if (!l) return;
  $("selBody").innerHTML = `
    <h2 class="sel" tabindex="-1">${esc(l.a)} to ${esc(l.b)}</h2>
    <table>
      <thead><tr><th></th><th>Device</th><th>Port</th></tr></thead>
      <tbody>
        <tr><td>A</td><td><button type="button" class="linklike" data-dev="${esc(l.a)}">${esc(l.a)}</button></td><td class="port">${esc(l.a_port || "(none)")}</td></tr>
        <tr><td>B</td><td><button type="button" class="linklike" data-dev="${esc(l.b)}">${esc(l.b)}</button></td><td class="port">${esc(l.b_port || "(none)")}</td></tr>
      </tbody>
    </table>
    <dl class="kv">
      <dt>Status</dt><dd>${l.tentative ? "<strong>Tentative</strong>, not confirmed" : "Confirmed"}</dd>
      <dt>Layer</dt><dd>${l.layer === "logical" ? "Logical" : "Physical"}</dd>
      <dt>Type</dt><dd>${esc((MEDIA[l.layer] || EMPTY)[l.media] || l.media)}</dd>
      ${l.speed ? `<dt>Speed</dt><dd>${esc(l.speed)}</dd>` : ""}
      ${l.vlans ? `<dt>VLANs</dt><dd>${esc(l.vlans)}</dd>` : ""}
      ${l.notes ? `<dt>Notes</dt><dd>${esc(l.notes)}</dd>` : ""}
    </dl>
    <div class="actions">
      <button id="sel_edit">Edit link</button>
      <button id="sel_tent">${l.tentative ? "Mark confirmed" : "Mark tentative"}</button>
      <button id="sel_swap">Swap ends</button>
      <button class="danger" id="sel_del">Delete</button>
    </div>`;
  $("selPanel").open = true;
  $("sel_edit").onclick = () => editLink(id);
  $("sel_tent").onclick = () => { l.tentative = !l.tentative; setDirty(); render(); showLink(id); };
  $("sel_swap").onclick = () => {
    [l.a, l.b] = [l.b, l.a]; [l.a_port, l.b_port] = [l.b_port, l.a_port];
    setDirty(); render(); showLink(id);
  };
  $("sel_del").onclick = () => {
    if (!confirm(`Delete link ${l.a} ${l.a_port || ""} to ${l.b} ${l.b_port || ""}?`)) return;
    takeSnapshot("delete link");
    state.links = state.links.filter(x => x.id !== id);
    reconcileForms(); setDirty(); render(); clearSelection();
  };
  wireLinks($("selBody"));
  if (ro) lockSelection();
  focusHeading(opts);
}
function lockSelection() {
  $("selBody").querySelectorAll(".status-seg button").forEach(b => { b.disabled = true; });
  $("selBody").querySelectorAll(".actions").forEach(a => { a.hidden = true; });
}

function wireLinks(root) {
  root.querySelectorAll("button[data-dev]").forEach(a => a.onclick = () => selectDevice(a.dataset.dev, { focus: true }));
  root.querySelectorAll("button[data-link]").forEach(a => a.onclick = () => selectLink(a.dataset.link, { focus: true }));
}

/* ---------- Link form ---------- */
let editingLink = null;
/* Reset an edit form whose target no longer exists */
function reconcileForms() {
  if (editingLink && !lnk(editingLink)) clearLinkForm();
  if (editingDevice && !dev(editingDevice)) clearDeviceForm();
}
function fillMediaOptions(layer, selected) {
  $("l_media").innerHTML = Object.entries(MEDIA[layer]).map(([k, v]) =>
    `<option value="${k}"${k === selected ? " selected" : ""}>${v}</option>`).join("");
}
$("l_layer").onchange = () => fillMediaOptions($("l_layer").value);
function clearLinkForm() {
  editingLink = null;
  ["l_a", "l_a_port", "l_b", "l_b_port", "l_speed", "l_vlans", "l_notes"].forEach(i => $(i).value = "");
  $("l_tentative").checked = false;
  $("l_layer").value = ui.view === "logical" ? "logical" : "physical";
  fillMediaOptions($("l_layer").value);
  $("linkTitle").textContent = "Add link";
  $("l_save").textContent = "Save link";
  msg("l_msg", "");
}
function editLink(id) {
  const l = lnk(id);
  if (!l) return;
  editingLink = id;
  $("l_a").value = l.a; $("l_a_port").value = l.a_port || "";
  $("l_b").value = l.b; $("l_b_port").value = l.b_port || "";
  $("l_layer").value = l.layer; fillMediaOptions(l.layer, l.media);
  $("l_speed").value = l.speed || ""; $("l_vlans").value = l.vlans || ""; $("l_notes").value = l.notes || "";
  $("l_tentative").checked = !!l.tentative;
  $("linkTitle").textContent = "Edit link";
  $("l_save").textContent = "Update link";
  $("linkPanel").open = true;
  $("l_a_port").focus();
}
$("l_clear").onclick = clearLinkForm;
$("l_save").onclick = () => {
  if (ro) return;
  if (editingLink && !lnk(editingLink)) {
    clearLinkForm();
    return msg("l_msg", "That link was deleted, so nothing was updated. Fill in the form to add a new link.", true);
  }
  let a = $("l_a").value.trim(), b = $("l_b").value.trim();
  if (!a || !b) return msg("l_msg", "Enter a device on both ends.", true);
  if (a.toLowerCase() === b.toLowerCase()) return msg("l_msg", "Both ends are the same device. Pick a different device for end B.", true);
  const created = [a, b].filter(ensureDevice);
  a = devCI(a).name; b = devCI(b).name;
  const data = {
    a, a_port: $("l_a_port").value.trim(), b, b_port: $("l_b_port").value.trim(),
    layer: $("l_layer").value, media: $("l_media").value,
    speed: $("l_speed").value.trim(), vlans: $("l_vlans").value.trim(), notes: $("l_notes").value.trim(),
    tentative: $("l_tentative").checked
  };
  let id = editingLink;
  if (id) Object.assign(lnk(id), data);
  else { id = newId(); state.links.push({ id, ...data }); }
  if (ui.view !== "both" && data.layer !== ui.view) setView("both", true);
  if (data.tentative && !ui.showTentative) { ui.showTentative = true; $("showTentative").checked = true; }
  setDirty();
  render();
  const note = created.length ? ` Created ${created.join(" and ")}; set the type under Add device.` : "";
  const keepA = a;
  const wasEdit = !!editingLink;
  clearLinkForm();
  if (!wasEdit) { $("l_a").value = keepA; }
  msg("l_msg", (wasEdit ? "Link updated." : "Link saved.") + note);
  if (!wasEdit) $("l_a_port").focus();
};

/* ---------- Device form ---------- */
let editingDevice = null;
$("d_type").innerHTML = Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
function clearDeviceForm() {
  editingDevice = null;
  ["d_name", "d_site", "d_model", "d_ip", "d_notes"].forEach(i => $(i).value = "");
  $("d_status").value = "online";
  $("d_type").value = "switch";
  $("devTitle").textContent = "Add device";
  $("d_save").textContent = "Save device";
  msg("d_msg", "");
}
function editDevice(name) {
  const d = dev(name);
  if (!d) return;
  editingDevice = name;
  $("d_name").value = d.name; $("d_type").value = d.type; $("d_site").value = d.site || "";
  $("d_model").value = d.model || ""; $("d_ip").value = d.mgmt_ip || ""; $("d_notes").value = d.notes || "";
  $("d_status").value = stOf(d);
  $("devTitle").textContent = "Edit device";
  $("d_save").textContent = "Update device";
  $("devPanel").open = true;
  $("d_name").focus();
}
$("d_clear").onclick = clearDeviceForm;
$("d_save").onclick = () => {
  if (ro) return;
  if (editingDevice && !dev(editingDevice)) {
    clearDeviceForm();
    return msg("d_msg", "That device was deleted, so nothing was updated. Fill in the form to add a new device.", true);
  }
  const name = $("d_name").value.trim();
  if (!name) return msg("d_msg", "Enter a device name.", true);
  if (name !== editingDevice && devCI(name) && devCI(name) !== dev(editingDevice)) return msg("d_msg", `${name} already exists. Use a different name or edit that device.`, true);
  const data = { name, type: $("d_type").value, site: $("d_site").value.trim(),
                 model: $("d_model").value.trim(), mgmt_ip: $("d_ip").value.trim(), status: $("d_status").value, notes: $("d_notes").value.trim() };
  if (editingDevice) {
    const d = dev(editingDevice);
    if (editingDevice !== name) {
      state.links.forEach(l => { if (l.a === editingDevice) l.a = name; if (l.b === editingDevice) l.b = name; });
      if (focusNode === editingDevice) focusNode = name;
    }
    Object.assign(d, data);
  } else {
    const p = cy.extent();
    state.devices.push({ ...data, x: Math.round((p.x1 + p.x2) / 2), y: Math.round((p.y1 + p.y2) / 2) });
  }
  const wasEdit = !!editingDevice;
  setDirty();
  render();
  clearDeviceForm();
  msg("d_msg", wasEdit ? "Device updated." : "Device saved.");
  if (wasEdit) showDevice(name);
};

function msg(id, text, err) { const el = $(id); el.setAttribute("role", err ? "alert" : "status"); el.textContent = text; el.classList.toggle("err", !!err); }

/* ---------- Issues ---------- */
let issueHtml = null;
function renderIssues() {
  const issues = [];
  const used = new Map();
  state.links.filter(l => l.layer === "physical" && !l.tentative).forEach(l => {
    [[l.a, l.a_port], [l.b, l.b_port]].forEach(([d, p]) => {
      if (!p) return;
      const k = d + "\u0000" + p.toLowerCase();
      if (!used.has(k)) used.set(k, []);
      used.get(k).push(l.id);
    });
    if (!l.a_port || !l.b_port)
      issues.push(`<button type="button" class="linklike" data-link="${esc(l.id)}">${esc(l.a)} to ${esc(l.b)}</button> is missing a port on ${!l.a_port && !l.b_port ? "both ends" : "one end"}.`);
  });
  used.forEach((ids, k) => {
    if (ids.length < 2) return;
    const [d, p] = k.split("\u0000");
    issues.push(`<button type="button" class="linklike" data-dev="${esc(d)}">${esc(d)}</button> port ${esc(p)} is used by ${ids.length} physical links: ` +
      ids.map(i => `<button type="button" class="linklike" data-link="${esc(i)}">${esc(i)}</button>`).join(", ") + ".");
  });
  const linked = new Set(state.links.flatMap(l => [l.a, l.b]));
  state.devices.filter(d => !linked.has(d.name)).forEach(d =>
    issues.push(`<button type="button" class="linklike" data-dev="${esc(d.name)}">${esc(d.name)}</button> has no links.`));
  $("issueCount").textContent = issues.length;
  $("issueCount").classList.toggle("warn", issues.length > 0);
  const html = issues.length
    ? issues.map(i => `<div class="issue">${i}</div>`).join("")
    : '<p class="hint">No duplicate ports, missing ports, or unlinked devices.</p>';
  if (html === issueHtml) return;
  issueHtml = html;
  $("issueBody").innerHTML = html;
  wireLinks($("issueBody"));
}

/* ---------- Header controls ---------- */
function setView(v, silent) {
  ui.view = v;
  document.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-pressed", b.dataset.view === v));
  if (!silent) { render(); setDirty(); }
}
document.querySelectorAll("[data-view]").forEach(b => b.onclick = () => setView(b.dataset.view));
$("vlan").oninput = () => { ui.vlan = $("vlan").value.trim(); focusNode = null; applyFocus(); };
$("layout").onchange = () => { ui.layout = $("layout").value; setDirty(); };
$("relayout").onclick = () => runLayout(ui.layout, true);
$("groupSites").onchange = () => { ui.groupSites = $("groupSites").checked; render(); setDirty(); };
$("showPorts").onchange = () => { ui.showPorts = $("showPorts").checked; cy.edges().toggleClass("noports", !ui.showPorts); declutterLabels(); setDirty(); };
$("declutter").onchange = () => { ui.declutter = $("declutter").checked; declutterLabels(); setDirty(); };
$("showSpeed").onchange = () => { ui.showSpeed = $("showSpeed").checked; render(); setDirty(); };
$("showTentative").onchange = () => { ui.showTentative = $("showTentative").checked; render(); setDirty(); };
$("outageFocus").onchange = () => { ui.outageFocus = $("outageFocus").checked; focusNode = null; applyFocus(); };
$("fit").onclick = () => cy.fit(undefined, 40);
let searchQ = "", searchIdx = -1;
$("search").oninput = () => { searchQ = ""; searchIdx = -1; $("searchMsg").textContent = ""; };
$("search").onkeydown = e => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const q = $("search").value.trim().toLowerCase();
  if (!q) { $("searchMsg").textContent = ""; return; }
  const hits = state.devices.filter(d => [d.name, d.mgmt_ip, d.site, d.model].some(f => String(f || "").toLowerCase().includes(q)));
  if (!hits.length) { searchQ = ""; searchIdx = -1; $("searchMsg").textContent = "No match"; return; }
  if (q !== searchQ) { searchQ = q; searchIdx = -1; }
  searchIdx = (searchIdx + 1) % hits.length;
  $("searchMsg").textContent = `Match ${searchIdx + 1} of ${hits.length}`;
  selectDevice(hits[searchIdx].name);
};

function renderOutage() {
  const off = state.devices.filter(d => stOf(d) === "offline");
  const unk = state.devices.filter(d => stOf(d) === "unknown");
  const tent = state.links.filter(l => l.tentative);
  const n = off.length + unk.length;
  $("outageCount").textContent = n;
  $("outageCount").classList.toggle("down", n > 0);
  const list = (arr, fn) => `<div class="outage-list">${arr.map(fn).join("")}</div>`;
  const devRow = d => `<div><button type="button" class="linklike" data-dev="${esc(d.name)}">${esc(d.name)}</button>${d.site ? ", " + esc(d.site) : ""}</div>`;
  $("outageBody").innerHTML = `
    <p class="hint">Click a device and set its status at the top of the Selection panel. Outage focus in the top bar fades everything except offline and unknown devices and their neighbors.</p>
    <h3 class="sub">Offline (${off.length})</h3>${off.length ? list(off, devRow) : '<p class="hint">None.</p>'}
    <h3 class="sub">Status unknown (${unk.length})</h3>${unk.length ? list(unk, devRow) : '<p class="hint">None.</p>'}
    <h3 class="sub">Tentative links (${tent.length})</h3>${tent.length ? list(tent, l =>
      `<div><button type="button" class="linklike" data-link="${esc(l.id)}">${esc(l.a)} ${esc(l.a_port || "")} to ${esc(l.b)} ${esc(l.b_port || "")}</button></div>`) : '<p class="hint">None.</p>'}
    <div class="actions">
      <button id="allOnline"${n ? "" : " disabled"}>Mark all devices online</button>
    </div>`;
  const btn = $("allOnline");
  if (btn) btn.onclick = () => {
    if (!confirm(`Mark ${n} device${n > 1 ? "s" : ""} online?`)) return;
    takeSnapshot("mark all online");
    state.devices.forEach(d => d.status = "online"); setDirty(); render();
  };
  if (ro && btn) btn.parentNode.hidden = true;
  wireLinks($("outageBody"));
}
function updateCounts() {
  const vis = visibleLinks().length;
  const t = `${state.devices.length} devices, ${vis}/${state.links.length} links`;
  if ($("counts").textContent !== t) {
    $("counts").textContent = t;
    $("cy").setAttribute("aria-label", `Network diagram: ${state.devices.length} devices, ${vis} of ${state.links.length} links shown. The Devices list in the side panel is a keyboard-accessible alternative.`);
  }
}
const devRows = new Map();
function renderDeviceList() {
  const body = $("devTableBody");
  const sorted = [...state.devices].sort((a, b) => natural(a.name, b.name));
  const keep = new Set();
  const frag = [];
  sorted.forEach(d => {
    let r = devRows.get(d.name);
    if (!r || r.tr.parentNode !== body) {
      const tr = document.createElement("tr");
      tr.innerHTML = '<th scope="row"><button type="button" class="linklike"></button></th><td></td><td></td>';
      const btn = tr.firstChild.firstChild; btn.dataset.dev = d.name; btn.textContent = d.name;
      wireLinks(tr);
      r = { tr, type: tr.children[1], st: tr.children[2] };
      devRows.set(d.name, r);
    }
    const t = TYPES[d.type] || d.type, st = STATUS[stOf(d)];
    if (r.type.textContent !== t) r.type.textContent = t;
    if (r.st.textContent !== st) r.st.textContent = st;
    keep.add(d.name); frag.push(r.tr);
  });
  devRows.forEach((r, k) => { if (!keep.has(k)) { r.tr.remove(); devRows.delete(k); } });
  const empty = body.querySelector("td[colspan]");
  if (!sorted.length) { if (!empty) { body.innerHTML = '<tr><td colspan="3">No devices.</td></tr>'; } }
  else {
    if (empty) empty.parentNode.remove();
    let cur = body.firstChild;
    frag.forEach(tr => { if (cur === tr) cur = cur.nextSibling; else body.insertBefore(tr, cur); });
  }
  const c = String(state.devices.length);
  if ($("devListCount").textContent !== c) $("devListCount").textContent = c;
}
let listKey = "";
function refreshLists() {
  renderDeviceList();
  const names = state.devices.map(d => d.name), sites = [...new Set(state.devices.map(d => d.site).filter(Boolean))];
  const key = JSON.stringify([names, sites]);
  if (key === listKey) return;
  listKey = key;
  $("deviceList").innerHTML = names.map(n => `<option value="${esc(n)}">`).join("");
  $("siteList").innerHTML = sites.map(s => `<option value="${esc(s)}">`).join("");
}
/* Legend source of truth, shared by the on-screen legend (SVG) and the PNG export (canvas).
   Each item is plain data: {kind, label, ...}. `screen: false` items appear in the export only. */
function legendSections(hasPlan) {
  const c = palette();
  const layers = ui.view === "both" ? ["physical", "logical"] : [ui.view];
  const links = visibleLinks();
  const used = new Set(links.map(l => l.layer + ":" + l.media));
  const linkItems = [];
  layers.forEach(layer => Object.entries(MEDIA[layer]).forEach(([k, v]) => {
    if (!used.has(layer + ":" + k)) return;
    const dash = layer === "logical" ? [5, 3] : (k === "wireless" ? [1.5, 3] : []);
    linkItems.push({ kind: "line", color: c.media[k] || c.media.other, dash,
      label: v + (layer === "logical" && ui.view === "both" ? " (logical)" : "") });
  }));
  if (links.some(l => l.tentative)) linkItems.push({ kind: "tentative", label: "Tentative link" });
  const statusItems = [];
  const sts = new Set(state.devices.map(stOf));
  if (sts.has("online")) statusItems.push({ kind: "status", st: "online", screen: false, label: "Online (filled with device colour)" });
  if (sts.has("offline")) statusItems.push({ kind: "status", st: "offline", label: "Offline device" });
  if (sts.has("unknown")) statusItems.push({ kind: "status", st: "unknown", label: "Status unknown" });
  const typeItems = Object.entries(TYPES).filter(([k]) => state.devices.some(d => (TYPES[d.type] ? d.type : "other") === k))
    .map(([k, v]) => ({ kind: "shape", shape: SHAPES[k], tk: k, color: c.type[k] || c.type.other, screen: false, label: v }));
  const planItems = hasPlan ? [{ kind: "plan", screen: false, label: "Floor plan (background image)" }] : [];
  return [
    { title: "Devices", items: typeItems }, { title: "Links", items: linkItems },
    { title: "Status", items: statusItems }, { title: "Background", items: planItems }
  ];
}
function legendSvg(it) {
  const c = palette();
  if (it.kind === "line")
    return `<svg width="28" height="8" aria-hidden="true"><line x1="0" y1="4" x2="28" y2="4" stroke="${it.color}" stroke-width="3" ${it.dash.length ? `stroke-dasharray="${it.dash.join(" ")}"` : ""}/></svg>`;
  const wrap = inner => `<svg width="28" height="14" aria-hidden="true">${inner}</svg>`;
  if (it.kind === "tentative")
    return wrap(`<line x1="2" y1="7" x2="26" y2="7" stroke="${c.muted}" stroke-width="3" stroke-dasharray="0.1 6" stroke-linecap="round"/><text x="14" y="5" font-size="9" font-weight="700" fill="${c.warn}" text-anchor="middle">?</text>`);
  if (it.st === "offline") return wrap(`<circle cx="14" cy="7" r="5" fill="${c.line}" stroke="${c.down}" stroke-width="2.5"/>`);
  return wrap(`<circle cx="14" cy="7" r="5" fill="none" stroke="${c.warn}" stroke-width="2.5" stroke-dasharray="2.5 2"/>`);
}
function renderLegend() {
  const rows = [];
  legendSections(false).forEach(sec => sec.items.forEach(it => {
    if (it.screen === false) return;
    rows.push(`<div class="row">${legendSvg(it)}${esc(it.label)}</div>`);
  }));
  $("legend").innerHTML = rows.join("");
  $("legend").style.display = rows.length ? "grid" : "none";
}
/* Canvas drawing of one legend icon, centred on (cx, cy) in a 28x16 cell. */
function shapePath(ctx, shape, cx, cy, tk) {
  const w = tk === "patch-panel" ? 24 : tk === "wan" ? 22 : 14, h = tk === "patch-panel" ? 6 : tk === "wan" ? 14 : 14;
  const x = cx - w / 2, y = cy - h / 2;
  ctx.beginPath();
  if (shape === "ellipse") ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (shape === "round-rectangle" || shape === "barrel") ctx.roundRect(x, y, w, h, shape === "barrel" ? 6 : 3);
  else if (shape === "octagon") {
    const k = w * 0.3;
    [[x + k, y], [x + w - k, y], [x + w, y + k], [x + w, y + h - k], [x + w - k, y + h], [x + k, y + h], [x, y + h - k], [x, y + k]]
      .forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
  } else if (shape === "triangle") { ctx.moveTo(cx, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h); }
  else if (shape === "diamond") { ctx.moveTo(cx, y - 1); ctx.lineTo(x + w + 1, cy); ctx.lineTo(cx, y + h + 1); ctx.lineTo(x - 1, cy); }
  else ctx.rect(x, y, w, h);
  ctx.closePath();
}
function drawLegendIcon(ctx, it, cx, cy, c) {
  ctx.save();
  ctx.lineCap = "butt"; ctx.setLineDash([]);
  if (it.kind === "line") {
    ctx.strokeStyle = it.color; ctx.lineWidth = 3; ctx.setLineDash(it.dash);
    ctx.beginPath(); ctx.moveTo(cx - 14, cy); ctx.lineTo(cx + 14, cy); ctx.stroke();
  } else if (it.kind === "tentative") {
    ctx.strokeStyle = c.muted; ctx.lineWidth = 3; ctx.lineCap = "round"; ctx.setLineDash([0.1, 6]);
    ctx.beginPath(); ctx.moveTo(cx - 12, cy + 1); ctx.lineTo(cx + 12, cy + 1); ctx.stroke();
    ctx.setLineDash([]); ctx.fillStyle = c.warn; ctx.font = `700 10px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    ctx.fillText("?", cx, cy - 1);
  } else if (it.kind === "status") {
    ctx.beginPath(); ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    if (it.st === "online") { ctx.fillStyle = c.type.other; ctx.fill(); ctx.strokeStyle = c.surface; ctx.lineWidth = 1; ctx.stroke(); }
    else if (it.st === "offline") { ctx.fillStyle = c.line; ctx.fill(); ctx.strokeStyle = c.down; ctx.lineWidth = 2.5; ctx.stroke(); }
    else { ctx.strokeStyle = c.warn; ctx.lineWidth = 2.5; ctx.setLineDash([2.5, 2]); ctx.stroke(); }
  } else if (it.kind === "shape") {
    shapePath(ctx, it.shape, cx, cy, it.tk);
    ctx.fillStyle = it.color; ctx.fill(); ctx.strokeStyle = c.muted; ctx.lineWidth = 1; ctx.stroke();
  } else if (it.kind === "plan") {
    ctx.fillStyle = c.line; ctx.globalAlpha = 0.5; ctx.fillRect(cx - 12, cy - 7, 24, 14); ctx.globalAlpha = 1;
    ctx.strokeStyle = c.muted; ctx.lineWidth = 1; ctx.strokeRect(cx - 11.5, cy - 6.5, 23, 13);
  }
  ctx.restore();
}
function wrapLines(ctx, text, maxW) {
  const lines = []; let cur = "";
  for (const word of String(text).split(/\s+/)) {
    let w = word;
    while (ctx.measureText(w).width > maxW && w.length > 1) {   // break an over-long single word
      let n = w.length - 1;
      while (n > 1 && ctx.measureText(w.slice(0, n)).width > maxW) n--;
      if (cur) { lines.push(cur); cur = ""; }
      lines.push(w.slice(0, n)); w = w.slice(n);
    }
    const t = cur ? cur + " " + w : w;
    if (cur && ctx.measureText(t).width > maxW) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}
/* Lay out the export legend for a given width (CSS px). Returns {height, draw(ctx, offsetY)}. */
function layoutExportLegend(width, hasPlan, info) {
  const c = palette();
  const m = document.createElement("canvas").getContext("2d");
  const pad = 16, gap = 18, icon = 36, lh = 15, rowGap = 6;
  const font = `12px ${FONT}`, head = `700 12px ${FONT}`;
  m.font = font;
  const secs = legendSections(hasPlan).filter(s => s.items.length);
  const inner = Math.max(120, width - pad * 2);
  const colMax = Math.min(240, inner);
  let colW = 0;
  secs.forEach(s => s.items.forEach(it => { colW = Math.max(colW, Math.min(colMax, icon + m.measureText(it.label).width)); }));
  colW = Math.ceil(colW);
  const cols = Math.max(1, Math.floor((inner + gap) / (colW + gap)));
  let y = pad;
  const out = [];
  m.font = `700 16px ${FONT}`;
  const titleLines = wrapLines(m, info.title, inner);
  titleLines.forEach(t => { out.push({ t, x: pad, y: y + 14, font: `700 16px ${FONT}`, color: c.ink }); y += 20; });
  m.font = font;
  wrapLines(m, info.sub, inner).forEach(t => { out.push({ t, x: pad, y: y + 11, font, color: c.muted }); y += lh; });
  y += 8;
  secs.forEach(sec => {
    out.push({ t: sec.title.toUpperCase(), x: pad, y: y + 10, font: head, color: c.muted });
    y += lh + 3;
    for (let i = 0; i < sec.items.length; i += cols) {
      const row = sec.items.slice(i, i + cols).map(it => ({ it, lines: wrapLines(m, it.label, colW - icon) }));
      const h = Math.max(18, ...row.map(r => r.lines.length * lh));
      row.forEach((r, j) => {
        const x = pad + j * (colW + gap);
        out.push({ icon: r.it, cx: x + 14, cy: y + h / 2 });
        r.lines.forEach((t, k) => out.push({ t, x: x + icon, y: y + (h - r.lines.length * lh) / 2 + k * lh + 11, font, color: c.ink }));
      });
      y += h + rowGap;
    }
    y += 6;
  });
  const height = Math.ceil(y + pad - 6);
  return { height, draw(ctx, top) {
    ctx.save(); ctx.translate(0, top);
    ctx.fillStyle = c.bg; ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = c.line; ctx.fillRect(0, 0, width, 1.5);
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    out.forEach(o => {
      if (o.icon) drawLegendIcon(ctx, o.icon, o.cx, o.cy, c);
      else { ctx.font = o.font; ctx.fillStyle = o.color; ctx.fillText(o.t, o.x, o.y); }
    });
    ctx.restore();
  } };
}

/* ---------- Import / export ---------- */
function download(name, content, type) {
  const url = typeof content === "string" ? URL.createObjectURL(new Blob([content], { type })) : URL.createObjectURL(content);
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const stamp = () => new Date().toISOString().slice(0, 10);
function csvCell(v) { v = String(v ?? ""); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function toCsv(cols, rows) { return [cols.join(","), ...rows.map(r => cols.map(c => csvCell(r[c])).join(","))].join("\n"); }
function parseCsv(text) {
  text = String(text).replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0];
  const cnt = c => firstLine.split(c).length - 1;
  const delim = cnt(",") === 0 && cnt(";") > 0 && cnt(";") >= cnt("\t") ? ";" : (cnt(",") === 0 && cnt("\t") > 0 ? "\t" : ",");
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = ""; if (row.some(x => x.trim())) rows.push(row); row = [];
    } else cell += ch;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/\s+/g, "_"));
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
}

function guarded(label, fn) {
  return async () => {
    try { await fn(); }
    catch (err) { msg("data_msg", label + " failed: " + ((err && err.message) || err), true); }
  };
}
$("exJson").onclick = guarded("JSON export", () => {
  savePositions();
  const planOut = plans.map(p => ({ ...p, image: planImgs.get(p.id) || null }));
  download(`network-map-${stamp()}.json`, JSON.stringify({ version: 1, ...state, plans: planOut }, null, 2), "application/json");
  msg("data_msg", "Exported JSON.");
});
$("exLinks").onclick = guarded("Links CSV export", () => {
  const rows = state.links.map(l => ({ a_device: l.a, a_port: l.a_port, b_device: l.b, b_port: l.b_port,
    layer: l.layer, type: l.media, speed: l.speed, vlans: l.vlans, tentative: l.tentative ? "yes" : "no", notes: l.notes }));
  download(`links-${stamp()}.csv`, toCsv(["a_device", "a_port", "b_device", "b_port", "layer", "type", "speed", "vlans", "tentative", "notes"], rows), "text/csv");
});
$("exDevs").onclick = guarded("Devices CSV export", () => {
  download(`devices-${stamp()}.csv`, toCsv(["name", "type", "site", "model", "mgmt_ip", "status", "notes"], state.devices.map(d => ({ ...d, status: stOf(d) }))), "text/csv");
});
/* ---------- PDF export of the link listing (jsPDF + jspdf-autotable, loaded on first use) ---------- */
const JSPDF_BASE = "https://cdnjs.cloudflare.com/ajax/libs/";
function loadScript(src, integrity) {
  return new Promise((res, rej) => {
    const sc = document.createElement("script");
    sc.src = src; sc.integrity = integrity; sc.crossOrigin = "anonymous";
    sc.onload = () => res();
    sc.onerror = () => { sc.remove(); rej(new Error("load")); };
    document.head.appendChild(sc);
  });
}
let jsPdfReady = null;
function loadJsPdf() {
  return jsPdfReady || (jsPdfReady = (async () => {
    try {
      // jsPDF 4.2.1 and jspdf-autotable 5.0.9, pinned with SRI. The plugin needs jsPDF first.
      await loadScript(JSPDF_BASE + "jspdf/4.2.1/jspdf.umd.min.js", "sha512-plOdviVmws4Y3JAvbnpfKb2hVxKM1lCwsi3vmElYRj+tiDLffZ4FVUj5a8vyKJ9pIgl8JCAHEJ4D1iUKBecswg==");
      await loadScript(JSPDF_BASE + "jspdf-autotable/5.0.9/jspdf.plugin.autotable.min.js", "sha512-p73fJ+Q5sCDFsEa54+EWEEWYipUV2Dc7L+E+yp6jSud5Ht1zbEqiI3OuatH5EDdDLxnOW/UN+FwBu8l+4klwLQ==");
    } catch {
      jsPdfReady = null;
      throw new Error("The PDF library couldn't load. Check your internet connection or content blocker (cdnjs.cloudflare.com), then try again. CSV export still works offline.");
    }
    if (!window.jspdf || !window.jspdf.jsPDF) { jsPdfReady = null; throw new Error("The PDF library couldn't start. Reload the page and try again."); }
    return window.jspdf.jsPDF;
  })());
}
/* The built-in PDF fonts cover Windows-1252 only. Keep those characters; reduce others to their base letter
   (e.g. Å -> A is kept as-is, ő -> o, ł -> l via decomposition) and show "?" when nothing sensible remains. */
const WIN1252_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
function pdfText(v) {
  return String(v ?? "").normalize("NFC").replace(/[\r\n]+/g, "\n").replace(/[^\n]/gu, ch => {
    const c = ch.codePointAt(0);
    if ((c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF) || WIN1252_EXTRA.has(ch)) return ch;
    if (c === 0x09) return " ";
    const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
    return /^[\x20-\x7E]+$/.test(base) ? base : "?";
  });
}
const PDF_STATUS = {
  up: { label: "Up", text: [11, 83, 38], fill: [221, 241, 227] },
  down: { label: "Down", text: [139, 24, 16], fill: [250, 224, 220] },
  unknown: { label: "Unknown", text: [105, 63, 0], fill: [255, 238, 205] }
};
function linkStatus(l) {
  const s = [dev(l.a), dev(l.b)].map(stOf);
  return s.includes("offline") ? "down" : s.includes("unknown") ? "unknown" : "up";
}
function buildPdf(JsPDF, links, scopeText, totalLinks) {
  const doc = new JsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
  const now = new Date(), title = "Network map: link listing";
  doc.setProperties({ title, subject: "Link listing (" + links.length + " links)", creator: "Network map" });
  const M = 10, W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const rows = [...links].sort((x, y) => natural(x.a, y.a) || natural(x.a_port, y.a_port) || natural(x.b, y.b) || natural(x.b_port, y.b_port) || natural(x.id, y.id));
  const counts = { up: 0, down: 0, unknown: 0 };
  let tentative = 0;
  const devs = new Set();
  const body = rows.map(l => {
    const st = linkStatus(l); counts[st]++; if (l.tentative) tentative++;
    devs.add(l.a); devs.add(l.b);
    return [l.id, l.a, l.a_port, l.b, l.b_port, l.layer === "logical" ? "Logical" : "Physical",
      (MEDIA[l.layer] || EMPTY)[l.media] || l.media, l.speed, l.vlans, PDF_STATUS[st].label, l.tentative ? "Yes" : "No", l.notes].map(pdfText);
  });
  doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.setTextColor(20, 30, 45);
  doc.text(title, M, M + 6);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(50, 60, 75);
  const layers = { physical: rows.filter(l => l.layer !== "logical").length };
  layers.logical = rows.length - layers.physical;
  const lines = [
    "Generated " + now.toLocaleString() + ". Scope: " + scopeText + ".",
    `Links in this listing: ${rows.length} of ${totalLinks} in the map (${layers.physical} physical, ${layers.logical} logical). Devices in the map: ${state.devices.length}; devices used by these links: ${devs.size}.`,
    `Link status: ${counts.up} up, ${counts.down} down, ${counts.unknown} unknown. Tentative (unconfirmed) links: ${tentative}.`,
    "Status is derived from the devices at both ends: Down if either end is offline, Unknown if either end is unknown, otherwise Up."
  ].map(pdfText);
  lines.forEach((t, i) => doc.text(doc.splitTextToSize(t, W - 2 * M), M, M + 13 + i * 4.6));
  const widths = [12, 33, 22, 33, 22, 15, 22, 13, 20, 17, 17];   // Notes takes the rest
  const head = ["Link ID", "Device A", "Port A", "Device B", "Port B", "Layer", "Media", "Speed", "VLAN", "Status", "Tentative", "Notes"];
  const columnStyles = {};
  widths.forEach((w, i) => { columnStyles[i] = { cellWidth: w }; });
  columnStyles[11] = { cellWidth: W - 2 * M - widths.reduce((a, b) => a + b, 0) };
  const opts = {
    head: [head], body, startY: M + 13 + lines.length * 4.6 + 1,
    margin: { top: M, right: M, bottom: M + 6, left: M },
    theme: "grid", showHead: "everyPage", rowPageBreak: "avoid",
    styles: { font: "helvetica", fontSize: 7.5, cellPadding: 1.4, overflow: "linebreak", valign: "top", textColor: [25, 32, 42], lineColor: [200, 206, 214], lineWidth: 0.1 },
    headStyles: { fillColor: [31, 42, 55], textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [241, 244, 248] },
    bodyStyles: { fillColor: [255, 255, 255] },
    columnStyles,
    didParseCell: d => {
      if (d.section !== "body") return;
      if (d.column.index === 9) {
        const st = Object.values(PDF_STATUS).find(s => s.label === d.cell.raw) || PDF_STATUS.up;
        d.cell.styles.fillColor = st.fill; d.cell.styles.textColor = st.text; d.cell.styles.fontStyle = "bold";
      } else if (d.column.index === 10 && d.cell.raw === "Yes") {
        d.cell.styles.fontStyle = "bold"; d.cell.styles.textColor = PDF_STATUS.unknown.text;
      }
    }
  };
  if (typeof doc.autoTable === "function") doc.autoTable(opts); else window.jspdf.autoTable(doc, opts);
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(70, 80, 95);
    doc.text("Network map, " + now.toISOString().slice(0, 10), M, H - 6);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 6, { align: "right" });
  }
  return { blob: doc.output("blob"), pages, rows: rows.length };
}
$("exPdf").onclick = async () => {
  const btn = $("exPdf");
  if (btn.disabled) return;
  const all = $("pdfScope").value === "all";
  const links = all ? state.links.filter(l => dev(l.a) && dev(l.b)) : currentViewLinks();
  if (!links.length) { msg("data_msg", "There are no links to export."); return; }
  btn.disabled = true;
  msg("data_msg", "Generating…");
  try {
    const t0 = performance.now();
    const JsPDF = await loadJsPdf();
    await new Promise(r => setTimeout(r, 30));   // let the status text paint before the synchronous build
    const vs = vlanSet(ui.vlan);
    const scopeText = all ? "all links" : "current view (" + [ui.view === "both" ? "physical and logical" : ui.view + " layer",
      ui.showTentative ? "" : "tentative links hidden", vs.size ? "VLAN filter " + ui.vlan.trim() : ""].filter(Boolean).join(", ") + ")";
    const out = buildPdf(JsPDF, links, scopeText, state.links.length);
    download(`network-links-${stamp()}.pdf`, out.blob);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    msg("data_msg", `Exported ${out.rows} link${out.rows === 1 ? "" : "s"} to PDF (${out.pages} page${out.pages === 1 ? "" : "s"}, ${secs} s).`);
  } catch (err) {
    msg("data_msg", "PDF export failed: " + ((err && err.message) || err), true);
  } finally {
    btn.disabled = false;
  }
};
/* The PNG shows the diagram as it is on screen, so port tags that declutter hid stay out of it (unless their device or link is selected). Say so. */
function hiddenTagsNote() {
  const n = cy.edges().filter(e => !e.hasClass("rv") && (e.hasClass("hs") || e.hasClass("ht"))).length;
  if (ui.declutter && ui.showPorts && n)
    msg("data_msg", `Exported. ${n} crowded port tag${n === 1 ? " was" : "s were"} left out of the image; select the device before exporting to include its tags, or untick Declutter labels.`);
}
$("exPng").onclick = async () => {
  try {
    const name = `network-map-${ui.view}-${stamp()}.png`;
    const vis = ro ? [] : plans.filter(p => p.visible && planImgs.get(p.id));   // view-only: the user's own plans never show or export
    const hasEls = cy.elements().length > 0;
    if (!hasEls && !vis.length) throw new Error("There is nothing to export yet.");
    const withLegend = $("exLegend").checked;
    if (!vis.length && !withLegend) {
      download(name, cy.png({ output: "blob", full: true, scale: 2, bg: palette().surface })); hiddenTagsNote(); return;
    }
    const ebb = hasEls ? cy.elements().boundingBox() : null;
    const u = hasEls ? { x1: ebb.x1, y1: ebb.y1, x2: ebb.x2, y2: ebb.y2 } : { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
    vis.forEach(p => {
      u.x1 = Math.min(u.x1, p.x); u.y1 = Math.min(u.y1, p.y);
      u.x2 = Math.max(u.x2, p.x + p.w * p.scale); u.y2 = Math.max(u.y2, p.y + p.h * p.scale);
    });
    const pad = 20;
    const mw = u.x2 - u.x1 + pad * 2, mh = u.y2 - u.y1 + pad * 2;
    // The legend is a separate strip below the map. Narrow maps are centred on a wider canvas so the legend has room.
    const W = withLegend ? Math.max(mw, 380) : mw, x0 = (W - mw) / 2;
    const leg = withLegend ? layoutExportLegend(W, vis.length > 0, {
      title: "Network map: " + (ui.view === "both" ? "physical and logical layers" : ui.view + " layer"),
      sub: `Exported ${stamp()}. ${state.devices.length} device${state.devices.length === 1 ? "" : "s"}, ${visibleLinks().length} link${visibleLinks().length === 1 ? "" : "s"} shown.`
    }) : null;
    const H = mh + (leg ? leg.height : 0);
    const S = Math.min(2, Math.sqrt(60e6 / (W * H)), 16000 / Math.max(W, H));
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(W * S); canvas.height = Math.ceil(H * S);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = palette().surface; ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const p of vis) {
      const img = await loadImage(planImgs.get(p.id));
      ctx.globalAlpha = p.opacity;
      ctx.drawImage(img, (x0 + p.x - u.x1 + pad) * S, (p.y - u.y1 + pad) * S, p.w * p.scale * S, p.h * p.scale * S);
    }
    ctx.globalAlpha = 1;
    if (hasEls) {
      // On high-DPI screens Cytoscape renders the PNG at devicePixelRatio times the requested
      // scale, so size the image by its graph bounds instead of trusting its pixel size.
      const g = await loadImage(cy.png({ output: "base64uri", full: true, scale: S }));
      ctx.drawImage(g, (x0 + ebb.x1 - u.x1 + pad) * S, (ebb.y1 - u.y1 + pad) * S, ebb.w * S, ebb.h * S);
    }
    if (leg) { ctx.save(); ctx.scale(S, S); leg.draw(ctx, mh); ctx.restore(); }
    canvas.toBlob(b => { try { if (!b) throw new Error("The image was too large for this browser."); download(name, b); hiddenTagsNote(); } catch (err) { msg("data_msg", "PNG export failed: " + err.message, true); } }, "image/png");
  } catch (err) {
    msg("data_msg", "PNG export failed: " + ((err && err.message) || err), true);
  }
};
$("exLegend").onchange = () => { ui.exportLegend = $("exLegend").checked; setDirty(); };

$("importFile").onchange = async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || ro || framed) return;
  try {
    if (file.size > BUNDLE.MAX_FILE) throw new Error("The file is " + fmtBytes(file.size) + ", over the " + fmtBytes(BUNDLE.MAX_FILE) + " limit, so it was refused.");
    const text = await file.text();
    if (/\.json$/i.test(file.name) || text.trim().startsWith("{")) {
      let rawData;
      try { rawData = JSON.parse(text); } catch { throw new Error("This file isn't valid JSON. It may be cut off or damaged."); }
      if (rawData && typeof rawData === "object" && rawData.format === BUNDLE.FORMAT) { openBundle(rawData); return; }   // floor-plan bundle: has its own dialog
      const data = normalizeState(rawData);
      if (!data) throw new Error("The JSON needs devices and links arrays.");
      if (framed) return;
      if (state.devices.length && !confirm("Replace your map (" + mySummary() + ") with this file? A copy of your map is kept so you can restore it.")) return;
      if (!backupBeforeReplace("JSON import")) return;
      takeSnapshot("JSON import");
      const dropD = rawData.devices.length - data.devices.length, dropL = rawData.links.length - data.links.length;
      state = { devices: data.devices, links: data.links };
      if (Array.isArray(rawData.plans)) await replacePlansFromJson(rawData.plans);
      focusNode = null; reconcileForms(); render({ fit: true }); setDirty();
      const dropped = [dropL > 0 ? `${dropL} invalid or duplicate link${dropL === 1 ? "" : "s"}` : "", dropD > 0 ? `${dropD} invalid or duplicate device${dropD === 1 ? "" : "s"}` : ""].filter(Boolean);
      msg("data_msg", `Loaded ${state.devices.length} devices and ${state.links.length} links.` + (dropped.length ? " Skipped " + dropped.join(" and ") + "." : ""));
    } else {
      const rows = parseCsv(text);
      if (!rows.length) throw new Error("The CSV has no data rows.");
      const keys = Object.keys(rows[0]);
      if (keys.includes("a_device") && keys.includes("b_device")) {
        takeSnapshot("links CSV import");
        let added = 0, newDevs = 0, skipped = 0, dupes = 0;
        const key = l => [l.a, l.a_port, l.b, l.b_port, l.layer].map(x => String(x).toLowerCase()).join("\u0001");
        const seen = new Set(state.links.map(key));
        rows.forEach(r => {
          if (!r.a_device || !r.b_device) { skipped++; return; }
          if (r.a_device.toLowerCase() === r.b_device.toLowerCase()) { skipped++; return; }
          const layer = (r.layer || "").toLowerCase() === "logical" ? "logical" : "physical";
          const media = (r.type || r.media || "").toLowerCase();
          newDevs += ensureDevice(r.a_device) + ensureDevice(r.b_device);
          const nl = { id: newId(), a: devCI(r.a_device).name, a_port: r.a_port || "", b: devCI(r.b_device).name, b_port: r.b_port || "",
            layer, media: MEDIA[layer][media] ? media : (layer === "logical" ? "other" : "copper"),
            speed: r.speed || "", vlans: r.vlans || "", notes: r.notes || "",
            tentative: /^(y|yes|true|1|tentative)$/i.test(r.tentative || "") };
          const k = key(nl);
          if (seen.has(k)) { dupes++; return; }
          seen.add(k); state.links.push(nl);
          added++;
        });
        setDirty(); render({ fit: !!newDevs });
        msg("data_msg", `Added ${added} links and ${newDevs} new devices.` + (dupes ? ` Skipped ${dupes} duplicate link${dupes === 1 ? "" : "s"}.` : "") + (skipped ? ` Skipped ${skipped} invalid row${skipped === 1 ? "" : "s"}.` : ""));
      } else if (keys.includes("name")) {
        takeSnapshot("devices CSV import");
        let added = 0, updated = 0;
        rows.forEach(r => {
          if (!r.name) return;
          const type = TYPES[(r.type || "").toLowerCase()] ? r.type.toLowerCase() : "other";
          const d = devCI(r.name);
          const data = { type, site: r.site || "", model: r.model || "", mgmt_ip: r.mgmt_ip || r.ip || "", status: STATUS[(r.status || "").toLowerCase()] ? r.status.toLowerCase() : "online", notes: r.notes || "" };
          if (d) { Object.assign(d, data); updated++; } else { state.devices.push({ name: r.name, ...data }); added++; }
        });
        setDirty(); render();
        msg("data_msg", `Added ${added} devices, updated ${updated}.`);
      } else {
        throw new Error("Couldn't tell what this CSV holds. Use a_device and b_device columns for links, or a name column for devices.");
      }
    }
  } catch (err) {
    msg("data_msg", "Import failed: " + err.message, true);
  }
};
$("loadSample").onclick = () => {
  if (ro) return;
  if (state.devices.length && !confirm("Replace the current map with the sample?")) return;
  loadSample(); reconcileForms(); setDirty();
};
$("clearAll").onclick = () => {
  if (ro) return;
  if ((state.devices.length || plans.length) && !confirm("Clear every device, link, and floor plan? The copy saved in this browser is cleared too. Export JSON first if you want a backup.")) return;
  takeSnapshot("clear map");
  state = { devices: [], links: [] }; saveBlocked = false;
  stopPlanEdit(); plans = []; planImgs.clear(); idb.clear().catch(() => {}); renderPlans();
  focusNode = null; ui.vlan = ""; $("vlan").value = ""; $("search").value = "";
  clearLinkForm(); clearDeviceForm(); msg("data_msg", "");
  render(); clearSelection(); saveNow();
  if (storage) status("Map cleared. Changes save automatically in this browser.");
};

function onMq(mq, fn) { if (mq.addEventListener) mq.addEventListener("change", fn); else if (mq.addListener) mq.addListener(fn); }
onMq(window.matchMedia("(prefers-color-scheme: dark)"), () => {
  cy.style(buildStyle()); render();
});
const narrowMq = window.matchMedia("(max-width: 700px)");
const syncOptions = () => { $("hdrOptions").open = !narrowMq.matches; };
syncOptions(); onMq(narrowMq, syncOptions);

/* ---------- Sample data ---------- */
function loadSample() {
  const D = (name, type, site, model, mgmt_ip) => ({ name, type, site, model: model || "", mgmt_ip: mgmt_ip || "", notes: "" });
  const devices = [
    D("ISP-A", "wan", "HQ", "", ""), D("hq-rtr01", "router", "HQ", "ISR 4451", "10.99.0.1"),
    D("hq-fw01", "firewall", "HQ", "PA-3220", "10.99.0.2"),
    D("hq-core01", "switch", "HQ", "C9500-48Y4C", "10.99.0.11"), D("hq-core02", "switch", "HQ", "C9500-48Y4C", "10.99.0.12"),
    D("hq-pp-a01", "patch-panel", "HQ", "24F LC SMF", ""),
    D("hq-acc01", "switch", "HQ", "C9300-48P", "10.99.0.21"), D("hq-acc02", "switch", "HQ", "C9300-48P", "10.99.0.22"),
    D("hq-esx01", "server", "HQ", "R750", "10.99.0.51"), D("hq-ap-2f-01", "ap", "HQ", "", ""),
    D("ISP-B", "wan", "Branch-01", "", ""), D("br-rtr01", "router", "Branch-01", "ISR 1111", "10.98.0.1"),
    D("br-sw01", "switch", "Branch-01", "C9200-24P", "10.98.0.11"), D("br-ap01", "ap", "Branch-01", "", "")
  ];
  let n = 1;
  const P = (a, ap, b, bp, media, speed, vlans, notes) => ({ id: "L" + n++, a, a_port: ap, b, b_port: bp, layer: "physical", media, speed: speed || "", vlans: vlans || "", notes: notes || "" });
  const G = (a, ap, b, bp, media, notes) => ({ id: "L" + n++, a, a_port: ap, b, b_port: bp, layer: "logical", media, speed: "", vlans: "", notes: notes || "" });
  const links = [
    P("ISP-A", "Demarc", "hq-rtr01", "Gi0/0/0", "copper", "1G", "", "Circuit ID ABC-12345"),
    P("hq-rtr01", "Te0/1/0", "hq-fw01", "ethernet1/1", "fiber-mm", "10G"),
    P("hq-fw01", "ethernet1/3", "hq-core01", "Te1/0/48", "fiber-mm", "10G", "10,20,30,99"),
    P("hq-fw01", "ethernet1/4", "hq-core02", "Te1/0/48", "fiber-mm", "10G", "10,20,30,99"),
    P("hq-core01", "Hu1/0/49", "hq-core02", "Hu1/0/49", "dac", "100G", "1-4094"),
    P("hq-core01", "Hu1/0/50", "hq-core02", "Hu1/0/50", "dac", "100G", "1-4094"),
    P("hq-core01", "Te1/0/1", "hq-pp-a01", "Port 1", "fiber-sm", "10G", "", "Jumper J-0101"),
    P("hq-pp-a01", "Port 13", "hq-acc01", "Te1/1/1", "fiber-sm", "10G", "10,20,40,99", "IDF-2 riser"),
    P("hq-core02", "Te1/0/1", "hq-acc01", "Te1/1/2", "fiber-sm", "10G", "10,20,40,99"),
    P("hq-core01", "Te1/0/2", "hq-acc02", "Te1/1/1", "fiber-sm", "10G", "10,20,40,99"),
    P("hq-core02", "Te1/0/2", "hq-acc02", "Te1/1/2", "fiber-sm", "10G", "10,20,40,99"),
    P("hq-core01", "Twe1/0/10", "hq-esx01", "vmnic0", "dac", "25G", "20,30"),
    P("hq-core02", "Twe1/0/10", "hq-esx01", "vmnic1", "dac", "25G", "20,30"),
    P("hq-acc02", "Gi1/0/12", "hq-ap-2f-01", "eth0", "copper", "1G", "10,40"),
    P("ISP-B", "Demarc", "br-rtr01", "Gi0/0/0", "copper", "1G", "", "Circuit ID XYZ-98765"),
    P("br-rtr01", "Gi0/1/0", "br-sw01", "Gi1/0/24", "copper", "1G", "10,20,40"),
    P("br-sw01", "Gi1/0/1", "br-ap01", "eth0", "copper", "1G", "10,40"),
    { ...P("hq-acc01", "Gi1/0/48", "hq-acc02", "", "copper", "1G", "", "Possible old daisy-chain; seen in a 2019 drawing, not verified"), tentative: true },
    G("hq-rtr01", "Tunnel10 172.16.0.1", "br-rtr01", "Tunnel10 172.16.0.2", "tunnel", "IPsec over internet"),
    G("hq-core01", "Po1", "hq-core02", "Po1", "lag", "Hu1/0/49-50, StackWise Virtual link"),
    G("hq-fw01", "ae1.99 10.99.1.1", "hq-core01", "Vl99 10.99.1.2", "routing", "OSPF area 0"),
    G("hq-fw01", "ae1.99 10.99.1.1", "hq-core02", "Vl99 10.99.1.3", "routing", "OSPF area 0"),
    G("hq-rtr01", "Tunnel10", "hq-fw01", "ethernet1/1", "routing", "BGP AS 65001 to 65002")
  ];
  state = { devices, links };
  focusNode = null;
  render({ fit: true });
}

/* ---------- Floor plans ---------- */
let plans = [];                 // { id, name, x, y, w, h, scale, opacity, visible } in graph coordinates
const planImgs = new Map();     // id -> data URL (kept in IndexedDB, not localStorage, because images are large)
let editingPlan = null;

const idb = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open("network-map", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("images");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("images", mode);
      const req = fn(t.objectStore("images"));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  return {
    get: k => tx("readonly", st => st.get(k)),
    put: (k, v) => tx("readwrite", st => st.put(v, k)),
    del: k => tx("readwrite", st => st.delete(k)),
    clear: () => tx("readwrite", st => st.clear()),
    /* One transaction: store every image in `put` (Map id -> data URL) and delete every other key except those in `keep`.
       If anything fails the transaction aborts and the store is left exactly as it was. */
    replaceAll: (put, keep) => tx("readwrite", st => {
      const req = st.getAllKeys();
      req.onsuccess = () => {
        req.result.forEach(k => { if (!keep.has(k) && !put.has(k)) st.delete(k); });
        put.forEach((v, k) => st.put(v, k));
      };
      return req;
    })
  };
})();

function storeImage(id, dataUrl) {
  planImgs.set(id, dataUrl);
  idb.put(id, dataUrl).catch(() =>
    status("Floor plan images can't be saved in this browser. Export JSON to keep them.", true));
}
async function loadPlanImages() {
  for (const p of plans) {
    try { const v = await idb.get(p.id); if (v && !ro) planImgs.set(p.id, v); } catch {}
  }
  renderPlans();
}
async function replacePlansFromJson(list) {
  stopPlanEdit();
  for (const p of plans) idb.del(p.id).catch(() => {});
  planImgs.clear();
  plans = [];
  const seen = new Set();
  (Array.isArray(list) ? list : []).forEach(raw => {
    const p = normalizePlan(raw, { requireImage: true });
    if (!p || seen.has(p.id)) return;
    seen.add(p.id);
    const { image, ...meta } = p;
    plans.push(meta);
    storeImage(p.id, image);
  });
  renderPlans();
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("The image couldn't be read."));
    img.src = src;
  });
}
let pdfReady = null;
function loadPdfJs() {
  const base = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
  return pdfReady || (pdfReady = new Promise((res, rej) => {
    const sc = document.createElement("script");
    sc.src = base + "pdf.min.js";
    sc.integrity = "sha512-q+4liFwdPC/bNdhUpZx6aXDx/h77yEQtn4I1slHydcbZK34nLaR3cAeYSJshoxIOq3mjEf7xJE8YWIUHMn+oCQ==";
    sc.crossOrigin = "anonymous";
    sc.onload = () => {
      if (!window.pdfjsLib) { pdfReady = null; rej(new Error("The PDF reader couldn't start. Export the PDF page as a PNG and import that.")); return; }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.js"; res(window.pdfjsLib);
    };
    sc.onerror = () => { pdfReady = null; rej(new Error("The PDF reader couldn't load. Check your internet connection, or export the PDF page as a PNG and import that.")); };
    document.head.appendChild(sc);
  }));
}
const MAX_PX = 2000;
async function fileToPlanImage(file) {
  // One canvas, one toDataURL pass. The format follows the source: photos stay JPEG, drawings and PDFs stay PNG.
  const canvas = document.createElement("canvas");
  const isPdf = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name);
  const ctx = canvas.getContext("2d");
  try {
    if (isPdf) {
      const lib = await loadPdfJs();
      const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
      const page = await pdf.getPage(1);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(5, MAX_PX / Math.max(v1.width, v1.height)) });
      canvas.width = Math.max(1, Math.round(vp.width)); canvas.height = Math.max(1, Math.round(vp.height));
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    } else {
      const url = URL.createObjectURL(file);
      let img;
      try { img = await loadImage(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
      const w = img.naturalWidth || 1600, h = img.naturalHeight || 1200;
      const k = Math.min(1, MAX_PX / Math.max(w, h));
      canvas.width = Math.max(1, Math.round(w * k)); canvas.height = Math.max(1, Math.round(h * k));
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    }
    const jpeg = /^image\/(jpeg|webp)$/i.test(file.type);
    const dataUrl = jpeg ? canvas.toDataURL("image/jpeg", 0.85) : canvas.toDataURL("image/png");
    return { dataUrl, w: canvas.width, h: canvas.height };
  } finally { canvas.width = canvas.height = 0; }
}

$("planFile").onchange = async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || ro) return;
  msg("plan_msg", "Reading " + file.name + "...");
  try {
    const { dataUrl, w, h } = await fileToPlanImage(file);
    const ext = cy.extent();
    const scale = (ext.w * 0.85) / w;
    const p = {
      id: "P" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: file.name.replace(/\.[^.]+$/, ""), w, h, scale, opacity: 0.6, visible: true,
      x: ext.x1 + (ext.w - w * scale) / 2, y: ext.y1 + (ext.h - h * scale) / 2
    };
    plans.push(p);
    storeImage(p.id, dataUrl);
    renderPlans();
    setDirty();
    msg("plan_msg", "Imported. Move and resize it to line up with your devices.");
    startPlanEdit(p.id);
  } catch (err) {
    msg("plan_msg", "Import failed: " + err.message, true);
  }
};

function syncPlans() {
  const z = cy.zoom(), pan = cy.pan();
  plans.forEach(p => {
    const el = document.getElementById("plan-img-" + p.id);
    if (!el) return;
    el.style.transform = `translate(${pan.x + p.x * z}px, ${pan.y + p.y * z}px) scale(${z * p.scale})`;
    el.style.opacity = p.opacity;
    el.style.display = p.visible ? "" : "none";
  });
}
cy.on("viewport resize", syncPlans);

function renderPlans() {
  const host = $("plans");
  const want = ro ? [] : plans.filter(p => planImgs.get(p.id));
  const keep = new Set(want.map(p => "plan-img-" + p.id));
  [...host.children].forEach(el => { if (!keep.has(el.id)) el.remove(); });
  want.forEach(p => {
    let img = document.getElementById("plan-img-" + p.id);
    const src = planImgs.get(p.id);
    if (!img || img.parentNode !== host) {
      img = document.createElement("img");
      img.id = "plan-img-" + p.id; img.alt = ""; img.draggable = false;
    }
    if (img.getAttribute("src") !== src) img.src = src;
    img.width = Number(p.w) || 100; img.height = Number(p.h) || 100;
    host.appendChild(img);   // keeps DOM order in step with plan order
  });
  const ae = document.activeElement;
  const prevRow = ae && $("planList").contains(ae) && ae.closest(".plan");
  const prevFocus = prevRow ? { id: prevRow.dataset.id, k: ae.dataset.k, act: ae.dataset.act } : null;
  syncPlans();
  $("planCount").textContent = plans.length;
  $("planList").innerHTML = plans.map(p => `
    <div class="plan" data-id="${esc(p.id)}">
      <div class="top">
        <input type="checkbox" data-k="visible" ${p.visible ? "checked" : ""} aria-label="Show ${esc(p.name)}">
        <input type="text" data-k="name" value="${esc(p.name)}" aria-label="Floor plan name">
      </div>
      ${planImgs.get(p.id) ? "" : '<p class="msg err">Image not found in this browser. Import it again or load a JSON backup.</p>'}
      <label class="f">Opacity <input type="range" data-k="opacity" min="0.05" max="1" step="0.05" value="${Number(p.opacity) || 0.6}"></label>
      <div class="actions">
        <button data-act="edit">Move and resize</button>
        <button data-act="fit">Zoom to plan</button>
        <button data-act="back">Send to back</button>
        <button class="danger" data-act="del">Remove</button>
      </div>
    </div>`).join("");
  $("planList").querySelectorAll(".plan").forEach(row => {
    const p = plans.find(x => x.id === row.dataset.id);
    row.querySelector('[data-k="visible"]').onchange = e => { p.visible = e.target.checked; syncPlans(); setDirty(); };
    row.querySelector('[data-k="name"]').onchange = e => { p.name = e.target.value.trim() || "Floor plan"; setDirty(); };
    row.querySelector('[data-k="opacity"]').oninput = e => { p.opacity = +e.target.value; syncPlans(); setDirty(); };
    row.querySelector('[data-act="edit"]').onclick = () => startPlanEdit(p.id);
    row.querySelector('[data-act="fit"]').onclick = () => {
      const ext = cy.extent(), z = cy.zoom();
      const vw = ext.w * z, vh = ext.h * z;
      const nz = Math.min(4, Math.max(0.05, 0.92 * Math.min(vw / (p.w * p.scale), vh / (p.h * p.scale))));
      cy.viewport({ zoom: nz, pan: { x: (vw - p.w * p.scale * nz) / 2 - p.x * nz, y: (vh - p.h * p.scale * nz) / 2 - p.y * nz } });
    };
    row.querySelector('[data-act="back"]').onclick = () => {
      plans = [p, ...plans.filter(x => x !== p)]; renderPlans(); setDirty();
    };
    row.querySelector('[data-act="del"]').onclick = () => {
      if (!confirm(`Remove floor plan "${p.name}"? Devices stay where they are.`)) return;
      if (editingPlan === p.id) stopPlanEdit();
      plans = plans.filter(x => x !== p); planImgs.delete(p.id); idb.del(p.id).catch(() => {});
      renderPlans(); setDirty();
    };
  });
  if (prevFocus) {
    const row = [...$("planList").querySelectorAll(".plan")].find(r => r.dataset.id === prevFocus.id);
    const sel = prevFocus.k ? `[data-k="${prevFocus.k}"]` : `[data-act="${prevFocus.act}"]`;
    const t = row && row.querySelector(sel) || $("planList").querySelector(".plan [data-act]");
    if (t) t.focus();
  }
}

/* Move-and-resize mode: an overlay captures drag and scroll so devices and the map stay put */
function startPlanEdit(id) {
  const p = plans.find(x => x.id === id);
  if (!p) return;
  if (!p.visible) { p.visible = true; renderPlans(); }
  editingPlan = id;
  $("planEdit").hidden = false;
  $("planBar").hidden = false;
  $("planBarText").textContent = `Adjusting "${p.name}": drag or use arrow keys to move (Shift for larger steps), scroll or use the buttons to resize.`;
  $("planEdit").focus();
}
function stopPlanEdit() {
  if (!editingPlan) return;
  const id = editingPlan;
  editingPlan = null;
  const hadFocus = $("planEdit").contains(document.activeElement) || $("planBar").contains(document.activeElement);
  $("planEdit").hidden = true;
  $("planBar").hidden = true;
  setDirty();
  if (hadFocus) {
    const row = [...$("planList").querySelectorAll(".plan")].find(r => r.dataset.id === id);
    const b = row && row.querySelector('[data-act="edit"]');
    if (b) b.focus();
  }
}
function scalePlanAt(p, factor, cx, cy0) {
  const z = cy.zoom(), pan = cy.pan();
  const mx = (cx - pan.x) / z, my = (cy0 - pan.y) / z;
  p.x = mx - (mx - p.x) * factor; p.y = my - (my - p.y) * factor;
  p.scale *= factor;
  syncPlans();
}
(() => {
  const ov = $("planEdit");
  let drag = null;
  ov.addEventListener("pointerdown", e => {
    if (!editingPlan) return;
    drag = { x: e.clientX, y: e.clientY };
    ov.setPointerCapture(e.pointerId);
  });
  ov.addEventListener("pointermove", e => {
    if (!drag) return;
    const p = plans.find(x => x.id === editingPlan), z = cy.zoom();
    p.x += (e.clientX - drag.x) / z; p.y += (e.clientY - drag.y) / z;
    drag = { x: e.clientX, y: e.clientY };
    syncPlans();
  });
  const end = () => { drag = null; };
  ov.addEventListener("pointerup", end);
  ov.addEventListener("pointercancel", end);
  ov.addEventListener("wheel", e => {
    e.preventDefault();
    const p = plans.find(x => x.id === editingPlan);
    if (!p) return;
    const r = ov.getBoundingClientRect();
    scalePlanAt(p, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  const step = f => {
    const p = plans.find(x => x.id === editingPlan);
    if (!p) return;
    const r = ov.getBoundingClientRect();
    scalePlanAt(p, f, r.width / 2, r.height / 2);
  };
  ov.addEventListener("keydown", e => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d || !editingPlan || e.altKey || e.ctrlKey || e.metaKey) return;
    const p = plans.find(x => x.id === editingPlan);
    if (!p) return;
    e.preventDefault();
    const px = e.shiftKey ? 50 : 10, z = cy.zoom();
    p.x += d[0] * px / z; p.y += d[1] * px / z;
    syncPlans();
  });
  $("planSmaller").onclick = () => step(1 / 1.1);
  $("planLarger").onclick = () => step(1.1);
  $("planDone").onclick = stopPlanEdit;
  document.addEventListener("keydown", e => { if (e.key === "Escape" && editingPlan) stopPlanEdit(); });
})();

/* ---------- Share links ----------
   Link = <page URL>#s=<prefix>.<base64url payload>. The payload is the map as JSON (the export shape, plus "c" = creation time in epoch seconds), compressed with
   deflate-raw. "v1." = plain; "e1." = salt(16) + iv(12) + AES-GCM ciphertext of the compressed bytes, key from
   PBKDF2-SHA256. Everything lives in the fragment, which browsers never send to a server. */
const SHARE = { WARN_LEN: 2000, MAX_LINK: 100000, MAX_PAYLOAD: 150000, MAX_JSON: 5 * 1024 * 1024,
  MAX_DEVICES: 1000, MAX_LINKS: 5000, MAX_STR: 1000, PBKDF2: 600000, MIN_PASS: 12 };
/* 256 words, so one random byte picks a word with no modulo bias: each word adds exactly 8 bits. */
const PASS_WORDS = 7;
const WORDLIST = "acid acorn adapt agent album alley amber anchor angle apple april arch arrow atlas attic aunt autumn bacon badge baker banjo barn basil beach bench berry bike birch bison blade blanket bloom boat bonus book boot brave bread brick bridge brook broom bubble bucket cabin cable cactus camel candle canoe canvas cargo carpet castle cedar chalk cherry chess chime cider circus clay cliff clock cloud clover coast cobalt cocoa comet copper coral cotton crane crayon creek crown crystal curve daisy dance delta denim desert diary dinner dragon dream drift drum eagle earth echo elbow ember engine fabric falcon fancy farm feather fence fern ferry fiddle field finch flame flute forest fossil fox frost galaxy garden garlic gentle ginger glacier globe glove goose grain grape gravel grove guitar hammer harbor hazel heron hill honey horizon igloo island ivory jacket jade jelly jungle kettle kite ladder lagoon lantern lemon lilac linen lizard lotus lunar magnet mango maple marble meadow melon mint mirror monkey moon moss mother mountain muffin mural nectar needle nest noodle north novel nutmeg oasis ocean olive onion orange orbit otter oyster paddle palm panda paper peach pearl pebble pepper piano pillow pine planet plum pocket polar pond poppy prairie pumpkin puzzle quartz quilt rabbit radish rain raven reef ribbon river robin rocket rose saddle saffron sailor salmon sand scarf shadow silver slate smile snow spice spider spoon spring squirrel star stone storm sugar summer sunset swan table teapot thistle thunder tiger timber tomato towel tulip tunnel turtle valley velvet violet walnut water willow window winter".split(" ");
function generatePassphrase() {
  const b = crypto.getRandomValues(new Uint8Array(PASS_WORDS));
  return Array.from(b, i => WORDLIST[i]).join("-");
}
class ShareError extends Error {}
class WrongPassphrase extends ShareError {}
const streamOk = name => { try { new window[name]("deflate-raw"); return !!(window.Blob && Blob.prototype.stream); } catch { return false; } };
const canCompress = streamOk("CompressionStream"), canDecompress = streamOk("DecompressionStream");
const canCrypt = !!(window.crypto && crypto.subtle && crypto.getRandomValues);
const SHARE_AAD = new TextEncoder().encode("network-map share e1");
const nfmt = n => Number(n).toLocaleString("en-US");
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");

function toB64u(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64u(t) {
  if (!/^[A-Za-z0-9_-]*$/.test(t) || t.length % 4 === 1) throw new ShareError("The link is damaged or was cut off when it was copied. Ask for it again.");
  let b = t.replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  const bin = atob(b), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
/* Run bytes through a (De)CompressionStream. cap > 0 aborts as soon as the output passes that many bytes (decompression bombs). */
async function pump(bytes, transform, cap) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (cap && total > cap) { reader.cancel().catch(() => {}); throw new ShareError("The shared data expands to more than " + (cap / 1048576) + " MB, so it was refused. It may be damaged or malicious."); }
    chunks.push(value);
  }
  const out = new Uint8Array(total); let o = 0;
  chunks.forEach(c => { out.set(c, o); o += c.length; });
  return out;
}
async function deriveKey(pass, salt, iterations) {
  const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iterations || SHARE.PBKDF2, hash: "SHA-256" }, km, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function encryptBytes(plain, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: SHARE_AAD }, key, plain));
  const out = new Uint8Array(28 + ct.length);
  out.set(salt, 0); out.set(iv, 16); out.set(ct, 28);
  return out;
}
async function decryptBytes(bytes, pass) {
  if (bytes.length < 28 + 16) throw new ShareError("The link is damaged or was cut off when it was copied. Ask for it again.");
  const key = await deriveKey(pass, bytes.slice(0, 16));
  try { return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(16, 28), additionalData: SHARE_AAD }, key, bytes.slice(28))); }
  catch { throw new WrongPassphrase("That passphrase didn't unlock the map. Check it and try again (the link may also be damaged)."); }
}

/* Best-effort IP scrubbing. Each distinct address becomes a stable token ([ip-1], ...) so names and links stay consistent. */
const IPV4_RE = /\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?\b/g;
const IPV6_RE = /(?<![\w:])(?=[0-9a-f:]*:[0-9a-f:]*:)[0-9a-f:]{3,}(?![\w:])/gi;
function shareDocument(o) {
  savePositions();
  const seen = new Map();
  const tok = m => { const k = m.toLowerCase(); if (!seen.has(k)) seen.set(k, "[ip-" + (seen.size + 1) + "]"); return seen.get(k); };
  const sc = v => { v = String(v ?? ""); return o.noIp ? v.replace(IPV4_RE, tok).replace(IPV6_RE, tok) : v; };
  const r1 = n => Math.round(n * 10) / 10;
  // One old-name -> new-name table drives device names and link endpoints, so redaction can't leave dangling endpoints.
  // Two names that redact to the same text (e.g. "10.0.0.1" and a device literally called "[ip-1]") get a suffix, not merged.
  const nameMap = new Map(), usedNames = new Set();
  state.devices.forEach(d => {
    const base = sc(d.name); let n = base, i = 2;
    while (usedNames.has(n.toLowerCase())) n = base + " (" + i++ + ")";
    usedNames.add(n.toLowerCase()); nameMap.set(d.name, n);
  });
  const ep = n => nameMap.has(n) ? nameMap.get(n) : sc(n);
  const devices = state.devices.map(d => {
    const out = { name: nameMap.get(d.name), type: d.type };
    ["site", "model"].forEach(k => { const v = sc(d[k]); if (v) out[k] = v; });
    if (!o.noIp && d.mgmt_ip) out.mgmt_ip = d.mgmt_ip;
    if (!o.noNotes && d.notes) out.notes = sc(d.notes);
    if (stOf(d) !== "online") out.status = stOf(d);
    if (Number.isFinite(d.x) && Number.isFinite(d.y)) { out.x = r1(d.x); out.y = r1(d.y); }
    return out;
  });
  const links = state.links.map(l => {
    const out = { id: l.id, a: ep(l.a), b: ep(l.b), layer: l.layer, media: l.media };
    ["a_port", "b_port", "speed", "vlans"].forEach(k => { const v = sc(l[k]); if (v) out[k] = v; });
    if (!o.noNotes && l.notes) out.notes = sc(l.notes);
    if (l.tentative) out.tentative = true;
    return out;
  });
  return { version: 1, devices, links, plans: [] };
}
/* Creation time: epoch seconds in the payload field "c" (inside the encrypted part for e1 links). It is self-reported by
   the sender, not signed, and untrusted on read: only a finite number between 2020-01-01 and now + 1 day is believed. */
const CREATED_MIN = 1577836800, CREATED_SKEW = 86400;
function validCreated(v, nowSec) {
  nowSec = nowSec === undefined ? Date.now() / 1000 : nowSec;
  return typeof v === "number" && Number.isFinite(v) && v >= CREATED_MIN && v <= nowSec + CREATED_SKEW ? Math.floor(v) : null;
}
function describeCreated(sec) {   // viewer's locale and time zone; text only, never HTML
  const ms = sec * 1000, diff = Date.now() - ms;
  let abs, rel = "";
  try { abs = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(ms); } catch { abs = new Date(ms).toISOString(); }
  try {
    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }), s = Math.max(0, diff) / 1000;
    rel = s < 60 ? rtf.format(0, "second") : s < 3600 ? rtf.format(-Math.floor(s / 60), "minute") : s < 86400 ? rtf.format(-Math.floor(s / 3600), "hour")
      : s < 86400 * 30 ? rtf.format(-Math.floor(s / 86400), "day") : s < 86400 * 365 ? rtf.format(-Math.floor(s / (86400 * 30)), "month") : rtf.format(-Math.floor(s / (86400 * 365)), "year");
  } catch {}
  return { abs, rel, stale: diff > STALE_DAYS * 86400000 };
}
const STALE_DAYS = 30, STALE_TEXT = "This link may be out of date: ask the sender for a newer one.";
async function buildShareLink(o) {
  const doc = shareDocument(o);
  if (o.created) doc.c = o.created;   // older readers only look at devices and links, so an extra field is harmless
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const packed = await pump(json, new CompressionStream("deflate-raw"), 0);
  const body = o.pass ? "e1." + toB64u(await encryptBytes(packed, o.pass)) : "v1." + toB64u(packed);
  return location.href.split("#")[0] + "#s=" + body;
}

/* --- Share UI --- */
const shLen = (t, warn) => { $("sh_len").textContent = t; $("sh_len").classList.toggle("warn", !!warn); };
function invalidateShare() {
  try {
    if (!$("sh_link").value) return;
    $("sh_link").value = ""; $("sh_copy").disabled = true;
    shLen("The map or the options changed. Press Create link again.", true);
  } catch {}
}
(() => {
  const secureNote = "Passphrase protection needs a secure page (https or localhost). This page is open from " +
    (location.protocol === "file:" ? "a file" : "an insecure address") + ", so links can't be encrypted here.";
  if (!canCrypt) {
    $("sh_pass").disabled = true;
    $("sh_passHint").textContent = secureNote;
  }
  if (framed) {
    $("shareBox").disabled = true;
  } else if (!canCompress) {
    $("sh_create").disabled = true;
    shLen("This browser can't compress share links (CompressionStream is not available). Update your browser, or use Export JSON.", true);
  } else if (location.protocol === "file:") {
    shLen("This page is open from a file, so a link made here only works on this computer. Open the https version of the page to make links you can send.", true);
  }
  ["sh_noip", "sh_nonotes", "sh_pass"].forEach(id => $(id).addEventListener("input", invalidateShare));
  $("sh_show").onchange = () => { $("sh_pass").type = $("sh_show").checked ? "text" : "password"; };
  if (!canCrypt) { $("sh_gen").disabled = true; $("sh_show").disabled = true; }
  $("sh_gen").onclick = () => {
    if (!canCrypt) return;
    $("sh_pass").value = generatePassphrase();
    $("sh_show").checked = true; $("sh_pass").type = "text";   // shown so it can be copied; the user is told to send it separately
    invalidateShare();
    shLen("Passphrase generated (" + PASS_WORDS + " random words, about " + PASS_WORDS * 8 + " bits). Copy it now and send it by a different route than the link.");
    $("sh_pass").focus(); $("sh_pass").select();
  };
  $("sh_link").addEventListener("focus", () => $("sh_link").select());
  $("sh_create").onclick = async () => {
    const btn = $("sh_create");
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      $("sh_link").value = ""; $("sh_copy").disabled = true;
      if (!state.devices.length) { msg("data_msg", "There is nothing to share yet. Add a device or a link first.", true); shLen(""); return; }
      const pass = canCrypt ? $("sh_pass").value : "";
      if (pass && [...pass].length < SHARE.MIN_PASS) {
        shLen("The passphrase is too short: use at least " + SHARE.MIN_PASS + " characters, or press Generate passphrase.", true);
        msg("data_msg", "Link not created: a short passphrase can be guessed offline from the link. Use at least " + SHARE.MIN_PASS + " characters.", true);
        $("sh_pass").focus(); return;
      }
      msg("data_msg", pass ? "Encrypting in your browser. This takes a moment..." : "Creating link...");
      const created = validCreated(Math.floor(Date.now() / 1000));
      const link = await buildShareLink({ noIp: $("sh_noip").checked, noNotes: $("sh_nonotes").checked, pass, created });
      const when = created ? " Link created " + describeCreated(created).abs + " from the map as it is now; later changes won't appear in this link." : "";
      if (link.length > SHARE.MAX_LINK) {
        shLen("The link would be " + nfmt(link.length) + " characters, over the " + nfmt(SHARE.MAX_LINK) + " limit.", true);
        msg("data_msg", "This map is too large for a share link. Browsers and apps can't reliably handle links this long. Omit notes or IP addresses to shrink it, or use Export JSON and send the file instead.", true);
        return;
      }
      $("sh_link").value = link; $("sh_copy").disabled = false;
      if (link.length > SHARE.WARN_LEN) shLen("Link length: " + nfmt(link.length) + " characters. Some chat and email apps cut links longer than about " + nfmt(SHARE.WARN_LEN) + " characters, which would break it. Test it before relying on it, or use Export JSON." + when, true);
      else shLen("Link length: " + nfmt(link.length) + " characters." + when);
      msg("data_msg", (pass ? "Encrypted link created. Send the passphrase by a different route than the link." : "Link created. Anyone who has it can read the map.") +
        ($("sh_noip").checked ? " IP addresses were omitted (best effort: check the result)." : "") + ($("sh_nonotes").checked ? " Notes were omitted." : "") + " Floor plans are not included." +
        (location.protocol === "file:" ? " This page is open from a file, so the link only works on this computer." : ""));
    } catch (err) {
      msg("data_msg", "Couldn't create the link: " + ((err && err.message) || err), true);
    } finally { btn.disabled = !canCompress; }
  };
  $("sh_copy").onclick = async () => {
    const f = $("sh_link");
    if (!f.value) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext !== false) {
        await navigator.clipboard.writeText(f.value);
        msg("data_msg", "Link copied to the clipboard."); return;
      }
    } catch {}
    try {
      f.focus(); f.select(); f.setSelectionRange(0, f.value.length);
      if (document.execCommand && document.execCommand("copy")) { msg("data_msg", "Link copied to the clipboard."); return; }
    } catch {}
    msg("data_msg", "Couldn't copy automatically. The link is selected in the field: press Ctrl+C (Cmd+C on Mac) to copy it.", true);
  };
})();

/* --- Opening a link --- */
function parsePayload(p) {
  p = String(p || "").trim();
  if (!p) throw new ShareError("The link has no map data. It may have been cut off when it was copied.");
  if (p.length > SHARE.MAX_PAYLOAD) throw new ShareError("The link is too long to be a share link made by this tool, so it was refused.");
  const m = /^([a-z][0-9]+)\.([\s\S]*)$/.exec(p);
  if (!m || (m[1] !== "v1" && m[1] !== "e1")) throw new ShareError("This link uses a format this page doesn't understand. Ask the sender to create it again, or reload to get the latest version of the page.");
  return { enc: m[1] === "e1", bytes: fromB64u(m[2]) };
}
async function inflateToState(packed) {
  const text = await pump(packed, new DecompressionStream("deflate-raw"), SHARE.MAX_JSON);
  let raw;
  try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(text), (k, v) => typeof v === "string" && v.length > SHARE.MAX_STR ? v.slice(0, SHARE.MAX_STR) : v); }
  catch { throw new ShareError("The shared data isn't a readable map. The link may be damaged."); }
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.devices) || !Array.isArray(raw.links)) throw new ShareError("The shared data isn't a network map.");
  if (raw.devices.length > SHARE.MAX_DEVICES || raw.links.length > SHARE.MAX_LINKS) throw new ShareError("The shared map is larger than this tool accepts (" + nfmt(SHARE.MAX_DEVICES) + " devices, " + nfmt(SHARE.MAX_LINKS) + " links).");
  const d = normalizeState({ devices: raw.devices, links: raw.links });   // untrusted: plans and prefs are never read from a link
  if (!d || (!d.devices.length && !d.links.length)) throw new ShareError("The shared map is empty.");
  if (d.devices.length > SHARE.MAX_DEVICES) throw new ShareError("The shared map is larger than this tool accepts (" + nfmt(SHARE.MAX_DEVICES) + " devices, " + nfmt(SHARE.MAX_LINKS) + " links).");   // links naming unknown devices add devices, so check again
  return { devices: d.devices, links: d.links, created: validCreated(raw.c) };
}

const dlg = $("shareDlg");
let openSeq = 0, pendingBytes = null, pendingData = null;
function dlgShow(part, text) {
  ["shBusy", "shPassForm", "shChoose", "shError"].forEach(id => { $(id).hidden = id !== part; });
  if (part === "shBusy") $("shBusy").textContent = text || "";
  if (!dlg.open) { try { dlg.showModal(); } catch { dlg.setAttribute("open", ""); } }
}
function dlgError(err) {
  const known = err instanceof ShareError;
  const text = known ? err.message : "The link couldn't be read. It may be damaged or cut off. Ask for it again.";
  $("shErrText").textContent = text;
  status("Shared map not opened: " + text, true);
  pendingBytes = pendingData = null;
  dlgShow("shError");
  $("shClose").focus();
}
function dlgClose() {
  openSeq++; pendingBytes = pendingData = null;
  $("shPass").value = "";
  if (dlg.open) { try { dlg.close(); } catch { dlg.removeAttribute("open"); } }
}
function showChoice(data) {
  pendingData = data;
  const counts = plural(data.devices.length, "device") + ", " + plural(data.links.length, "link") + ".";
  const c = data.created ? describeCreated(data.created) : null;
  $("shSummary").textContent = c ? "Shared map from " + c.abs + (c.rel ? " (" + c.rel + ")" : "") + " \u00b7 " + counts : "Shared map: " + counts;
  $("shStale").hidden = !(c && c.stale); $("shStale").textContent = c && c.stale ? STALE_TEXT : "";
  $("shReplaces").textContent = "Import as my copy: " + replacesText();
  dlgShow("shChoose");
  $("shView").focus();
}
async function openShared(payload) {
  if (framed) return;   // never show the import dialog inside someone else's page
  const seq = ++openSeq;
  pendingBytes = pendingData = null;
  try {
    dlgShow("shBusy", "Reading the shared map...");
    if (!canDecompress) throw new ShareError("This browser can't open share links because DecompressionStream is not available. Use a current version of Chrome, Edge, Firefox or Safari.");
    const p = parsePayload(payload);
    if (p.enc) {
      if (!canCrypt) throw new ShareError("This link is passphrase-protected, and unlocking it needs a secure page (https or localhost) where the browser's crypto functions are available. Open the https version of this page and use the link again.");
      pendingBytes = p.bytes;
      $("shPassErr").textContent = "";
      dlgShow("shPassForm");
      $("shPass").focus();
      return;
    }
    const data = await inflateToState(p.bytes);
    if (seq !== openSeq) return;
    showChoice(data);
  } catch (err) { if (seq === openSeq) dlgError(err); }
}
$("shPassForm").addEventListener("submit", async e => {
  e.preventDefault();
  const seq = openSeq, pass = $("shPass").value;
  if (!pendingBytes) return;
  if (!pass) { $("shPassErr").textContent = "Enter the passphrase."; $("shPass").focus(); return; }
  $("shUnlock").disabled = true; $("shPassErr").textContent = "";
  $("shUnlock").textContent = "Unlocking...";
  try {
    const packed = await decryptBytes(pendingBytes, pass);
    const data = await inflateToState(packed);
    if (seq !== openSeq) return;
    $("shPass").value = "";
    showChoice(data);
  } catch (err) {
    if (seq !== openSeq) return;
    if (err instanceof WrongPassphrase) { $("shPassErr").textContent = err.message; $("shPass").select(); $("shPass").focus(); }
    else dlgError(err);
  } finally { $("shUnlock").disabled = false; $("shUnlock").textContent = "Unlock"; }
});
$("shPassCancel").onclick = dlgClose;
$("shCancel").onclick = dlgClose;
$("shClose").onclick = dlgClose;
dlg.addEventListener("cancel", () => { openSeq++; pendingBytes = pendingData = null; $("shPass").value = ""; });
$("shView").onclick = () => { const d = pendingData; dlgClose(); if (d) enterReadOnly(d); };
$("shImport").onclick = () => { const d = pendingData; dlgClose(); if (d) importSharedCopy(d); };

function setReadOnlyUi(on) {
  document.body.classList.toggle("ro", on);
  $("roBanner").hidden = !on; $("roNote").hidden = !on;
  ["linkPanel", "devPanel", "planPanel"].forEach(id => { $(id).hidden = on; });
  ["importFile", "loadSample", "clearAll", "planFile", "restoreBtn", "restoreDiscard"].forEach(id => { $(id).disabled = on || framed; });
  if (!on) showRestoreBox();
  if (!roStash || !on) document.title = "Network map"; else document.title = "Network map (view-only)";
  cy.autoungrabify(on);
}
function enterReadOnly(data) {
  try {
    if (!ro) {
      stopPlanEdit();
      try { savePositions(); } catch {}
      if (saveTimer) saveNow();           // flush the user's own pending edit before parking the map
      clearUndo();
      roStash = { state, plans, imgs: new Map(planImgs), saveBlocked, dirty: ui.dirty, focusNode,
        statusText: $("saveStatus").textContent, statusWarn: $("saveStatus").classList.contains("warn") };
      ro = true;
    }
    state = { devices: data.devices, links: data.links }; plans = []; planImgs.clear();
    saveBlocked = false; ui.dirty = false; focusNode = null;
    setReadOnlyUi(true);
    $("roReplaces").textContent = replacesText();
    const c = data.created ? describeCreated(data.created) : null;
    $("roWhen").hidden = !c;
    $("roWhen").textContent = c ? "Shared map from " + c.abs + (c.rel ? " (" + c.rel + ")" : "") + "." + (c.stale ? " " + STALE_TEXT : "") : "";
    reconcileForms(); renderPlans(); render({ fit: true }); clearSelection();
    status("View-only: shared map, " + plural(state.devices.length, "device") + ", " + plural(state.links.length, "link") + ". Nothing is saved.");
    msg("data_msg", "");
    $("roReturn").focus();
  } catch (err) {
    msg("data_msg", "Couldn't open the shared map: " + ((err && err.message) || err), true);
    if (ro) leaveReadOnly();
  }
}
function leaveReadOnly() {
  const s = roStash;
  if (!ro || !s) return;
  ro = false; roStash = null;
  setReadOnlyUi(false);
  focusNode = null;
  planImgs.clear();
  // localStorage is the source of truth: nothing was written while viewing, but another tab may have saved since.
  let hasStored = false;
  try { hasStored = !!(storage && storage.getItem(STORE_KEY)); } catch {}
  if (hasStored) {
    if (!loadSaved()) status(loadSavedError || "The map saved in this browser couldn't be read.", true);
  } else {
    state = s.state; plans = s.plans; s.imgs.forEach((v, k) => planImgs.set(k, v));
    saveBlocked = s.saveBlocked; ui.dirty = s.dirty;
    render({ fit: true });
    status(s.statusText, s.statusWarn);
  }
  reconcileForms(); renderPlans(); clearSelection();
  showRestoreBox();
  msg("data_msg", "");
}
function importSharedCopy(data) {
  try {
    if (framed) return;
    if (!backupBeforeReplace("shared map import")) return;   // backs up the saved map, also when called from view-only
    if (ro) leaveReadOnly();               // restore the user's map first so the undo snapshot below holds it
    takeSnapshot("shared map import");
    state = { devices: data.devices, links: data.links };
    focusNode = null; reconcileForms(); render({ fit: true }); clearSelection();
    setDirty(); saveNow();
    msg("data_msg", "Imported the shared map: " + plural(state.devices.length, "device") + " and " + plural(state.links.length, "link") + "." +
      (plans.length ? " Your floor plans were kept." : "") + " Your previous map is backed up (Import and export > Restore map from before last import), and Undo restores it for 15 seconds.");
  } catch (err) {
    msg("data_msg", "Couldn't import the shared map: " + ((err && err.message) || err), true);
  }
}
$("restoreBtn").onclick = () => {
  if (ro || framed) return;
  const b = readBackup();
  if (!b || b.bad) { msg("data_msg", "The backup can't be read, so it wasn't restored.", true); return; }
  if (!backupBeforeReplace("restore")) return;   // the map being replaced becomes the new backup
  takeSnapshot("restore backup");
  stopPlanEdit();
  state = { devices: b.n.devices, links: b.n.links };
  plans = b.n.plans; planImgs.clear(); loadPlanImages();
  focusNode = null; saveBlocked = false; reconcileForms(); renderPlans(); render({ fit: true }); clearSelection();
  setDirty(); saveNow(); showRestoreBox();
  msg("data_msg", "Restored your map from before the last import: " + plural(state.devices.length, "device") + ", " + plural(state.links.length, "link") +
    ". The map it replaced is kept as a backup, so pressing the button again swaps back.");
};
$("restoreDiscard").onclick = () => {
  if (ro || framed) return;
  if (!confirm("Discard the backup of your previous map? It can't be recovered afterwards.")) return;
  try { storage.removeItem(BACKUP_KEY); } catch {}
  showRestoreBox(); msg("data_msg", "Backup discarded.");
};
$("roReturn").onclick = () => { leaveReadOnly(); };
$("roImport").onclick = () => { if (ro) importSharedCopy(JSON.parse(JSON.stringify({ devices: state.devices, links: state.links }))); };
/* ---------- Floor-plan bundle ----------
   One .json file with the map and its floor plans:
     { format: "network-map-bundle", version: 1, created, map: { version: 1, devices, links }, plans: [{ id, name, x, y, w, h, scale, opacity, visible, image }] }
   `map` has the shape of Export JSON (without plans), `plans` is in drawing order (first = bottom), `image` is the stored plan image
   (a PNG/JPEG/WebP/GIF data URL, already downscaled to 2000 px). With a passphrase the whole object above is encrypted:
     { format, version: 1, encrypted: true, kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt }, cipher: "AES-GCM", iv, data }
   (salt, iv and data are standard base64; the AES-GCM additional data is "network-map bundle v1").
   Export JSON itself already carries plans: { version: 1, devices, links, plans: [{ id, name, x, y, w, h, scale, opacity, visible, image }] }
   with no size limits, redaction or encryption; its import still works as before. */
const BUNDLE = { FORMAT: "network-map-bundle", VERSION: 1, MAX_FILE: 64 * 1048576, WARN_BYTES: 25 * 1048576, MAX_PLANS: 20,
  MAX_IMG_B64: 12 * 1048576, MAX_DIM: 8000, MIN_ITER: SHARE.PBKDF2, MAX_ITER: 5000000, IMG_TIMEOUT: 20000 };
const BUNDLE_AAD = new TextEncoder().encode("network-map bundle v1");
class BundleError extends Error {}
class BundleWrongPass extends BundleError {}
function fmtBytes(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB"; }
function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(t, what) {
  if (typeof t !== "string" || t.length % 4 || !/^[A-Za-z0-9+\/]*={0,2}$/.test(t)) throw new BundleError("The bundle is damaged (" + what + " is not valid base64).");
  const bin = atob(t), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* --- Export --- */
function buildBundle(o) {
  savePositions();
  const doc = (o.noIp || o.noNotes) ? shareDocument(o) : { devices: state.devices, links: state.links };
  const scrub = v => o.noIp ? String(v).replace(IPV4_RE, "[ip]").replace(IPV6_RE, "[ip]") : v;
  const out = [], missing = [];
  if (o.plans) plans.forEach(p => {
    const image = planImgs.get(p.id);
    if (typeof image !== "string" || image.length > BUNDLE.MAX_IMG_B64 * 2 || !IMG_RE.test(image)) { missing.push(p.name); return; }
    out.push({ id: p.id, name: scrub(p.name), x: p.x, y: p.y, w: p.w, h: p.h, scale: p.scale, opacity: p.opacity, visible: p.visible !== false, image });
  });
  return { env: { format: BUNDLE.FORMAT, version: BUNDLE.VERSION, created: new Date().toISOString(),
    map: { version: 1, devices: doc.devices, links: doc.links }, plans: out }, missing };
}
async function bundleEncrypt(plain, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt, SHARE.PBKDF2);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: BUNDLE_AAD }, key, plain));
  return { format: BUNDLE.FORMAT, version: BUNDLE.VERSION, encrypted: true,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: SHARE.PBKDF2, salt: toB64(salt) }, cipher: "AES-GCM", iv: toB64(iv), data: toB64(ct) };
}
(() => {
  if (!canCrypt) {
    $("bn_pass").disabled = $("bn_gen").disabled = $("bn_show").disabled = true;
    $("bn_passHint").textContent = "Passphrase protection needs a secure page (https or localhost). This page is open from " +
      (location.protocol === "file:" ? "a file" : "an insecure address") + ", so bundles can't be encrypted here. Bundles made without a passphrase are readable by anyone who has the file.";
  }
  if (framed) $("bundleBox").disabled = true;
  $("bn_show").onchange = () => { $("bn_pass").type = $("bn_show").checked ? "text" : "password"; };
  $("bn_gen").onclick = () => {
    if (!canCrypt) return;
    $("bn_pass").value = generatePassphrase();
    $("bn_show").checked = true; $("bn_pass").type = "text";
    msg("data_msg", "Passphrase generated (" + PASS_WORDS + " random words, about " + PASS_WORDS * 8 + " bits). Copy it now and send it by a different route than the file. It can't be recovered if lost.");
    $("bn_pass").focus(); $("bn_pass").select();
  };
  $("bn_export").onclick = async () => {
    const btn = $("bn_export");
    if (btn.disabled || framed) return;
    btn.disabled = true;
    try {
      const pass = canCrypt ? $("bn_pass").value : "";
      if (pass && [...pass].length < SHARE.MIN_PASS) {
        msg("data_msg", "Bundle not created: use a passphrase of at least " + SHARE.MIN_PASS + " characters, or press Generate passphrase.", true);
        $("bn_pass").focus(); return;
      }
      msg("data_msg", pass ? "Encrypting in your browser. This takes a moment..." : "Creating bundle...");
      await new Promise(r => setTimeout(r, 30));   // let the message paint before the heavy work
      const o = { noIp: $("bn_noip").checked, noNotes: $("bn_nonotes").checked, plans: $("bn_plans").checked };
      const { env, missing } = buildBundle(o);
      let text = JSON.stringify(env);
      if (pass) text = JSON.stringify(await bundleEncrypt(new TextEncoder().encode(text), pass));
      const blob = new Blob([text], { type: "application/json" });
      download(`network-map-bundle-${pass ? "encrypted-" : ""}${stamp()}.json`, blob, "application/json");
      const big = blob.size > BUNDLE.WARN_BYTES;
      msg("data_msg", "Exported " + (pass ? "encrypted " : "") + "bundle (" + fmtBytes(blob.size) + "): " + plural(env.map.devices.length, "device") + ", " +
        plural(env.map.links.length, "link") + ", " + plural(env.plans.length, "floor plan") + "." +
        (!o.plans && plans.length ? " Floor plans were not included, as you chose." : "") +
        (o.noIp ? " IP addresses were omitted (best effort: check the result)." : "") + (o.noNotes ? " Notes were omitted." : "") +
        (missing.length ? " NOT included because their image is missing in this browser: " + missing.join(", ") + "." : "") +
        (big ? " This file is large (over " + fmtBytes(BUNDLE.WARN_BYTES) + "): email and chat services may refuse it. Remove floor plans you don't need, or use a file-sharing service." : ""),
        big || missing.length > 0);
    } catch (err) {
      msg("data_msg", "Bundle export failed: " + ((err && err.message) || err), true);
    } finally { btn.disabled = false; }
  };
})();

/* --- Import: everything is validated before anything is touched --- */
function sniffImage(b) {   // magic bytes and, where cheap, the pixel size, read from the header without decoding the image
  const u16 = i => b[i] | (b[i + 1] << 8);
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.length); return { type: "png", w: dv.getUint32(16), h: dv.getUint32(20) };
  }
  if (b.length > 10 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xFF) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xFF) { i++; continue; }
      if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { type: "jpeg", h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
      i += 2 + ((b[i + 2] << 8) | b[i + 3]);
    }
    return { type: "jpeg", w: 0, h: 0 };
  }
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return { type: "gif", w: u16(6), h: u16(8) };
  if (b.length > 30 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const k = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (k === "VP8X") return { type: "webp", w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (k === "VP8 ") return { type: "webp", w: u16(26) & 0x3fff, h: u16(28) & 0x3fff };
    if (k === "VP8L") return { type: "webp", w: 1 + (((b[22] & 0x3f) << 8) | b[21]), h: 1 + (((b[24] & 0xf) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    return { type: "webp", w: 0, h: 0 };
  }
  return null;
}
function decodeImage(src) {   // decode in an <img> (onload/onerror, with a timeout); the element is never added to the page
  return new Promise((res, rej) => {
    const img = new Image();
    const t = setTimeout(() => { img.onload = img.onerror = null; img.src = ""; rej(new Error("timeout")); }, BUNDLE.IMG_TIMEOUT);
    img.onload = () => { clearTimeout(t); res({ w: img.naturalWidth, h: img.naturalHeight }); };
    img.onerror = () => { clearTimeout(t); rej(new Error("decode")); };
    img.src = src;
  });
}
/* Returns { meta, image } or throws a short reason (a string) why this plan can't be imported. */
async function checkPlan(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw "not a floor plan entry";
  const img = raw.image;
  if (typeof img !== "string" || !img) throw "no image";
  if (img.length > BUNDLE.MAX_IMG_B64) throw "image is larger than " + fmtBytes(BUNDLE.MAX_IMG_B64);
  if (!IMG_RE.test(img)) throw "image is not a PNG, JPEG, WebP or GIF data URL";
  const mime = /^data:image\/(\w+);/.exec(img)[1];
  let bytes;
  try { bytes = fromB64(img.slice(img.indexOf(",") + 1), "image"); } catch { throw "image data is damaged"; }
  const sn = sniffImage(bytes);
  if (!sn || sn.type !== mime) throw "image bytes don't match their " + mime.toUpperCase() + " label";
  if (sn.w > BUNDLE.MAX_DIM || sn.h > BUNDLE.MAX_DIM) throw "image is " + sn.w + " x " + sn.h + " px, over the " + BUNDLE.MAX_DIM + " px limit";
  let dim;
  try { dim = await decodeImage(img); } catch (e) { throw e && e.message === "timeout" ? "image took too long to decode" : "image can't be decoded"; }
  if (!dim.w || !dim.h || dim.w > BUNDLE.MAX_DIM || dim.h > BUNDLE.MAX_DIM) throw "image is " + dim.w + " x " + dim.h + " px, over the " + BUNDLE.MAX_DIM + " px limit";
  const meta = normalizePlan(raw, { requireImage: true });
  if (!meta) throw "not a valid floor plan";
  meta.w = dim.w; meta.h = dim.h;   // the image decides its own size; position, scale and opacity come from the file
  return meta;
}
/* b: the (decrypted) bundle object. Returns validated data; throws BundleError for anything that makes the whole bundle unusable. */
async function checkBundle(b, progress, stale) {
  if (!b || typeof b !== "object" || Array.isArray(b) || b.format !== BUNDLE.FORMAT) throw new BundleError("This file isn't a network map bundle.");
  if (b.version !== BUNDLE.VERSION) throw new BundleError("This bundle uses a newer or unknown format version (" + String(b.version).slice(0, 20) + "). Reload the page to get the latest version of this tool, or ask for a new export.");
  if (b.encrypted) throw new BundleError("The bundle inside the encrypted data is itself marked encrypted, so it was refused.");
  const m = b.map;
  if (!m || typeof m !== "object" || !Array.isArray(m.devices) || !Array.isArray(m.links)) throw new BundleError("The bundle has no map (devices and links lists).");
  const big = () => new BundleError("The bundle's map is larger than this tool accepts (" + nfmt(SHARE.MAX_DEVICES) + " devices, " + nfmt(SHARE.MAX_LINKS) + " links).");
  if (m.devices.length > SHARE.MAX_DEVICES || m.links.length > SHARE.MAX_LINKS) throw big();
  const rawPlans = b.plans === undefined ? [] : b.plans;
  if (!Array.isArray(rawPlans)) throw new BundleError("The bundle's floor plans are not a list.");
  if (rawPlans.length > BUNDLE.MAX_PLANS) throw new BundleError("The bundle holds " + nfmt(rawPlans.length) + " floor plans; this tool accepts at most " + BUNDLE.MAX_PLANS + " per bundle, so it was refused. Nothing was changed.");
  const st = normalizeState({ devices: m.devices, links: m.links });
  if (!st) throw new BundleError("The bundle has no readable map.");
  if (st.devices.length > SHARE.MAX_DEVICES) throw big();   // links naming unknown devices add devices
  if (!st.devices.length && !st.links.length && !rawPlans.length) throw new BundleError("The bundle is empty.");
  const good = [], skipped = [];
  for (let i = 0; i < rawPlans.length; i++) {
    if (stale()) return null;
    const r = rawPlans[i];
    const name = ((r && typeof r === "object" && str(r.name)) || "Floor plan " + (i + 1)).slice(0, 60);
    progress("Checking floor plan " + (i + 1) + " of " + rawPlans.length + "...");
    try { good.push({ meta: await checkPlan(r), image: r.image }); }
    catch (why) { skipped.push({ name, why: typeof why === "string" ? why : "can't be read" }); }
  }
  if (stale()) return null;
  const created = new Date(b.created);
  return { state: { devices: st.devices, links: st.links }, plans: good, skipped, created: Number.isNaN(created.getTime()) ? null : created, offered: rawPlans.length };
}

/* --- Import dialog --- */
const bdlg = $("bundleDlg");
let bdSeq = 0, bdPending = null, bdData = null;
const bdStale = seq => () => seq !== bdSeq;
function bdShow(part, text) {
  ["bdBusy", "bdPassForm", "bdChoose", "bdError"].forEach(id => { $(id).hidden = id !== part; });
  if (part === "bdBusy") $("bdBusy").textContent = text || "";
  if (!bdlg.open) { try { bdlg.showModal(); } catch { bdlg.setAttribute("open", ""); } }
}
function bdError(err) {
  const text = err instanceof BundleError ? err.message : "The bundle couldn't be read. It may be damaged or cut off.";
  $("bdErrText").textContent = text;
  status("Bundle not imported: " + text, true);
  bdPending = bdData = null;
  bdShow("bdError");
  $("bdClose").focus();
}
function bdClose() {
  bdSeq++; bdPending = bdData = null;
  $("bdPass").value = "";
  if (bdlg.open) { try { bdlg.close(); } catch { bdlg.removeAttribute("open"); } }
}
function bdUpdateReplaces() {
  const withPlans = bdData && bdData.plans.length && $("bdPlans").checked;
  $("bdReplaces").textContent = withPlans
    ? "Replaces your map (" + mySummary() + ", " + plural(plans.length, "floor plan") + ")."
    : "Replaces your map (" + mySummary() + "). Your " + plural(plans.length, "floor plan") + (plans.length === 1 ? " is" : " are") + " kept.";
}
function bdChoice(d) {
  bdData = d;
  $("bdSummary").textContent = "Bundle" + (d.created ? " made " + d.created.toLocaleDateString() : "") + ": " + plural(d.state.devices.length, "device") + ", " +
    plural(d.state.links.length, "link") + ", " + plural(d.plans.length, "floor plan") + (d.skipped.length ? " (" + d.skipped.length + " of " + d.offered + " can't be imported)" : "") + ".";
  $("bdPlansWrap").hidden = !d.plans.length; $("bdPlans").checked = true;
  const ul = $("bdSkipped"); ul.textContent = "";
  d.skipped.forEach(s => { const li = document.createElement("li"); li.textContent = 'Skipped "' + s.name + '": ' + s.why + "."; ul.appendChild(li); });
  ul.hidden = !d.skipped.length;
  bdUpdateReplaces();
  bdShow("bdChoose");
  $("bdImport").focus();
}
$("bdPlans").onchange = bdUpdateReplaces;
async function bdPrepare(inner, seq) {
  const data = await checkBundle(inner, t => { if (seq === bdSeq) bdShow("bdBusy", t); }, bdStale(seq));
  if (data && seq === bdSeq) bdChoice(data);
}
async function openBundle(env) {
  if (framed || ro) return;   // never show the import dialog inside someone else's page, never replace a shared map being viewed
  const seq = ++bdSeq;
  bdPending = bdData = null;
  try {
    bdShow("bdBusy", "Reading the bundle...");
    if (env.encrypted === true) {
      if (env.version !== BUNDLE.VERSION) throw new BundleError("This bundle uses a newer or unknown format version. Reload the page to get the latest version of this tool, or ask for a new export.");
      const k = env.kdf;
      if (!k || typeof k !== "object" || k.name !== "PBKDF2" || k.hash !== "SHA-256" || env.cipher !== "AES-GCM") throw new BundleError("This bundle is encrypted in a way this tool doesn't support.");
      if (!Number.isInteger(k.iterations) || k.iterations < BUNDLE.MIN_ITER || k.iterations > BUNDLE.MAX_ITER) throw new BundleError("The bundle's encryption settings are outside what this tool accepts (" + nfmt(BUNDLE.MIN_ITER) + " to " + nfmt(BUNDLE.MAX_ITER) + " PBKDF2 iterations), so it was refused.");
      const salt = fromB64(k.salt, "salt"), iv = fromB64(env.iv, "iv");
      if (salt.length < 16 || salt.length > 64 || iv.length !== 12 || typeof env.data !== "string" || env.data.length < 24) throw new BundleError("The bundle's encryption data is damaged or cut off.");
      if (!canCrypt) throw new BundleError("This bundle is passphrase-protected, and unlocking it needs a secure page (https or localhost) where the browser's crypto functions are available. Open the https version of this page and import it again.");
      bdPending = { salt, iv, iterations: k.iterations, data: env.data };
      $("bdPassErr").textContent = "";
      bdShow("bdPassForm");
      $("bdPass").focus();
      return;
    }
    await bdPrepare(env, seq);
  } catch (err) { if (seq === bdSeq) bdError(err); }
}
$("bdPassForm").addEventListener("submit", async e => {
  e.preventDefault();
  const seq = bdSeq, pass = $("bdPass").value, p = bdPending;
  if (!p) return;
  if (!pass) { $("bdPassErr").textContent = "Enter the passphrase."; $("bdPass").focus(); return; }
  $("bdUnlock").disabled = true; $("bdPassErr").textContent = ""; $("bdUnlock").textContent = "Unlocking...";
  try {
    await new Promise(r => setTimeout(r, 30));
    const key = await deriveKey(pass, p.salt, p.iterations);
    let plain;
    try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: p.iv, additionalData: BUNDLE_AAD }, key, fromB64(p.data, "data"))); }
    catch (err) { if (err instanceof BundleError) throw err; throw new BundleWrongPass("That passphrase didn't unlock the bundle. Check it and try again (the file may also be damaged)."); }
    let inner;
    try { inner = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)); } catch { throw new BundleError("The bundle unlocked but its contents aren't readable. The file may be damaged."); }
    if (seq !== bdSeq) return;
    $("bdPass").value = "";
    await bdPrepare(inner, seq);
  } catch (err) {
    if (seq !== bdSeq) return;
    if (err instanceof BundleWrongPass) { $("bdPassErr").textContent = err.message; $("bdPass").select(); $("bdPass").focus(); }
    else bdError(err);
  } finally { $("bdUnlock").disabled = false; $("bdUnlock").textContent = "Unlock"; }
});
$("bdPassCancel").onclick = bdClose;
$("bdCancel").onclick = bdClose;
$("bdClose").onclick = bdClose;
bdlg.addEventListener("cancel", () => { bdSeq++; bdPending = bdData = null; $("bdPass").value = ""; });

/* Replace the map. Order matters: backup, then the floor-plan images in ONE IndexedDB transaction, and only when that succeeded the
   undo snapshot and the in-memory swap. A failure before the swap leaves the map and plans as they were.
   Plans get fresh ids (no clash with existing ones), and the images of the plans being replaced stay in IndexedDB, so the backup
   (which holds plan metadata only) and Undo can still find them. Images of older plans are cleaned up. */
async function applyBundle() {
  const d = bdData;
  if (!d || framed || ro) return;
  const withPlans = d.plans.length > 0 && $("bdPlans").checked;
  const btns = [$("bdImport"), $("bdCancel")];
  btns.forEach(b => { b.disabled = true; });
  try {
    if (!backupBeforeReplace("bundle import")) return;
    let metas = [], imgs = new Map();
    if (withPlans) {
      const t = Date.now().toString(36), r = Math.random().toString(36).slice(2, 6);
      d.plans.forEach((p, i) => { const id = "P" + t + r + i.toString(36); metas.push({ ...p.meta, id }); imgs.set(id, p.image); });
      try { await idb.replaceAll(imgs, new Set(plans.map(p => p.id))); }
      catch { throw new BundleError("The floor plan images couldn't be stored in this browser (storage may be full or blocked). Your map and floor plans were not changed. Try importing again with \"Import floor plans\" unticked."); }
    }
    takeSnapshot("bundle import");
    stopPlanEdit();
    state = { devices: d.state.devices, links: d.state.links };
    if (withPlans) { plans = metas; planImgs.clear(); imgs.forEach((v, k) => planImgs.set(k, v)); }
    focusNode = null; saveBlocked = false;
    reconcileForms(); renderPlans(); render({ fit: true }); clearSelection();
    setDirty(); saveNow(); showRestoreBox();
    bdClose();
    msg("data_msg", "Imported the bundle: " + plural(state.devices.length, "device") + ", " + plural(state.links.length, "link") + ", " + plural(withPlans ? plans.length : 0, "floor plan") + "." +
      (d.skipped.length ? " " + d.skipped.length + " floor plan" + (d.skipped.length === 1 ? " was" : "s were") + " skipped (" + d.skipped.map(s => s.name + ": " + s.why).join("; ") + ")." : "") +
      (!withPlans ? " Your own floor plans were kept." : "") +
      " Your previous map is backed up (Import and export > Restore map from before last import), and Undo restores it for 15 seconds.", d.skipped.length > 0);
    $("importFile").focus();
  } catch (err) {
    bdError(err instanceof BundleError ? err : new BundleError("Couldn't import the bundle: " + ((err && err.message) || err)));
  } finally { btns.forEach(b => { b.disabled = false; }); }
}
$("bdImport").onclick = applyBundle;

window.addEventListener("hashchange", () => {
  if (framed) return;
  const p = takeShareHash();
  if (p !== null) openShared(p);
});

renderPlans();
if (framed) {
  document.body.classList.add("framed");
  $("frameNotice").hidden = false;
  $("frameOpen").href = location.href.split("#")[0] + (initialShare !== null ? "#s=" + initialShare : "");   // the link keeps its map
  ["importFile", "loadSample", "clearAll", "planFile", "roImport"].forEach(id => { $(id).disabled = true; });
}
clearLinkForm();
clearDeviceForm();
if (!loadSaved()) {
  loadSample();
  if (loadSavedError) { status(loadSavedError, true); msg("data_msg", loadSavedError, true); }
  else status(storage ? "Sample map. Changes autosave in this browser."
                 : "Autosave isn't available here. Export JSON to keep changes.", !storage);
}
showRestoreBox();
if (initialShare !== null) openShared(initialShare);
})();
