'use strict';

// ============================================================================
// 店主設定：部署好 Google Apps Script 後，將網址貼在此處，所有客人即可直接自動上傳到你的 Google Drive
// （亦可在網頁右上角「店主設定」即時測試設定）
// ============================================================================
const DEFAULT_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbyeFPiPGoW_oPLvgPqrOgBE3DFWmmVCeX9x10eEg20_hPdPuGiciyvm9wCcCHg-hcLhDg/exec';
const DEFAULT_SHOP_NAME = 'Beyblade X 客製貼紙專門店';
const EXPORT_DPI = 600;
const PPM_600_DPI = Math.round(EXPORT_DPI / 0.0254); // 23622 px/m -> exact inches in Silhouette Studio
const MAX_CART_STICKERS = 20;
const SUBMIT_COOLDOWN_MS = 20000;

const FRAME_SWATCHES = ['#469adc', '#dc2626', '#eab308', '#16a34a', '#9333ea', '#06b6d4', '#ea580c', '#ec4899'];
const BG_SWATCHES = ['#204a87', '#0b0f19', '#ffffff', '#991b1b', '#eab308', '#15803d', '#6d28d9', '#ec4899'];

// Preloaded split master images from the user's Beyblade X Iconic Frame template
const frameLayers = {
  ready: false,
  center: null, // Deep-blue center circle mask
  accent: null, // Light-blue left outer arc mask
  bw: null,     // Black ring + white BEYBLADE X text + ticks + 3 triangles + white arcs
};
const tintCanvas = document.createElement('canvas');
tintCanvas.width = 512;
tintCanvas.height = 512;
const tintCtx = tintCanvas.getContext('2d');

function loadFrameLayerAssets() {
  const src = window.BEY_FRAME_LAYERS;
  if (!src) return Promise.resolve();
  const loadImg = (dataUrl) => new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = dataUrl;
  });
  return Promise.all([loadImg(src.center), loadImg(src.accent), loadImg(src.bw)]).then(([c, a, bw]) => {
    frameLayers.center = c;
    frameLayers.accent = a;
    frameLayers.bw = bw;
    frameLayers.ready = Boolean(c && a && bw);
  });
}

// ============================================================================
// App State
// ============================================================================
const state = {
  templates: [],
  activeSeries: 'UX',
  searchQuery: '',
  selectedTemplate: null,

  // Film selection (required before making each sticker)
  film: 'normal', // 'normal' | 'laser'
  holoPreview: true,

  // Pinned top bar: Beyblade X Iconic Frame (2 independently colorable layers + layer order)
  bxFrameEnabled: false,
  bxFrameColor: '#469adc', // 淺藍色外框主色
  bxFrameOrder: 'above',   // 'above' = 外框蓋住圖片邊緣 | 'below' = 圖片覆蓋在外框上層
  bxFrameRot: 0,           // 0 | 90 | 180 | 270 degrees (keeps BEYBLADE X text readable, never mirrored)
  bgMode: 'black',         // 'black' (unfilled area auto-fills #000000) | 'solid' | 'gradient'
  bgColor1: '#204a87',
  bgColor2: '#0f172a',

  // User image & transform (normalized in 1000-unit template coordinate space)
  userImage: null,
  userImageDataUrl: '',
  userImageName: '',
  imgX: 0,
  imgY: 0,
  imgScale: 1,
  imgRotate: 0,
  flipH: false,
  flipV: false,

  // Dimensions, pattern orientation & quantity
  maskInverted: false, // true = rotate Beyblade cutout pattern 180° before placing custom image
  widthInch: 0.67,
  qty: 1,

  // Multi-sticker cart
  cart: [],
  editingCartId: null,
  lastOrderResult: null,
  lastSubmitAt: 0,

  // Add-template wizard state
  pendingNewTpl: null,

  // Settings (persisted in localStorage; always fall back to verified DEFAULT_APPS_SCRIPT_URL)
  gasUrl: (localStorage.getItem('bey_gas_url') || '').endsWith('/exec')
    ? localStorage.getItem('bey_gas_url')
    : DEFAULT_APPS_SCRIPT_URL,
  shopName: localStorage.getItem('bey_shop_name') || DEFAULT_SHOP_NAME,
};

// ============================================================================
// DOM References
// ============================================================================
const el = {
  filmSelector: document.getElementById('filmSelector'),
  holoPreviewWrap: document.getElementById('holoPreviewWrap'),
  holoPreviewToggle: document.getElementById('holoPreviewToggle'),
  holoPreviewTag: document.getElementById('holoPreviewTag'),
  activeFilmBadge: document.getElementById('activeFilmBadge'),

  bxFrameToggle: document.getElementById('bxFrameToggle'),
  bxFrameControls: document.getElementById('bxFrameControls'),
  bxFrameColor: document.getElementById('bxFrameColor'),
  bxFrameSwatches: document.getElementById('bxFrameSwatches'),
  frameOrderSelector: document.getElementById('frameOrderSelector'),
  frameRotateSelector: document.getElementById('frameRotateSelector'),

  bgModeSelector: document.getElementById('bgModeSelector'),
  bgColorControls: document.getElementById('bgColorControls'),
  bgColor1: document.getElementById('bgColor1'),
  bgColor2: document.getElementById('bgColor2'),
  bgSwatches: document.getElementById('bgSwatches'),

  seriesTabs: document.querySelectorAll('.series-tab'),
  templateSearch: document.getElementById('templateSearch'),
  templateCountLabel: document.getElementById('templateCountLabel'),
  templateGrid: document.getElementById('templateGrid'),

  activeSeriesBadge: document.getElementById('activeSeriesBadge'),
  activeBeyName: document.getElementById('activeBeyName'),
  activeBeySpecs: document.getElementById('activeBeySpecs'),
  invertPatternBtn: document.getElementById('invertPatternBtn'),

  canvasStage: document.getElementById('canvasStage'),
  editorCanvas: document.getElementById('editorCanvas'),
  dropOverlay: document.getElementById('dropOverlay'),
  imageFileInput: document.getElementById('imageFileInput'),
  uploadImageBtn: document.getElementById('uploadImageBtn'),

  zoomSlider: document.getElementById('zoomSlider'),
  zoomValue: document.getElementById('zoomValue'),
  rotateSlider: document.getElementById('rotateSlider'),
  rotateValue: document.getElementById('rotateValue'),
  flipHBtn: document.getElementById('flipHBtn'),
  flipVBtn: document.getElementById('flipVBtn'),
  fitFillBtn: document.getElementById('fitFillBtn'),
  resetTransformBtn: document.getElementById('resetTransformBtn'),

  widthInchInput: document.getElementById('widthInchInput'),
  resetWidthBtn: document.getElementById('resetWidthBtn'),
  computedSizeInfo: document.getElementById('computedSizeInfo'),

  qtyMinusBtn: document.getElementById('qtyMinusBtn'),
  qtyPlusBtn: document.getElementById('qtyPlusBtn'),
  qtyInput: document.getElementById('qtyInput'),
  addToCartBtn: document.getElementById('addToCartBtn'),
  cancelEditCartBtn: document.getElementById('cancelEditCartBtn'),
  downloadSingleBtn: document.getElementById('downloadSingleBtn'),

  headerCartCount: document.getElementById('headerCartCount'),
  jumpToCartBtn: document.getElementById('jumpToCartBtn'),
  cartSection: document.getElementById('cartSection'),
  cartTitleCount: document.getElementById('cartTitleCount'),
  cartSummaryText: document.getElementById('cartSummaryText'),
  cartList: document.getElementById('cartList'),
  clearCartBtn: document.getElementById('clearCartBtn'),
  downloadZipBtn: document.getElementById('downloadZipBtn'),
  openSubmitOrderBtn: document.getElementById('openSubmitOrderBtn'),

  submitOrderDialog: document.getElementById('submitOrderDialog'),
  submitOrderForm: document.getElementById('submitOrderForm'),
  submitFormStep: document.getElementById('submitFormStep'),
  submitSuccessStep: document.getElementById('submitSuccessStep'),
  submitDialogFooter: document.getElementById('submitDialogFooter'),
  dialogOrderBreakdown: document.getElementById('dialogOrderBreakdown'),
  customerNameInput: document.getElementById('customerNameInput'),
  orderNoteInput: document.getElementById('orderNoteInput'),
  submitStatusBox: document.getElementById('submitStatusBox'),
  confirmSubmitBtn: document.getElementById('confirmSubmitBtn'),
  confirmedOrderId: document.getElementById('confirmedOrderId'),
  igCopyText: document.getElementById('igCopyText'),
  copyIgMsgBtn: document.getElementById('copyIgMsgBtn'),
  downloadOrderCardBtn: document.getElementById('downloadOrderCardBtn'),
  downloadSuccessZipBtn: document.getElementById('downloadSuccessZipBtn'),

  openAddTemplateBtn: document.getElementById('openAddTemplateBtn'),
  addTemplateDialog: document.getElementById('addTemplateDialog'),
  addTemplateForm: document.getElementById('addTemplateForm'),
  newTplFileInput: document.getElementById('newTplFileInput'),
  pickNewTplBtn: document.getElementById('pickNewTplBtn'),
  newTplOrigCanvas: document.getElementById('newTplOrigCanvas'),
  newTplMaskCanvas: document.getElementById('newTplMaskCanvas'),
  newTplSnapCircle: document.getElementById('newTplSnapCircle'),
  newTplKeepHole: document.getElementById('newTplKeepHole'),
  newTplSeries: document.getElementById('newTplSeries'),
  newTplNameZh: document.getElementById('newTplNameZh'),
  newTplNameEn: document.getElementById('newTplNameEn'),
  newTplCode: document.getElementById('newTplCode'),
  newTplSpin: document.getElementById('newTplSpin'),
  newTplAccent: document.getElementById('newTplAccent'),
  saveNewTplBtn: document.getElementById('saveNewTplBtn'),
  exportCatalogBtn: document.getElementById('exportCatalogBtn'),

  openSettingsBtn: document.getElementById('openSettingsBtn'),
  settingsDialog: document.getElementById('settingsDialog'),
  settingsForm: document.getElementById('settingsForm'),
  gasUrlInput: document.getElementById('gasUrlInput'),
  shopNameInput: document.getElementById('shopNameInput'),
  settingsStatusText: document.getElementById('settingsStatusText'),

  cartPreviewDialog: document.getElementById('cartPreviewDialog'),
  cartPreviewTitle: document.getElementById('cartPreviewTitle'),
  cartPreviewImg: document.getElementById('cartPreviewImg'),
  cartPreviewMeta: document.getElementById('cartPreviewMeta'),
  cartPreviewEditBtn: document.getElementById('cartPreviewEditBtn'),
  cartPreviewDownloadBtn: document.getElementById('cartPreviewDownloadBtn'),

  toastContainer: document.getElementById('toastContainer'),
};

const ctx = el.editorCanvas.getContext('2d');

// ============================================================================
// Toast & Dialog Helpers (Modern Web Guidance compliant)
// ============================================================================
function showToast(msg, duration = 2600) {
  const div = document.createElement('div');
  div.className = 'toast';
  div.textContent = msg;
  el.toastContainer.appendChild(div);
  setTimeout(() => div.remove(), duration);
}

function setupModernDialogsAndForms() {
  // Safari fallback for <dialog closedby="any">
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
      dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e, dialog)) dialog.close(); });
    });
  }

  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => { dialog.returnValue = ''; });
    dialog.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => dialog.close());
    });
  });

  // Sync aria-invalid & error link with :user-invalid
  const linkError = (input, shown) => {
    const errorId = input.dataset?.error;
    if (!errorId) return;
    const ids = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' '));
    else input.removeAttribute('aria-describedby');
  };
  const syncAria = (input) => {
    if (!input.matches?.('input, select, textarea')) return;
    const invalid = CSS.supports('selector(:user-invalid)')
      ? input.matches(':user-invalid')
      : input.classList.contains('user-invalid-fallback');
    input.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    linkError(input, invalid);
  };
  document.querySelectorAll('input, select, textarea').forEach((node) => {
    node.setAttribute('aria-invalid', 'false');
  });
  document.addEventListener('blur', (e) => syncAria(e.target), true);
  document.addEventListener('input', (e) => {
    if (e.target.hasAttribute?.('aria-invalid')) syncAria(e.target);
  });
}

// ============================================================================
// IndexedDB Storage for Custom Templates & Persistent Sticker Cart (Survives F5!)
// ============================================================================
const DB_NAME = 'BeybladeStickerTemplatesDB';
const DB_STORE = 'custom_templates';
const CART_STORE = 'cart_items';

function openTemplateDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) {
        req.result.createObjectStore(DB_STORE, { keyPath: 'id' });
      }
      if (!req.result.objectStoreNames.contains(CART_STORE)) {
        req.result.createObjectStore(CART_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadCartFromDB() {
  try {
    const db = await openTemplateDB();
    const rows = await new Promise((resolve, reject) => {
      const tx = db.transaction(CART_STORE, 'readonly');
      const req = tx.objectStore(CART_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    rows.sort((a, b) => (a.orderIdx || 0) - (b.orderIdx || 0));
    return rows.map((row) => {
      const bytes = row.bytes instanceof Uint8Array ? row.bytes : new Uint8Array(row.bytes);
      return {
        ...row,
        bytes,
        blob: new Blob([bytes], { type: 'image/png' }),
      };
    });
  } catch {
    return [];
  }
}

async function persistCartToDB() {
  try {
    const db = await openTemplateDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CART_STORE, 'readwrite');
      const store = tx.objectStore(CART_STORE);
      store.clear();
      state.cart.forEach((item, idx) => {
        // Store raw Uint8Array bytes (skip Blob so Safari/iOS IndexedDB never trips)
        const { blob, ...serializable } = item;
        store.put({ ...serializable, orderIdx: idx });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* ignore storage quota errors gracefully */ }
}

async function loadCustomTemplates() {
  try {
    const db = await openTemplateDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

async function saveCustomTemplateToDB(tpl) {
  const db = await openTemplateDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(tpl);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================================
// CRC32 + Exact 600 DPI PNG pHYs Chunk Injector + Zero-Dep UTF-8 ZIP Builder
// ============================================================================
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes, start = 0, len = bytes.length - start) {
  let c = 0xffffffff;
  for (let i = start; i < start + len; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function injectPngDpi(pngBytes, dpi = EXPORT_DPI) {
  const ppm = Math.round(dpi / 0.0254);
  // Build 21-byte pHYs chunk: 4(len=9) + 4("pHYs") + 9(data) + 4(crc)
  const phys = new Uint8Array(21);
  const dv = new DataView(phys.buffer);
  dv.setUint32(0, 9, false);
  phys[4] = 0x70; phys[5] = 0x48; phys[6] = 0x59; phys[7] = 0x73; // "pHYs"
  dv.setUint32(8, ppm, false);
  dv.setUint32(12, ppm, false);
  phys[16] = 1; // unit = meter
  dv.setUint32(17, crc32(phys, 4, 13), false);

  // Strip any existing pHYs and insert immediately after IHDR (offset 33)
  const outParts = [pngBytes.subarray(0, 8)];
  let pos = 8;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let inserted = false;
  while (pos + 12 <= pngBytes.length) {
    const chunkLen = view.getUint32(pos, false);
    const type = String.fromCharCode(pngBytes[pos + 4], pngBytes[pos + 5], pngBytes[pos + 6], pngBytes[pos + 7]);
    const total = 12 + chunkLen;
    if (type !== 'pHYs') {
      outParts.push(pngBytes.subarray(pos, pos + total));
    }
    if (type === 'IHDR' && !inserted) {
      outParts.push(phys);
      inserted = true;
    }
    pos += total;
    if (type === 'IEND') break;
  }

  const totalLen = outParts.reduce((s, p) => s + p.length, 0);
  const merged = new Uint8Array(totalLen);
  let off = 0;
  for (const part of outParts) {
    merged.set(part, off);
    off += part.length;
  }
  return merged;
}

function buildZip(files) {
  // files: [{ path: string, bytes: Uint8Array }]
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  for (const f of files) {
    const nameBytes = encoder.encode(f.path);
    const data = f.bytes;
    const fileCrc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(local.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true); // UTF-8 flag
    ldv.setUint16(8, 0, true); // STORE (PNGs are already compressed)
    ldv.setUint16(10, dosTime, true);
    ldv.setUint16(12, dosDate, true);
    ldv.setUint32(14, fileCrc, true);
    ldv.setUint32(18, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    localParts.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(central.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true); // UTF-8
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, dosTime, true);
    cdv.setUint16(14, dosDate, true);
    cdv.setUint32(16, fileCrc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const all = [...localParts, ...centralParts, eocd];
  const totalLen = all.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(totalLen);
  let p = 0;
  for (const part of all) { out.set(part, p); p += part.length; }
  return new Blob([out], { type: 'application/zip' });
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ============================================================================
// Beyblade X Iconic Frame (2 Independent Recolorable Layers from Master Template)
// Layer 1 (Deep Blue Center Circle) -> draws behind user image
// Layer 2 (Light Blue Outer Arc + Black/White Ring & Text) -> draws ABOVE or BELOW user image
// ============================================================================
function drawTintedMask(maskImg, fillStyle) {
  const s = tintCanvas.width;
  tintCtx.clearRect(0, 0, s, s);
  tintCtx.globalCompositeOperation = 'source-over';
  tintCtx.drawImage(maskImg, 0, 0, s, s);
  tintCtx.globalCompositeOperation = 'source-in';
  tintCtx.fillStyle = fillStyle;
  tintCtx.fillRect(0, 0, s, s);
  tintCtx.globalCompositeOperation = 'source-over';
  return tintCanvas;
}

function getFrameBox(vw, vh) {
  // Fit master circular frame neatly onto outer circle diameter = max(vw, vh)
  const size = Math.max(vw, vh);
  return { x: (vw - size) / 2, y: (vh - size) / 2, size };
}

function drawBeybladeXCenterLayer(c, vw, vh, opts) {
  if (!frameLayers.ready) return;
  const { x, y, size } = getFrameBox(vw, vh);
  let fillStyle = '#000000';
  if (opts.bgMode === 'solid') {
    fillStyle = opts.bgColor1;
  } else if (opts.bgMode === 'gradient') {
    const g = tintCtx.createLinearGradient(0, 0, tintCanvas.width, tintCanvas.height);
    g.addColorStop(0, opts.bgColor1);
    g.addColorStop(1, opts.bgColor2);
    fillStyle = g;
  }
  const tinted = drawTintedMask(frameLayers.center, fillStyle);
  c.save();
  if (opts.bxFrameRot) {
    c.translate(vw / 2, vh / 2);
    c.rotate((opts.bxFrameRot * Math.PI) / 180);
    c.translate(-vw / 2, -vh / 2);
  }
  c.drawImage(tinted, x, y, size, size);
  c.restore();
}

function drawBeybladeXOuterRingLayer(c, vw, vh, accentColor, rotDeg = 0) {
  if (!frameLayers.ready) return;
  const { x, y, size } = getFrameBox(vw, vh);
  const tintedAccent = drawTintedMask(frameLayers.accent, accentColor);

  c.save();
  if (rotDeg) {
    c.translate(vw / 2, vh / 2);
    c.rotate((rotDeg * Math.PI) / 180);
    c.translate(-vw / 2, -vh / 2);
  }
  c.drawImage(tintedAccent, x, y, size, size);
  c.drawImage(frameLayers.bw, x, y, size, size);
  c.restore();
}

// Subtle holographic shattered-glass preview sheen (PREVIEW ONLY, never exported!)
function drawHoloPreviewOverlay(c, vw, vh) {
  c.save();
  // Diagonal iridescent wash
  const grad = c.createLinearGradient(0, 0, vw, vh);
  grad.addColorStop(0, 'rgba(244, 114, 182, 0.18)');
  grad.addColorStop(0.28, 'rgba(56, 189, 248, 0.22)');
  grad.addColorStop(0.52, 'rgba(255, 255, 255, 0.28)');
  grad.addColorStop(0.75, 'rgba(167, 139, 250, 0.22)');
  grad.addColorStop(1, 'rgba(52, 211, 153, 0.18)');
  c.globalCompositeOperation = 'screen';
  c.fillStyle = grad;
  c.fillRect(0, 0, vw, vh);

  // Shattered-glass crystal facets
  const facets = [
    [[140, 120], [360, 80], [280, 290]],
    [[360, 80], [640, 140], [490, 340], [280, 290]],
    [[640, 140], [880, 220], [740, 440], [490, 340]],
    [[110, 460], [280, 290], [440, 560], [180, 690]],
    [[440, 560], [740, 440], [850, 720], [560, 840]],
    [[180, 690], [440, 560], [560, 840], [270, 910]],
  ];
  facets.forEach((poly, i) => {
    c.beginPath();
    c.moveTo(poly[0][0], poly[0][1]);
    for (let k = 1; k < poly.length; k++) c.lineTo(poly[k][0], poly[k][1]);
    c.closePath();
    c.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.11)' : 'rgba(56,189,248,0.09)';
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.22)';
    c.lineWidth = 3;
    c.stroke();
  });
  c.restore();
}

// ============================================================================
// Core Sticker Renderer (Shared between Live Preview & 600 DPI Export!)
// ============================================================================
function getTransformedMaskPath(tpl, inverted = false) {
  const raw = new Path2D(tpl.path);
  if (!inverted) return raw;
  const flipped = new Path2D();
  // Rotate 180° around template center (vw/2, vh/2) -> preserves exact vw x vh bounding box!
  const m = new DOMMatrix()
    .translate(tpl.vw / 2, tpl.vh / 2)
    .rotate(180)
    .translate(-tpl.vw / 2, -tpl.vh / 2);
  flipped.addPath(raw, m);
  return flipped;
}

function drawStickerContent(targetCtx, tpl, opts) {
  const { vw, vh, fillRule } = tpl;
  const maskPath = getTransformedMaskPath(tpl, Boolean(opts.maskInverted));

  targetCtx.save();
  targetCtx.clip(maskPath, fillRule || 'evenodd');

  // 1. Base black fill inside the clipped Beyblade silhouette so any unfilled area
  //    (when uploaded image is too small or has transparent edges) is ALWAYS solid black!
  targetCtx.fillStyle = '#000000';
  targetCtx.fillRect(0, 0, vw, vh);

  // 1B. Optional solid/gradient background or Deep-Blue Inner Circle Layer
  if (opts.bxFrameEnabled && frameLayers.ready) {
    drawBeybladeXCenterLayer(targetCtx, vw, vh, opts);
  } else if (opts.bgMode === 'solid') {
    targetCtx.fillStyle = opts.bgColor1;
    targetCtx.fillRect(0, 0, vw, vh);
  } else if (opts.bgMode === 'gradient') {
    const g = targetCtx.createLinearGradient(0, 0, vw, vh);
    g.addColorStop(0, opts.bgColor1);
    g.addColorStop(1, opts.bgColor2);
    targetCtx.fillStyle = g;
    targetCtx.fillRect(0, 0, vw, vh);
  }

  // 2A. If user chose "圖片蓋在框上" (frameOrder === 'below'), draw outer ring BEFORE user image!
  if (opts.bxFrameEnabled && opts.bxFrameOrder === 'below') {
    drawBeybladeXOuterRingLayer(targetCtx, vw, vh, opts.bxFrameColor, opts.bxFrameRot);
  }

  // 2B. User uploaded image
  if (opts.userImage) {
    targetCtx.save();
    targetCtx.translate(vw / 2 + opts.imgX, vh / 2 + opts.imgY);
    targetCtx.rotate((opts.imgRotate * Math.PI) / 180);
    targetCtx.scale(opts.flipH ? -opts.imgScale : opts.imgScale, opts.flipV ? -opts.imgScale : opts.imgScale);
    const iw = opts.userImage.naturalWidth || opts.userImage.width;
    const ih = opts.userImage.naturalHeight || opts.userImage.height;
    targetCtx.drawImage(opts.userImage, -iw / 2, -ih / 2, iw, ih);
    targetCtx.restore();
  }

  // 3. If user chose "外框蓋住邊緣" (frameOrder === 'above'), draw outer ring ON TOP OF user image!
  if (opts.bxFrameEnabled && opts.bxFrameOrder !== 'below') {
    drawBeybladeXOuterRingLayer(targetCtx, vw, vh, opts.bxFrameColor, opts.bxFrameRot);
  }

  // 4. Optional Preview-Only Laser Holo Shimmer
  if (opts.showHoloPreview) {
    drawHoloPreviewOverlay(targetCtx, vw, vh);
  }

  targetCtx.restore();
}

function renderEditorPreview() {
  const tpl = state.selectedTemplate;
  const cw = el.editorCanvas.width;
  const ch = el.editorCanvas.height;
  ctx.clearRect(0, 0, cw, ch);
  if (!tpl) return;

  const pad = 26;
  const drawArea = cw - pad * 2;
  const scale = drawArea / Math.max(tpl.vw, tpl.vh);
  const ox = (cw - tpl.vw * scale) / 2;
  const oy = (ch - tpl.vh * scale) / 2;

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  // Dimmed full-image guide outside crop mask
  if (state.userImage) {
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.translate(tpl.vw / 2 + state.imgX, tpl.vh / 2 + state.imgY);
    ctx.rotate((state.imgRotate * Math.PI) / 180);
    ctx.scale(state.flipH ? -state.imgScale : state.imgScale, state.flipV ? -state.imgScale : state.imgScale);
    const iw = state.userImage.naturalWidth || state.userImage.width;
    const ih = state.userImage.naturalHeight || state.userImage.height;
    ctx.drawImage(state.userImage, -iw / 2, -ih / 2, iw, ih);
    ctx.restore();
  }

  // Clipped crisp sticker interior
  drawStickerContent(ctx, tpl, {
    maskInverted: state.maskInverted,
    bgMode: state.bgMode,
    bgColor1: state.bgColor1,
    bgColor2: state.bgColor2,
    userImage: state.userImage,
    imgX: state.imgX,
    imgY: state.imgY,
    imgScale: state.imgScale,
    imgRotate: state.imgRotate,
    flipH: state.flipH,
    flipV: state.flipV,
    bxFrameEnabled: state.bxFrameEnabled,
    bxFrameColor: state.bxFrameColor,
    bxFrameOrder: state.bxFrameOrder,
    bxFrameRot: state.bxFrameRot,
    showHoloPreview: state.film === 'laser' && state.holoPreview,
  });

  // Dashed cutline stroke
  const maskPath = getTransformedMaskPath(tpl, state.maskInverted);
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 4 / scale;
  ctx.setLineDash([12 / scale, 8 / scale]);
  ctx.stroke(maskPath);
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
  ctx.lineWidth = 2 / scale;
  ctx.lineDashOffset = 10 / scale;
  ctx.stroke(maskPath);
  ctx.restore();

  ctx.restore();
}

// Export exact 600 DPI PNG (with pHYs chunk, NO holo shimmer baked in!)
async function exportCurrentSticker600DPI() {
  const tpl = state.selectedTemplate;
  if (!tpl) throw new Error('未選擇陀螺');
  const widthInch = clampWidthInch(state.widthInch);
  const pxW = Math.round(widthInch * EXPORT_DPI);
  const pxH = Math.round(pxW * (tpl.vh / tpl.vw));
  const heightInch = +(pxH / EXPORT_DPI).toFixed(3);

  const off = document.createElement('canvas');
  off.width = pxW;
  off.height = pxH;
  const octx = off.getContext('2d');
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';

  octx.save();
  octx.scale(pxW / tpl.vw, pxH / tpl.vh);
  drawStickerContent(octx, tpl, {
    maskInverted: state.maskInverted,
    bgMode: state.bgMode,
    bgColor1: state.bgColor1,
    bgColor2: state.bgColor2,
    userImage: state.userImage,
    imgX: state.imgX,
    imgY: state.imgY,
    imgScale: state.imgScale,
    imgRotate: state.imgRotate,
    flipH: state.flipH,
    flipV: state.flipV,
    bxFrameEnabled: state.bxFrameEnabled,
    bxFrameColor: state.bxFrameColor,
    bxFrameOrder: state.bxFrameOrder,
    bxFrameRot: state.bxFrameRot,
    showHoloPreview: false, // NEVER bake preview shimmer into print file!
  });
  octx.restore();

  const rawBlob = await new Promise((resolve) => off.toBlob(resolve, 'image/png'));
  const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
  const dpiBytes = injectPngDpi(rawBytes, EXPORT_DPI);
  const finalBlob = new Blob([dpiBytes], { type: 'image/png' });
  const thumbDataUrl = off.toDataURL('image/png');

  return {
    bytes: dpiBytes,
    blob: finalBlob,
    thumbDataUrl,
    pxW,
    pxH,
    widthInch,
    heightInch,
  };
}

function clampWidthInch(v) {
  const num = parseFloat(v);
  if (Number.isNaN(num)) return state.selectedTemplate?.widthInch || 0.67;
  return Math.max(0.4, Math.min(1.2, Math.round(num * 100) / 100));
}

function updateComputedSizeDisplay() {
  const tpl = state.selectedTemplate;
  if (!tpl) return;
  const wIn = clampWidthInch(state.widthInch);
  const pxW = Math.round(wIn * EXPORT_DPI);
  const pxH = Math.round(pxW * (tpl.vh / tpl.vw));
  const hIn = (pxH / EXPORT_DPI).toFixed(2);
  el.computedSizeInfo.textContent = `高 H: ${hIn}" (${pxW}×${pxH} px @ 600 DPI)`;
  el.activeBeySpecs.textContent = `${tpl.code} · 實物寬 ${wIn.toFixed(2)}" × 高 ${hIn}" · 600 DPI 去背`;
}

// ============================================================================
// Template Selector UI
// ============================================================================
function renderTemplateGrid() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.templates.filter((t) => {
    if (!q && t.series !== state.activeSeries) return false;
    if (!q) return true;
    // When searching, search across all series if needed or active series first
    const hay = `${t.series} ${t.nameZh} ${t.nameEn} ${t.code}`.toLowerCase();
    return hay.includes(q);
  });

  el.templateCountLabel.textContent = `${filtered.length} 款`;
  el.templateGrid.innerHTML = '';

  if (filtered.length === 0) {
    el.templateGrid.innerHTML = '<div class="cart-empty" style="grid-column:1/-1">找不到符合的陀螺，試試其他關鍵字或按右上角「＋新增陀螺模板」</div>';
    return;
  }

  for (const tpl of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tpl-card${state.selectedTemplate?.id === tpl.id ? ' active' : ''}`;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', state.selectedTemplate?.id === tpl.id ? 'true' : 'false');

    const badgeHtml = tpl.source === 'custom_user'
      ? '<span class="tpl-badge custom">自訂</span>'
      : tpl.status === 'needs_test_fit'
        ? '<span class="tpl-badge warn">待實測</span>'
        : '';

    btn.innerHTML = `
      <span class="tpl-code-tag">${escapeHtml(tpl.code || tpl.series)}</span>
      ${badgeHtml}
      <div class="tpl-thumb-wrap">
        <img src="${escapeHtml(tpl.thumb)}" alt="${escapeHtml(tpl.nameZh)}" loading="lazy">
      </div>
      <div class="tpl-name-zh">${escapeHtml(tpl.nameZh)}</div>
      <div class="tpl-name-en">${escapeHtml(tpl.nameEn)}</div>
    `;
    btn.addEventListener('click', () => selectTemplate(tpl));
    el.templateGrid.appendChild(btn);
  }
}

function selectTemplate(tpl) {
  state.selectedTemplate = tpl;
  state.activeSeries = tpl.series;
  state.widthInch = tpl.widthInch;
  el.widthInchInput.value = tpl.widthInch.toFixed(2);

  // Sync active tab if chosen via search
  el.seriesTabs.forEach((tab) => {
    const active = tab.dataset.series === tpl.series;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  // Sync default Beyblade X frame accent color
  if (tpl.accent) {
    state.bxFrameColor = tpl.accent;
    el.bxFrameColor.value = tpl.accent;
  }

  el.activeSeriesBadge.textContent = tpl.series;
  el.activeBeyName.textContent = `${tpl.nameZh} (${tpl.nameEn})`;
  updateComputedSizeDisplay();
  renderTemplateGrid();
  renderEditorPreview();
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================================
// Image Loading & Fit Helpers
// ============================================================================
function imageToCompactDataUrl(img, maxDim = 1600) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * scale));
  const h = Math.max(1, Math.round(ih * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return { dataUrl: c.toDataURL('image/png'), w, h };
}

function loadUserImageFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    showToast('請上傳圖片檔案（PNG / JPG / WebP）');
    return;
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    // Normalize into clean uncropped original dataUrl and load from it so saved scale matches 1:1!
    const compact = imageToCompactDataUrl(img);
    const cleanImg = new Image();
    cleanImg.onload = () => {
      state.userImage = cleanImg;
      state.userImageDataUrl = compact.dataUrl;
      state.userImageName = file.name.replace(/\.[^.]+$/, '');
      el.dropOverlay.classList.add('hidden');
      fitImageToMask(true);
      showToast(`已載入圖片：${file.name}`);
    };
    cleanImg.src = compact.dataUrl;
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showToast('圖片讀取失敗，請換一張試試');
  };
  img.src = url;
}

function fitImageToMask(cover = true) {
  const tpl = state.selectedTemplate;
  if (!state.userImage || !tpl) return;
  const iw = state.userImage.naturalWidth || state.userImage.width;
  const ih = state.userImage.naturalHeight || state.userImage.height;
  const scale = cover
    ? Math.max(tpl.vw / iw, tpl.vh / ih)
    : Math.min(tpl.vw / iw, tpl.vh / ih) * 0.88;
  state.imgX = 0;
  state.imgY = 0;
  state.imgScale = scale;
  state.imgRotate = 0;
  state.flipH = false;
  state.flipV = false;
  syncTransformSliders();
  renderEditorPreview();
}

function syncTransformSliders() {
  const tpl = state.selectedTemplate;
  let pct = 100;
  if (state.userImage && tpl) {
    const base = Math.max(tpl.vw / state.userImage.naturalWidth, tpl.vh / state.userImage.naturalHeight);
    pct = Math.round((state.imgScale / base) * 100);
  }
  el.zoomSlider.value = Math.max(15, Math.min(350, pct));
  el.zoomValue.textContent = `${pct}%`;
  el.rotateSlider.value = Math.round(state.imgRotate);
  el.rotateValue.textContent = `${Math.round(state.imgRotate)}°`;
}

// ============================================================================
// Canvas Pointer & Touch Interactions (Mouse Drag + Wheel + Pinch-to-Zoom)
// ============================================================================
function setupCanvasInteractions() {
  const pointers = new Map();
  let lastDist = 0;
  let lastCenter = null;

  const getStageToTemplateScale = () => {
    const tpl = state.selectedTemplate;
    if (!tpl) return 1;
    const rect = el.canvasStage.getBoundingClientRect();
    const drawArea = (el.editorCanvas.width - 52) / el.editorCanvas.width * rect.width;
    return Math.max(tpl.vw, tpl.vh) / drawArea;
  };

  el.canvasStage.addEventListener('pointerdown', (e) => {
    if (!state.userImage) return;
    el.canvasStage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      lastDist = Math.hypot(b.x - a.x, b.y - a.y);
      lastCenter = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  });

  el.canvasStage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !state.userImage) return;
    const prev = pointers.get(e.pointerId);
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);

    const k = getStageToTemplateScale();
    if (pointers.size === 1) {
      state.imgX += (cur.x - prev.x) * k;
      state.imgY += (cur.y - prev.y) * k;
      renderEditorPreview();
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (lastDist > 0) {
        state.imgScale *= dist / lastDist;
        state.imgX += (center.x - lastCenter.x) * k;
        state.imgY += (center.y - lastCenter.y) * k;
        syncTransformSliders();
        renderEditorPreview();
      }
      lastDist = dist;
      lastCenter = center;
    }
  });

  const endPtr = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastDist = 0;
  };
  el.canvasStage.addEventListener('pointerup', endPtr);
  el.canvasStage.addEventListener('pointercancel', endPtr);

  // Mouse wheel zoom
  el.canvasStage.addEventListener('wheel', (e) => {
    if (!state.userImage) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.07 : 0.93;
    state.imgScale = Math.max(0.05, state.imgScale * factor);
    syncTransformSliders();
    renderEditorPreview();
  }, { passive: false });

  // Click empty overlay to upload
  el.dropOverlay.addEventListener('click', () => el.imageFileInput.click());

  // Drag & drop files
  el.canvasStage.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.canvasStage.classList.add('drag-over');
  });
  el.canvasStage.addEventListener('dragleave', () => el.canvasStage.classList.remove('drag-over'));
  el.canvasStage.addEventListener('drop', (e) => {
    e.preventDefault();
    el.canvasStage.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) loadUserImageFile(file);
  });

  // Clipboard Ctrl+V paste
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items || [];
    for (const it of items) {
      if (it.type.startsWith('image/')) {
        const file = it.getAsFile();
        if (file) loadUserImageFile(file);
        break;
      }
    }
  });
}

// ============================================================================
// Cart & Multi-Sticker Management
// ============================================================================
function getFilmLabel(film) {
  return film === 'laser' ? '雷射玻璃膜' : '普通款';
}

function makeStickerFilename(item, index) {
  const num = String(index + 1).padStart(2, '0');
  const safeName = `${item.series}_${item.nameEn || item.nameZh}`.replace(/[^a-zA-Z0-9_\u4e00-\u9fff-]+/g, '_');
  const filmTag = item.film === 'laser' ? '雷射玻璃膜' : '普通款';
  const invTag = item.maskInverted ? '_180倒轉' : '';
  const inchSafe = item.widthInch.toFixed(2).replace('.', '-');
  return `${num}_${filmTag}_${safeName}${invTag}_${inchSafe}in_x${item.qty}.png`;
}

function snapshotDesignState() {
  return {
    sourceDataUrl: state.userImageDataUrl || '',
    sourceW: state.userImage?.naturalWidth || state.userImage?.width || 0,
    sourceH: state.userImage?.naturalHeight || state.userImage?.height || 0,
    userImageName: state.userImageName || '',
    imgX: state.imgX,
    imgY: state.imgY,
    imgScale: state.imgScale,
    imgRotate: state.imgRotate,
    flipH: state.flipH,
    flipV: state.flipV,
    film: state.film,
    maskInverted: state.maskInverted,
    widthInch: clampWidthInch(state.widthInch),
    qty: state.qty,
    bxFrameEnabled: state.bxFrameEnabled,
    bxFrameColor: state.bxFrameColor,
    bxFrameOrder: state.bxFrameOrder,
    bxFrameRot: state.bxFrameRot,
    bgMode: state.bgMode,
    bgColor1: state.bgColor1,
    bgColor2: state.bgColor2,
  };
}

function setEditingCartMode(cartId) {
  state.editingCartId = cartId;
  const isEditing = Boolean(cartId);
  el.addToCartBtn.textContent = isEditing ? '💾 更新這張貼紙' : '＋ 加入貼紙籃';
  el.cancelEditCartBtn.hidden = !isEditing;
  renderCart();
}

function setInvertPatternUI(inverted) {
  state.maskInverted = Boolean(inverted);
  el.invertPatternBtn.classList.toggle('active', state.maskInverted);
  el.invertPatternBtn.setAttribute('aria-pressed', state.maskInverted ? 'true' : 'false');
  el.invertPatternBtn.innerHTML = state.maskInverted
    ? '<span aria-hidden="true">🔄</span> 形狀已倒轉 180°（按此還原）'
    : '<span aria-hidden="true">🔄</span> 倒轉陀螺形狀 (180°)';
}

function setFrameOrderUI(order) {
  state.bxFrameOrder = order === 'below' ? 'below' : 'above';
  el.frameOrderSelector?.querySelectorAll('[data-frame-order]').forEach((b) => {
    const active = b.dataset.frameOrder === state.bxFrameOrder;
    b.classList.toggle('active', active);
    b.setAttribute('aria-checked', active ? 'true' : 'false');
  });
}

async function editCartItem(item) {
  const tpl = state.templates.find((t) => t.id === item.beyId) || state.selectedTemplate;
  if (tpl) selectTemplate(tpl);

  const d = item.designState || {};
  setFilmMode(d.film || item.film || 'normal');
  setInvertPatternUI(d.maskInverted ?? item.maskInverted ?? false);

  state.widthInch = clampWidthInch(d.widthInch ?? item.widthInch ?? tpl?.widthInch ?? 0.67);
  el.widthInchInput.value = state.widthInch.toFixed(2);
  updateComputedSizeDisplay();

  state.qty = Math.max(1, Math.min(20, item.qty || d.qty || 1));
  el.qtyInput.value = state.qty;

  // Restore Beyblade X Iconic frame & background settings
  state.bxFrameEnabled = Boolean(d.bxFrameEnabled);
  el.bxFrameToggle.checked = state.bxFrameEnabled;
  el.bxFrameControls.hidden = !state.bxFrameEnabled;
  state.bxFrameColor = d.bxFrameColor || tpl?.accent || '#469adc';
  el.bxFrameColor.value = state.bxFrameColor;
  setFrameOrderUI(d.bxFrameOrder || 'above');
  setFrameRot(Number(d.bxFrameRot) || 0);

  state.bgColor1 = d.bgColor1 || '#204a87';
  state.bgColor2 = d.bgColor2 || '#0f172a';
  el.bgColor1.value = state.bgColor1;
  el.bgColor2.value = state.bgColor2;
  setBgMode(d.bgMode || 'black');

  // Restore original uncropped source image (with exact scale compensation!)
  const hasOriginalSource = Boolean(d.sourceDataUrl);
  const imgSrc = d.sourceDataUrl || item.thumbDataUrl || '';
  if (imgSrc) {
    await new Promise((resolve) => {
      const im = new Image();
      im.onload = () => {
        state.userImage = im;
        state.userImageDataUrl = hasOriginalSource ? d.sourceDataUrl : '';
        state.userImageName = d.userImageName || item.nameZh;
        el.dropOverlay.classList.add('hidden');
        if (hasOriginalSource) {
          const ratio = (d.sourceW && im.naturalWidth) ? (d.sourceW / im.naturalWidth) : 1;
          state.imgX = d.imgX || 0;
          state.imgY = d.imgY || 0;
          state.imgScale = (d.imgScale || 1) * ratio;
          state.imgRotate = d.imgRotate || 0;
          state.flipH = Boolean(d.flipH);
          state.flipV = Boolean(d.flipV);
          syncTransformSliders();
        } else {
          fitImageToMask(true);
        }
        resolve();
      };
      im.onerror = () => resolve();
      im.src = imgSrc;
    });
  } else {
    state.userImage = null;
    state.userImageDataUrl = '';
    el.dropOverlay.classList.remove('hidden');
  }

  setEditingCartMode(item.id);
  renderEditorPreview();
  document.querySelector('.editor-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (hasOriginalSource) {
    showToast(`已載入未剪裁原圖重新編輯：${item.nameZh}（改完按「💾 更新這張貼紙」）`, 3200);
  } else {
    showToast(`此張為更新前加入的舊項目（未含原圖），可按「選擇／更換貼紙圖片」換回完整原圖再更新！`, 4200);
  }
}

function openCartPreview(item, idx) {
  el.cartPreviewTitle.textContent = `${item.series} · ${item.nameZh}${item.maskInverted ? '（形狀倒轉 180°）' : ''}`;
  el.cartPreviewImg.src = item.thumbDataUrl;
  el.cartPreviewImg.alt = item.nameZh;
  el.cartPreviewMeta.innerHTML = `
    <span class="film-tag ${item.film}">${item.film === 'laser' ? '✨ 雷射玻璃膜' : '普通款'}</span>
    <span class="mono">${item.widthInch.toFixed(2)}" × ${item.heightInch.toFixed(2)}" (${item.pxW}×${item.pxH} px @ 600 DPI)</span>
    <span>數量：<strong>×${item.qty} 張</strong></span>
  `;
  el.cartPreviewEditBtn.onclick = () => {
    el.cartPreviewDialog.close();
    editCartItem(item);
  };
  el.cartPreviewDownloadBtn.onclick = () => {
    triggerDownload(item.blob, makeStickerFilename(item, idx));
  };
  el.cartPreviewDialog.showModal();
}

function renderCart() {
  const totalItems = state.cart.length;
  const totalQty = state.cart.reduce((s, i) => s + i.qty, 0);
  const normalQty = state.cart.filter((i) => i.film === 'normal').reduce((s, i) => s + i.qty, 0);
  const laserQty = state.cart.filter((i) => i.film === 'laser').reduce((s, i) => s + i.qty, 0);

  el.headerCartCount.textContent = totalQty;
  el.cartTitleCount.textContent = totalQty;
  el.clearCartBtn.hidden = totalItems === 0;
  el.downloadZipBtn.disabled = totalItems === 0;
  el.openSubmitOrderBtn.disabled = totalItems === 0;

  if (totalItems === 0) {
    el.cartSummaryText.textContent = '尚未加入貼紙，可在上方設計後按「加入貼紙籃」';
    el.cartList.innerHTML = `<div class="cart-empty"><p>你可以一次製作多張不同陀螺、不同貼膜（普通款／雷射玻璃膜）的貼紙，全部加入這裡後一次過無損提交給店主！</p></div>`;
    return;
  }

  el.cartSummaryText.textContent = `共 ${totalItems} 款 / ${totalQty} 張（普通款 ${normalQty} 張 · 雷射玻璃膜 ${laserQty} 張）`;
  el.cartList.innerHTML = '';

  state.cart.forEach((item, idx) => {
    const isEditing = state.editingCartId === item.id;
    const card = document.createElement('div');
    card.className = `cart-item${isEditing ? ' editing' : ''}`;
    card.innerHTML = `
      <button type="button" class="cart-thumb" data-zoom="${idx}" title="點擊放大預覽" aria-label="放大預覽 ${escapeHtml(item.nameZh)}">
        <img src="${item.thumbDataUrl}" alt="${escapeHtml(item.nameZh)}">
      </button>
      <div class="cart-info">
        <div class="cart-item-title">${escapeHtml(item.series)} · ${escapeHtml(item.nameZh)}${item.maskInverted ? '（形狀倒轉）' : ''} ${isEditing ? '<span class="editing-pill">編輯中</span>' : ''}</div>
        <div class="cart-item-meta">
          <span class="film-tag ${item.film}">${item.film === 'laser' ? '✨ 雷射玻璃膜' : '普通款'}</span>
          <span class="mono">${item.widthInch.toFixed(2)}"×${item.heightInch.toFixed(2)}"</span>
          <span>×${item.qty} 張</span>
        </div>
        <div class="cart-item-actions">
          <button type="button" class="btn btn-accent btn-xs" data-edit="${idx}">✏️ 編輯</button>
          <button type="button" class="btn btn-surface btn-xs" data-dl="${idx}">⬇ PNG</button>
          <button type="button" class="btn btn-ghost btn-xs" data-dec="${idx}">−</button>
          <button type="button" class="btn btn-ghost btn-xs" data-inc="${idx}">＋</button>
          <button type="button" class="btn btn-ghost btn-xs" data-del="${idx}" aria-label="刪除">🗑</button>
        </div>
      </div>
    `;

    card.querySelector(`[data-zoom="${idx}"]`).addEventListener('click', () => {
      openCartPreview(item, idx);
    });
    card.querySelector(`[data-edit="${idx}"]`).addEventListener('click', () => {
      editCartItem(item);
    });
    card.querySelector(`[data-dl="${idx}"]`).addEventListener('click', () => {
      triggerDownload(item.blob, makeStickerFilename(item, idx));
    });
    card.querySelector(`[data-dec="${idx}"]`).addEventListener('click', () => {
      if (item.qty > 1) { item.qty--; persistCartToDB(); renderCart(); }
    });
    card.querySelector(`[data-inc="${idx}"]`).addEventListener('click', () => {
      if (item.qty < 20) { item.qty++; persistCartToDB(); renderCart(); }
    });
    card.querySelector(`[data-del="${idx}"]`).addEventListener('click', () => {
      const removed = state.cart.splice(idx, 1)[0];
      if (removed && state.editingCartId === removed.id) setEditingCartMode(null);
      persistCartToDB();
      renderCart();
    });
    el.cartList.appendChild(card);
  });
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function createOrderSummaryText(orderId, customerName, note, items) {
  const normalItems = items.filter((i) => i.film === 'normal');
  const laserItems = items.filter((i) => i.film === 'laser');
  const totalQty = items.reduce((s, i) => s + i.qty, 0);

  const lines = [
    `【${state.shopName} 客製貼紙訂單】`,
    `訂單編號：${orderId}`,
    `客人 IG／名稱：${customerName}`,
    `總張數：共 ${totalQty} 張（普通款 ${normalItems.reduce((s, i) => s + i.qty, 0)} 張｜雷射玻璃膜 ${laserItems.reduce((s, i) => s + i.qty, 0)} 張）`,
    `----------------------------`,
  ];
  items.forEach((it, idx) => {
    lines.push(`${idx + 1}. [${getFilmLabel(it.film)}] ${it.series} ${it.nameZh}${it.maskInverted ? '（形狀倒轉180°）' : ''} (${it.widthInch.toFixed(2)}") × ${it.qty} 張`);
  });
  if (note) {
    lines.push(`----------------------------`, `備註：${note}`);
  }
  lines.push(`（全部 600 DPI 透明實寸 PNG 原檔已自動存入店主雲端）`);
  return lines.join('\n');
}

function buildCartZipBlob(orderId = 'BeybladeX_Stickers', customerName = '') {
  const files = [];
  state.cart.forEach((item, idx) => {
    const folder = item.film === 'laser' ? '雷射玻璃膜' : '普通款';
    files.push({
      path: `${folder}/${makeStickerFilename(item, idx)}`,
      bytes: item.bytes,
    });
  });
  const summaryText = createOrderSummaryText(orderId, customerName || '自行備份', '', state.cart);
  files.push({
    path: 'order_summary.txt',
    bytes: new TextEncoder().encode(summaryText),
  });
  return buildZip(files);
}

// Render visual IG Order Preview Card PNG
async function renderOrderCardPNG(orderId, customerName, items) {
  const cols = Math.min(3, Math.max(1, items.length));
  const rows = Math.ceil(items.length / cols);
  const cellW = 240, cellH = 260, headerH = 155, pad = 28;
  const W = Math.max(620, cols * cellW + pad * 2);
  const H = headerH + rows * cellH + pad;

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');

  // Dark sleek card background
  const bgGrad = g.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#0b1224');
  bgGrad.addColorStop(1, '#111827');
  g.fillStyle = bgGrad;
  g.fillRect(0, 0, W, H);

  // Header
  g.fillStyle = '#38bdf8';
  g.font = '800 22px system-ui, sans-serif';
  g.fillText(`${state.shopName}`, pad, 44);

  g.fillStyle = '#ffffff';
  g.font = '900 30px ui-monospace, Consolas, monospace';
  g.fillText(`訂單：${orderId}`, pad, 86);

  const normalQty = items.filter((i) => i.film === 'normal').reduce((s, i) => s + i.qty, 0);
  const laserQty = items.filter((i) => i.film === 'laser').reduce((s, i) => s + i.qty, 0);
  g.fillStyle = '#cbd5e1';
  g.font = '600 18px system-ui, sans-serif';
  g.fillText(`IG／名稱：${customerName}  ｜  普通款 ${normalQty} 張 · 雷射玻璃膜 ${laserQty} 張`, pad, 122);

  g.strokeStyle = 'rgba(148,163,184,0.28)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(pad, headerH - 12);
  g.lineTo(W - pad, headerH - 12);
  g.stroke();

  // Draw each sticker cell
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * cellW;
    const y = headerH + row * cellH;

    g.fillStyle = '#182238';
    g.strokeStyle = it.film === 'laser' ? '#f472b6' : '#334155';
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(x + 8, y + 6, cellW - 16, cellH - 16, 14);
    g.fill();
    g.stroke();

    const img = await new Promise((resolve) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.src = it.thumbDataUrl;
    });
    const maxS = 148;
    const sc = maxS / Math.max(img.width, img.height);
    const dw = img.width * sc, dh = img.height * sc;
    g.drawImage(img, x + (cellW - dw) / 2, y + 20 + (maxS - dh) / 2, dw, dh);

    g.fillStyle = '#f8fafc';
    g.font = '700 15px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText(`${it.series} · ${it.nameZh}`, x + cellW / 2, y + 196);

    g.fillStyle = it.film === 'laser' ? '#f9a8d4' : '#94a3b8';
    g.font = '700 14px system-ui, sans-serif';
    g.fillText(`${getFilmLabel(it.film)} · ${it.widthInch.toFixed(2)}" · ×${it.qty}`, x + cellW / 2, y + 222);
    g.textAlign = 'left';
  }

  return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
}

// ============================================================================
// Submit Order to Google Apps Script (or Local Dev Server fallback)
// ============================================================================
function generateOrderId() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `BEY-${ymd}-${rand}`;
}

async function handleOrderSubmit(e) {
  e.preventDefault();
  const nameInput = el.customerNameInput;
  const customerName = nameInput.value.trim();

  if (!nameInput.checkValidity() || customerName.length < 2) {
    nameInput.classList.add('user-invalid-fallback');
    nameInput.focus();
    nameInput.reportValidity?.();
    return;
  }

  const now = Date.now();
  if (now - state.lastSubmitAt < SUBMIT_COOLDOWN_MS) {
    const waitSec = Math.ceil((SUBMIT_COOLDOWN_MS - (now - state.lastSubmitAt)) / 1000);
    el.submitStatusBox.hidden = false;
    el.submitStatusBox.className = 'submit-status-box error';
    el.submitStatusBox.textContent = `請稍候 ${waitSec} 秒再提交下一張訂單，避免重複傳送。`;
    return;
  }

  if (state.cart.length === 0) return;

  const note = el.orderNoteInput.value.trim();
  const orderId = generateOrderId();
  const payload = {
    orderId,
    customerName,
    note,
    shopName: state.shopName,
    createdAt: new Date().toISOString(),
    items: state.cart.map((it, idx) => ({
      index: idx + 1,
      filename: makeStickerFilename(it, idx),
      series: it.series,
      beyId: it.beyId,
      nameZh: it.nameZh,
      nameEn: it.nameEn,
      film: it.film,
      filmLabel: getFilmLabel(it.film),
      widthInch: it.widthInch,
      heightInch: it.heightInch,
      pxW: it.pxW,
      pxH: it.pxH,
      dpi: EXPORT_DPI,
      qty: it.qty,
      pngBase64: uint8ToBase64(it.bytes),
    })),
  };

  el.confirmSubmitBtn.disabled = true;
  el.submitStatusBox.hidden = false;
  el.submitStatusBox.className = 'submit-status-box';
  el.submitStatusBox.textContent = `正在無損傳送 ${state.cart.length} 款 600 DPI 貼紙原檔...`;

  try {
    const gasUrl = (state.gasUrl || '').trim();
    let uploadedWhere = '';

    if (gasUrl) {
      // Use text/plain + credentials: 'omit' to avoid CORS preflight & multi-Google-account redirect blocks on GAS Web Apps!
      const resp = await fetch(gasUrl, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
      });
      const text = await resp.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* noop */ }
      if (!resp.ok || (json && json.ok === false)) {
        throw new Error(json?.error || `雲端伺服器回應錯誤 (${resp.status})`);
      }
      uploadedWhere = 'Google Drive';
    } else if (location.protocol.startsWith('http') && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      // Local dev server fallback -> saves straight into local orders/ folder!
      const resp = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) throw new Error(json.error || '本機存檔失敗');
      uploadedWhere = `本機資料夾 (${json.folder})`;
    } else {
      throw new Error('尚未設定 Google Apps Script 網址！請按右上角「店主設定」填入部署後的 Google Drive 網址（或先使用「打包下載 ZIP」備份）。');
    }

    state.lastSubmitAt = Date.now();
    const igText = createOrderSummaryText(orderId, customerName, note, state.cart);
    state.lastOrderResult = { orderId, customerName, note, igText, items: [...state.cart], uploadedWhere };

    el.confirmedOrderId.textContent = orderId;
    el.igCopyText.textContent = igText;
    el.submitFormStep.hidden = true;
    el.submitDialogFooter.hidden = true;
    el.submitSuccessStep.hidden = false;
    showToast(`訂單 ${orderId} 已成功存入 ${uploadedWhere}！`, 3500);
  } catch (err) {
    el.submitStatusBox.className = 'submit-status-box error';
    el.submitStatusBox.textContent = `提交失敗：${err.message}`;
  } finally {
    el.confirmSubmitBtn.disabled = false;
  }
}

// ============================================================================
// Client-Side "新增陀螺模板" Auto-Mask Optimizer (Denoise + Circle Fit + SVG)
// ============================================================================
function vectorizeUploadedTemplateImage(img, snapCircle = true, keepHole = false) {
  const maxDim = 360;
  const scale = maxDim / Math.max(img.width, img.height);
  const w = Math.max(32, Math.round(img.width * scale));
  const h = Math.max(32, Math.round(img.height * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0, w, h);
  const data = g.getImageData(0, 0, w, h).data;

  const n = w * h;
  const bin = new Uint8Array(n);
  for (let i = 0; i < n; i++) bin[i] = data[i * 4 + 3] >= 128 ? 1 : 0;

  // Keep largest foreground connected component
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  let cur = 0, bestLabel = 0, bestArea = 0;
  for (let i = 0; i < n; i++) {
    if (bin[i] === 1 && labels[i] === 0) {
      cur++;
      let head = 0, tail = 0;
      queue[tail++] = i; labels[i] = cur;
      while (head < tail) {
        const idx = queue[head++];
        const x = idx % w, y = (idx - x) / w;
        if (x > 0 && bin[idx - 1] === 1 && labels[idx - 1] === 0) { labels[idx - 1] = cur; queue[tail++] = idx - 1; }
        if (x + 1 < w && bin[idx + 1] === 1 && labels[idx + 1] === 0) { labels[idx + 1] = cur; queue[tail++] = idx + 1; }
        if (y > 0 && bin[idx - w] === 1 && labels[idx - w] === 0) { labels[idx - w] = cur; queue[tail++] = idx - w; }
        if (y + 1 < h && bin[idx + w] === 1 && labels[idx + w] === 0) { labels[idx + w] = cur; queue[tail++] = idx + w; }
      }
      if (tail > bestArea) { bestArea = tail; bestLabel = cur; }
    }
  }
  if (bestArea < 100) throw new Error('偵測不到去背主體，請確認圖片為透明背景 PNG！');

  const clean = new Uint8Array(n);
  let minX = w, maxX = -1, minY = h, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (labels[y * w + x] === bestLabel) {
        clean[y * w + x] = 1;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }

  // Fill tiny interior pinholes; optionally fill all holes if !keepHole
  const bg = new Uint8Array(n);
  let head = 0, tail = 0;
  const pushBg = (idx) => { if (clean[idx] === 0 && bg[idx] === 0) { bg[idx] = 1; queue[tail++] = idx; } };
  for (let x = 0; x < w; x++) { pushBg(x); pushBg((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { pushBg(y * w); pushBg(y * w + w - 1); }
  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w, y = (idx - x) / w;
    if (x > 0) pushBg(idx - 1);
    if (x + 1 < w) pushBg(idx + 1);
    if (y > 0) pushBg(idx - w);
    if (y + 1 < h) pushBg(idx + w);
  }
  if (!keepHole) {
    for (let i = 0; i < n; i++) if (clean[i] === 0 && bg[i] === 0) clean[i] = 1;
  }

  // Padded blurred field + Marching Squares
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const pad = 8;
  const gw = bw + pad * 2, gh = bh + pad * 2;
  const field = new Float32Array(gw * gh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      field[(y + pad) * gw + (x + pad)] = clean[(minY + y) * w + (minX + x)];
    }
  }
  const blur = new Float32Array(gw * gh);
  const k = [0.06, 0.24, 0.4, 0.24, 0.06];
  const tmp = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let s = 0;
      for (let d = -2; d <= 2; d++) s += field[y * gw + Math.max(0, Math.min(gw - 1, x + d))] * k[d + 2];
      tmp[y * gw + x] = s;
    }
  }
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let s = 0;
      for (let d = -2; d <= 2; d++) s += tmp[Math.max(0, Math.min(gh - 1, y + d)) * gw + x] * k[d + 2];
      blur[y * gw + x] = s;
    }
  }

  // Marching squares
  const segs = [];
  const iso = 0.5;
  const lerp = (a, b) => Math.abs(b - a) < 1e-6 ? 0.5 : Math.max(0, Math.min(1, (iso - a) / (b - a)));
  for (let y = 0; y < gh - 1; y++) {
    for (let x = 0; x < gw - 1; x++) {
      const tl = blur[y * gw + x], tr = blur[y * gw + x + 1], br = blur[(y + 1) * gw + x + 1], bl = blur[(y + 1) * gw + x];
      const m = (tl >= iso ? 8 : 0) | (tr >= iso ? 4 : 0) | (br >= iso ? 2 : 0) | (bl >= iso ? 1 : 0);
      if (m === 0 || m === 15) continue;
      const top = [x + lerp(tl, tr), y], right = [x + 1, y + lerp(tr, br)], bot = [x + lerp(bl, br), y + 1], left = [x, y + lerp(tl, bl)];
      if (m === 1) segs.push([left, bot]);
      else if (m === 2) segs.push([bot, right]);
      else if (m === 3) segs.push([left, right]);
      else if (m === 4) segs.push([right, top]);
      else if (m === 5) segs.push([left, top], [bot, right]);
      else if (m === 6) segs.push([bot, top]);
      else if (m === 7) segs.push([left, top]);
      else if (m === 8) segs.push([top, left]);
      else if (m === 9) segs.push([top, bot]);
      else if (m === 10) segs.push([top, right], [left, bot]);
      else if (m === 11) segs.push([top, right]);
      else if (m === 12) segs.push([right, left]);
      else if (m === 13) segs.push([right, bot]);
      else if (m === 14) segs.push([bot, left]);
    }
  }
  const key = (p) => `${Math.round(p[0] * 50)},${Math.round(p[1] * 50)}`;
  const map = new Map();
  segs.forEach((s, i) => { const k0 = key(s[0]); if (!map.has(k0)) map.set(k0, []); map.get(k0).push(i); });
  const used = new Uint8Array(segs.length);
  const loops = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    const loop = [];
    let ci = i;
    while (ci !== -1 && !used[ci]) {
      used[ci] = 1;
      loop.push(segs[ci][0]);
      const cands = map.get(key(segs[ci][1])) || [];
      ci = cands.find((id) => !used[id]) ?? -1;
    }
    if (loop.length >= 8) loops.push(loop);
  }
  const area = (pts) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
      a += x1 * y2 - x2 * y1;
    }
    return a / 2;
  };
  loops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));

  const smooth = (pts) => pts.map((p, i) => {
    const pr = pts[(i - 1 + pts.length) % pts.length], nx = pts[(i + 1) % pts.length];
    return [pr[0] * 0.25 + p[0] * 0.5 + nx[0] * 0.25, pr[1] * 0.25 + p[1] * 0.5 + nx[1] * 0.25];
  });
  const rdp = (pts, eps) => {
    if (pts.length <= 2) return pts;
    const [x1, y1] = pts[0], [x2, y2] = pts[pts.length - 1];
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    let md = -1, mi = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((pts[i][0] - x1) * dx + (pts[i][1] - y1) * dy) / l2));
      const d = Math.hypot(pts[i][0] - (x1 + t * dx), pts[i][1] - (y1 + t * dy));
      if (d > md) { md = d; mi = i; }
    }
    return md > eps ? rdp(pts.slice(0, mi + 1), eps).slice(0, -1).concat(rdp(pts.slice(mi), eps)) : [pts[0], pts[pts.length - 1]];
  };

  let outer = smooth(smooth(loops[0]));
  if (snapCircle) {
    let lx = Infinity, rx = -Infinity, ty = Infinity, by = -Infinity;
    for (const [x, y] of outer) { if (x < lx) lx = x; if (x > rx) rx = x; if (y < ty) ty = y; if (y > by) by = y; }
    const cx = (lx + rx) / 2, cy = (ty + by) / 2;
    const dists = outer.map(([x, y]) => Math.hypot(x - cx, y - cy)).sort((a, b) => b - a);
    const R = dists[Math.floor(dists.length * 0.15)];
    outer = outer.map(([x, y]) => {
      const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy);
      return Math.abs(r - R) < R * 0.022 ? [cx + (dx / r) * R, cy + (dy / r) * R] : [x, y];
    });
  }
  const chosenLoops = [rdp(outer.concat([outer[0]]), 0.75).slice(0, -1)];
  if (keepHole && loops.length > 1) {
    chosenLoops.push(rdp(smooth(loops[1]).concat([loops[1][0]]), 1.2).slice(0, -1));
  }

  let lx = Infinity, rx = -Infinity, ty = Infinity, by = -Infinity;
  for (const l of chosenLoops) for (const [x, y] of l) { if (x < lx) lx = x; if (x > rx) rx = x; if (y < ty) ty = y; if (y > by) by = y; }
  const sc = 1000 / (rx - lx);
  const vh = Math.round((by - ty) * sc * 10) / 10;
  const d = chosenLoops.map((l) => {
    const pts = l.map(([x, y]) => [Math.round((x - lx) * sc * 10) / 10, Math.round((y - ty) * sc * 10) / 10]);
    return `M${pts[0][0]} ${pts[0][1]} ` + pts.slice(1).map(([x, y]) => `L${x} ${y}`).join(' ') + ' Z';
  }).join(' ');

  // Create clean 192x192 thumbnail DataURL
  const tc = document.createElement('canvas');
  tc.width = 192; tc.height = 192;
  const tg = tc.getContext('2d');
  const tsc = 172 / Math.max(bw, bh);
  const tw = bw * tsc, th = bh * tsc;
  tg.drawImage(c, minX, minY, bw, bh, (192 - tw) / 2, (192 - th) / 2, tw, th);

  return { path: d, vw: 1000, vh, thumbDataUrl: tc.toDataURL('image/png') };
}

// ============================================================================
// Swatches & Controls Binding
// ============================================================================
function setFrameRot(deg) {
  state.bxFrameRot = deg;
  el.frameRotateSelector?.querySelectorAll('[data-frame-rot]').forEach((b) => {
    const active = Number(b.dataset.frameRot) === deg;
    b.classList.toggle('active', active);
    b.setAttribute('aria-checked', active ? 'true' : 'false');
  });
}

function initSwatches() {
  FRAME_SWATCHES.forEach((color) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch-dot';
    b.style.background = color;
    b.title = color;
    b.addEventListener('click', () => {
      state.bxFrameColor = color;
      el.bxFrameColor.value = color;
      renderEditorPreview();
    });
    el.bxFrameSwatches.appendChild(b);
  });

  BG_SWATCHES.forEach((color) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch-dot';
    b.style.background = color;
    b.title = color;
    b.addEventListener('click', () => {
      state.bgColor1 = color;
      el.bgColor1.value = color;
      if (state.bgMode === 'black') setBgMode('solid');
      renderEditorPreview();
    });
    el.bgSwatches.appendChild(b);
  });
}

function setBgMode(mode) {
  state.bgMode = mode;
  el.bgModeSelector.querySelectorAll('[data-bg]').forEach((b) => {
    const active = b.dataset.bg === mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-checked', active ? 'true' : 'false');
  });
  el.bgColorControls.hidden = mode === 'black';
  el.bgColor2.hidden = mode !== 'gradient';
  renderEditorPreview();
}

function setFilmMode(film) {
  state.film = film;
  el.filmSelector.querySelectorAll('[data-film]').forEach((b) => {
    const active = b.dataset.film === film;
    b.classList.toggle('active', active);
    b.setAttribute('aria-checked', active ? 'true' : 'false');
  });
  const isLaser = film === 'laser';
  el.holoPreviewWrap.hidden = !isLaser;
  el.holoPreviewTag.hidden = !(isLaser && state.holoPreview);
  el.activeFilmBadge.textContent = isLaser ? '貼膜：✨ 雷射玻璃膜' : '貼膜：普通款';
  el.activeFilmBadge.classList.toggle('laser', isLaser);
  renderEditorPreview();
}

function bindEvents() {
  // Film switcher
  el.filmSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-film]');
    if (btn) setFilmMode(btn.dataset.film);
  });
  el.holoPreviewToggle.addEventListener('change', () => {
    state.holoPreview = el.holoPreviewToggle.checked;
    el.holoPreviewTag.hidden = !(state.film === 'laser' && state.holoPreview);
    renderEditorPreview();
  });

  // Beyblade X Iconic Frame
  el.bxFrameToggle.addEventListener('change', () => {
    state.bxFrameEnabled = el.bxFrameToggle.checked;
    el.bxFrameControls.hidden = !state.bxFrameEnabled;
    // When enabling the Iconic frame and bg is still default black, default inner circle to classic deep blue!
    if (state.bxFrameEnabled && state.bgMode === 'black') {
      setBgMode('solid');
    } else {
      renderEditorPreview();
    }
  });
  el.bxFrameColor.addEventListener('input', () => {
    state.bxFrameColor = el.bxFrameColor.value;
    renderEditorPreview();
  });
  el.frameOrderSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-frame-order]');
    if (!btn) return;
    state.bxFrameOrder = btn.dataset.frameOrder;
    el.frameOrderSelector.querySelectorAll('[data-frame-order]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    renderEditorPreview();
  });
  el.frameRotateSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-frame-rot]');
    if (!btn) return;
    setFrameRot(Number(btn.dataset.frameRot));
    renderEditorPreview();
  });

  // Background Mode
  el.bgModeSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bg]');
    if (btn) setBgMode(btn.dataset.bg);
  });
  el.bgColor1.addEventListener('input', () => { state.bgColor1 = el.bgColor1.value; renderEditorPreview(); });
  el.bgColor2.addEventListener('input', () => { state.bgColor2 = el.bgColor2.value; renderEditorPreview(); });

  // Series Tabs & Search
  el.seriesTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      state.activeSeries = tab.dataset.series;
      state.searchQuery = '';
      el.templateSearch.value = '';
      el.seriesTabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      const firstInSeries = state.templates.find((t) => t.series === state.activeSeries);
      if (firstInSeries) selectTemplate(firstInSeries);
      else renderTemplateGrid();
    });
  });
  el.templateSearch.addEventListener('input', () => {
    state.searchQuery = el.templateSearch.value;
    renderTemplateGrid();
  });

  // Image upload & transform controls
  el.uploadImageBtn.addEventListener('click', () => el.imageFileInput.click());
  el.imageFileInput.addEventListener('change', (e) => {
    if (e.target.files?.[0]) loadUserImageFile(e.target.files[0]);
    e.target.value = '';
  });

  el.zoomSlider.addEventListener('input', () => {
    const tpl = state.selectedTemplate;
    if (!state.userImage || !tpl) return;
    const pct = parseInt(el.zoomSlider.value, 10);
    const base = Math.max(tpl.vw / state.userImage.naturalWidth, tpl.vh / state.userImage.naturalHeight);
    state.imgScale = base * (pct / 100);
    el.zoomValue.textContent = `${pct}%`;
    renderEditorPreview();
  });
  el.rotateSlider.addEventListener('input', () => {
    state.imgRotate = parseInt(el.rotateSlider.value, 10);
    el.rotateValue.textContent = `${state.imgRotate}°`;
    renderEditorPreview();
  });
  el.flipHBtn.addEventListener('click', () => { state.flipH = !state.flipH; renderEditorPreview(); });
  el.flipVBtn.addEventListener('click', () => { state.flipV = !state.flipV; renderEditorPreview(); });
  el.fitFillBtn.addEventListener('click', () => fitImageToMask(true));
  el.resetTransformBtn.addEventListener('click', () => fitImageToMask(false));

  // Invert Beyblade pattern 180°
  el.invertPatternBtn.addEventListener('click', () => {
    setInvertPatternUI(!state.maskInverted);
    renderEditorPreview();
    showToast(state.maskInverted ? '已將陀螺剪裁形狀倒轉 180°（圖片維持正向）' : '已還原陀螺剪裁形狀為正向');
  });

  // Width inch input
  el.widthInchInput.addEventListener('input', () => {
    state.widthInch = clampWidthInch(el.widthInchInput.value);
    updateComputedSizeDisplay();
  });
  el.resetWidthBtn.addEventListener('click', () => {
    if (!state.selectedTemplate) return;
    state.widthInch = state.selectedTemplate.widthInch;
    el.widthInchInput.value = state.widthInch.toFixed(2);
    updateComputedSizeDisplay();
  });

  // Quantity stepper
  el.qtyMinusBtn.addEventListener('click', () => {
    state.qty = Math.max(1, (parseInt(el.qtyInput.value, 10) || 1) - 1);
    el.qtyInput.value = state.qty;
  });
  el.qtyPlusBtn.addEventListener('click', () => {
    state.qty = Math.min(20, (parseInt(el.qtyInput.value, 10) || 1) + 1);
    el.qtyInput.value = state.qty;
  });
  el.qtyInput.addEventListener('change', () => {
    state.qty = Math.max(1, Math.min(20, parseInt(el.qtyInput.value, 10) || 1));
    el.qtyInput.value = state.qty;
  });

  // Direct Save 600 DPI PNG (no code / no auth needed!)
  el.downloadSingleBtn.addEventListener('click', async () => {
    if (!state.userImage && state.bgMode === 'black' && !state.bxFrameEnabled) {
      showToast('請先上傳貼紙圖片或設定背景顏色！');
      return;
    }
    const res = await exportCurrentSticker600DPI();
    const tpl = state.selectedTemplate;
    const fname = makeStickerFilename({
      series: tpl.series,
      nameEn: tpl.nameEn,
      nameZh: tpl.nameZh,
      film: state.film,
      maskInverted: state.maskInverted,
      widthInch: res.widthInch,
      qty: state.qty,
    }, 0);
    triggerDownload(res.blob, fname);
    showToast(`已儲存 600 DPI 實寸 PNG（寬 ${res.widthInch.toFixed(2)}" × 高 ${res.heightInch.toFixed(2)}"）`);
  });

  // Add to Cart (or Update existing cart item when in edit mode)
  el.addToCartBtn.addEventListener('click', async () => {
    if (!state.userImage && state.bgMode === 'black' && !state.bxFrameEnabled) {
      showToast('請先上傳圖片，再加入貼紙籃！');
      return;
    }
    const res = await exportCurrentSticker600DPI();
    const tpl = state.selectedTemplate;
    const designState = snapshotDesignState();

    if (state.editingCartId) {
      const idx = state.cart.findIndex((i) => i.id === state.editingCartId);
      if (idx !== -1) {
        state.cart[idx] = {
          id: state.editingCartId,
          beyId: tpl.id,
          series: tpl.series,
          nameZh: tpl.nameZh,
          nameEn: tpl.nameEn,
          film: state.film,
          maskInverted: state.maskInverted,
          qty: state.qty,
          designState,
          ...res,
        };
        setEditingCartMode(null);
        persistCartToDB();
        showToast(`已更新貼紙籃設計：${tpl.nameZh}（${getFilmLabel(state.film)} ×${state.qty}）`);
        return;
      }
      setEditingCartMode(null);
    }

    if (state.cart.length >= MAX_CART_STICKERS) {
      showToast(`每張訂單最多加入 ${MAX_CART_STICKERS} 款不同設計`);
      return;
    }
    state.cart.push({
      id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      beyId: tpl.id,
      series: tpl.series,
      nameZh: tpl.nameZh,
      nameEn: tpl.nameEn,
      film: state.film,
      maskInverted: state.maskInverted,
      qty: state.qty,
      designState,
      ...res,
    });
    persistCartToDB();
    renderCart();
    showToast(`已加入貼紙籃：${tpl.nameZh}（${getFilmLabel(state.film)} ×${state.qty}）`);
  });

  el.cancelEditCartBtn.addEventListener('click', () => {
    setEditingCartMode(null);
    showToast('已取消編輯');
  });

  // Cart Actions
  el.jumpToCartBtn.addEventListener('click', () => {
    el.cartSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  el.clearCartBtn.addEventListener('click', () => {
    state.cart = [];
    setEditingCartMode(null);
    persistCartToDB();
    renderCart();
  });
  el.downloadZipBtn.addEventListener('click', () => {
    if (!state.cart.length) return;
    const blob = buildCartZipBlob();
    triggerDownload(blob, `BeybladeX_Stickers_600DPI.zip`);
    showToast('已打包下載全部 600 DPI 實寸 PNG（按貼膜分資料夾）');
  });

  // Submit Order Dialog
  el.openSubmitOrderBtn.addEventListener('click', () => {
    if (!state.cart.length) return;
    const normalQty = state.cart.filter((i) => i.film === 'normal').reduce((s, i) => s + i.qty, 0);
    const laserQty = state.cart.filter((i) => i.film === 'laser').reduce((s, i) => s + i.qty, 0);
    el.dialogOrderBreakdown.innerHTML = `
      <div><strong>本次提交內容：</strong>共 ${state.cart.length} 款 / ${normalQty + laserQty} 張（600 DPI 透明實寸 PNG）</div>
      <div>• 普通款：<strong>${normalQty} 張</strong>　｜　✨ 雷射玻璃膜：<strong>${laserQty} 張</strong></div>
    `;
    el.submitFormStep.hidden = false;
    el.submitDialogFooter.hidden = false;
    el.submitSuccessStep.hidden = true;
    el.submitStatusBox.hidden = true;
    el.submitOrderDialog.showModal();
  });
  el.submitOrderForm.addEventListener('submit', handleOrderSubmit);

  el.copyIgMsgBtn.addEventListener('click', async () => {
    if (!state.lastOrderResult) return;
    try {
      await navigator.clipboard.writeText(state.lastOrderResult.igText);
      showToast('已複製 IG DM 確認訊息！請貼給店主確認');
    } catch {
      showToast('複製失敗，請手動長按上方文字複製');
    }
  });
  el.downloadOrderCardBtn.addEventListener('click', async () => {
    if (!state.lastOrderResult) return;
    const r = state.lastOrderResult;
    const blob = await renderOrderCardPNG(r.orderId, r.customerName, r.items);
    triggerDownload(blob, `Order_${r.orderId}_IG_Preview.png`);
    showToast('已下載訂單預覽卡（可直接貼去 IG DM）');
  });
  el.downloadSuccessZipBtn.addEventListener('click', () => {
    if (!state.lastOrderResult) return;
    const r = state.lastOrderResult;
    const blob = buildCartZipBlob(r.orderId, r.customerName);
    triggerDownload(blob, `${r.orderId}_600DPI_Stickers.zip`);
  });

  // Add Template Dialog
  let uploadedNewTplImg = null;
  const runNewTplPreview = () => {
    if (!uploadedNewTplImg) return;
    try {
      const res = vectorizeUploadedTemplateImage(
        uploadedNewTplImg,
        el.newTplSnapCircle.checked,
        el.newTplKeepHole.checked
      );
      state.pendingNewTpl = res;

      // Draw original preview
      const oc = el.newTplOrigCanvas.getContext('2d');
      oc.clearRect(0, 0, 180, 180);
      const os = 160 / Math.max(uploadedNewTplImg.width, uploadedNewTplImg.height);
      oc.drawImage(
        uploadedNewTplImg,
        (180 - uploadedNewTplImg.width * os) / 2,
        (180 - uploadedNewTplImg.height * os) / 2,
        uploadedNewTplImg.width * os,
        uploadedNewTplImg.height * os
      );

      // Draw optimized SVG vector mask preview
      const mc = el.newTplMaskCanvas.getContext('2d');
      mc.clearRect(0, 0, 180, 180);
      const ms = 156 / Math.max(res.vw, res.vh);
      mc.save();
      mc.translate((180 - res.vw * ms) / 2, (180 - res.vh * ms) / 2);
      mc.scale(ms, ms);
      const p = new Path2D(res.path);
      mc.fillStyle = 'rgba(56, 189, 248, 0.78)';
      mc.fill(p, 'evenodd');
      mc.strokeStyle = '#ffffff';
      mc.lineWidth = 14;
      mc.stroke(p);
      mc.restore();

      el.saveNewTplBtn.disabled = false;
    } catch (err) {
      showToast(err.message);
      el.saveNewTplBtn.disabled = true;
    }
  };

  el.openAddTemplateBtn.addEventListener('click', () => {
    state.pendingNewTpl = null;
    uploadedNewTplImg = null;
    el.addTemplateForm.reset();
    el.saveNewTplBtn.disabled = true;
    el.newTplOrigCanvas.getContext('2d').clearRect(0, 0, 180, 180);
    el.newTplMaskCanvas.getContext('2d').clearRect(0, 0, 180, 180);
    el.addTemplateDialog.showModal();
  });
  el.pickNewTplBtn.addEventListener('click', () => el.newTplFileInput.click());
  el.newTplFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      URL.revokeObjectURL(url);
      uploadedNewTplImg = im;
      if (!el.newTplNameZh.value.trim()) {
        el.newTplNameZh.value = file.name.replace(/\.[^.]+$/, '');
      }
      runNewTplPreview();
    };
    im.src = url;
    e.target.value = '';
  });
  el.newTplSnapCircle.addEventListener('change', runNewTplPreview);
  el.newTplKeepHole.addEventListener('change', runNewTplPreview);

  el.addTemplateForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.pendingNewTpl) return;
    const nameZh = el.newTplNameZh.value.trim();
    if (!nameZh) {
      el.newTplNameZh.classList.add('user-invalid-fallback');
      el.newTplNameZh.focus();
      return;
    }
    const series = el.newTplSeries.value;
    const newTpl = {
      id: `custom-${series.toLowerCase()}-${Date.now()}`,
      series,
      nameZh,
      nameEn: el.newTplNameEn.value.trim() || nameZh,
      code: el.newTplCode.value.trim() || series,
      spin: el.newTplSpin.value,
      accent: el.newTplAccent.value,
      widthInch: series === 'UX' ? 0.67 : 0.64,
      vw: state.pendingNewTpl.vw,
      vh: state.pendingNewTpl.vh,
      path: state.pendingNewTpl.path,
      fillRule: 'evenodd',
      thumb: state.pendingNewTpl.thumbDataUrl,
      status: 'verified',
      source: 'custom_user',
    };

    await saveCustomTemplateToDB(newTpl);
    // Also persist to local server disk if running locally
    if (location.protocol.startsWith('http') && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      fetch('/api/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newTpl),
      }).catch(() => {});
    }

    state.templates.unshift(newTpl);
    selectTemplate(newTpl);
    el.addTemplateDialog.close();
    showToast(`已優化並新增模板：${newTpl.series} ${newTpl.nameZh}！`);
  });

  el.exportCatalogBtn.addEventListener('click', () => {
    const payload = { version: 1, generatedAt: new Date().toISOString(), templates: state.templates };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    triggerDownload(blob, 'catalog.json');
    showToast('已匯出完整模板清單 catalog.json');
  });

  // Settings Dialog
  el.openSettingsBtn.addEventListener('click', () => {
    el.gasUrlInput.value = state.gasUrl;
    el.shopNameInput.value = state.shopName;
    el.settingsStatusText.textContent = state.gasUrl
      ? '✅ 已連結 Google Drive 自動收單網址'
      : 'ℹ️ 未設定 Google Drive 網址（本機測試時會自動存入 orders/ 資料夾）';
    el.settingsDialog.showModal();
  });
  el.settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    state.gasUrl = el.gasUrlInput.value.trim();
    state.shopName = el.shopNameInput.value.trim() || DEFAULT_SHOP_NAME;
    localStorage.setItem('bey_gas_url', state.gasUrl);
    localStorage.setItem('bey_shop_name', state.shopName);
    el.settingsDialog.close();
    showToast('店主設定已儲存！');
  });
}

// ============================================================================
// Bootstrap
// ============================================================================
async function init() {
  // Show helpful banner if opened inside Instagram / Facebook in-app iOS/Android browser
  const igBanner = document.getElementById('igWebviewBanner');
  if (igBanner && /Instagram|FBAN|FBAV/i.test(navigator.userAgent || '')) {
    igBanner.hidden = false;
  }

  // Customer-only mode on public URL: hide owner tools unless ?admin=1 or localhost/file://
  const params = new URLSearchParams(location.search);
  const isOwnerMode =
    params.get('admin') === '1' ||
    location.protocol === 'file:' ||
    location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1';
  document.querySelectorAll('.admin-only').forEach((node) => {
    node.hidden = !isOwnerMode;
  });

  setupModernDialogsAndForms();
  initSwatches();
  setupCanvasInteractions();
  bindEvents();
  await loadFrameLayerAssets();

  let baseTemplates = [];
  try {
    if (location.protocol.startsWith('http')) {
      const r = await fetch('templates/catalog.json', { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        baseTemplates = j.templates || [];
      }
    }
  } catch { /* fallback to inline catalog-data.js */ }

  if (!baseTemplates.length && window.BEY_CATALOG?.templates) {
    baseTemplates = window.BEY_CATALOG.templates;
  }

  const customTemplates = await loadCustomTemplates();
  const seen = new Set(baseTemplates.map((t) => t.id));
  const merged = [...baseTemplates];
  for (const ct of customTemplates) {
    if (!seen.has(ct.id)) merged.unshift(ct);
  }
  state.templates = merged;

  // Select first UX template by default (e.g. Aero Pegasus or Silver Wolf)
  const initial = state.templates.find((t) => t.series === 'UX') || state.templates[0];
  if (initial) selectTemplate(initial);
  setFilmMode('normal');
  state.cart = await loadCartFromDB();
  renderCart();
}

init();
