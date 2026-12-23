/* Poneglyph Bubble Line Annotator - Client Application */

class BubbleAnnotatorApp {
  constructor() {
    // Application State
    this.bubbles = [];
    this.totalBubbles = 0;
    this.currentIndex = 0;
    this.currentBubble = null;
    this.currentImage = null;
    this.lines = []; // [{ id, x1, y1, x2, y2, conf }]
    this.selectedLineIndex = -1;
    this.hoveredHandle = null; // 'nw','n','ne','e','se','s','sw','w','inside', null
    
    // Interaction State
    this.dragMode = null; // 'draw', 'move', 'resize', 'pan'
    this.dragStart = { x: 0, y: 0 };
    this.dragCurrent = { x: 0, y: 0 };
    this.activeHandle = null;
    this.initialBoxState = null;
    this.isSpacePressed = false;

    // Viewport & Zoom
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;

    // History (Undo/Redo)
    this.undoStack = [];
    this.redoStack = [];

    // AI & Model Settings
    this.aiSettings = {
      conf: 0.20,
      iou: 0.75,
      pad: 2,
      retryLowConf: true
    };
    this.ortSession = null;
    this.isModelLoading = false;
    this.isDetecting = false;

    // Filter & Search
    this.filter = 'all';
    this.searchQuery = '';
    this.page = 1;
    this.limit = 50;

    this.initDOMElements();
    this.initCanvas();
    this.initEventListeners();
    this.initModel();
    this.loadBubbles();
  }

  initDOMElements() {
    this.dom = {
      mainCanvas: document.getElementById('mainCanvas'),
      stitchedCanvas: document.getElementById('stitchedCanvas'),
      stitchedPlaceholder: document.getElementById('stitchedPlaceholder'),
      canvasViewport: document.getElementById('canvasViewport'),
      canvasTransformWrapper: document.getElementById('canvasTransformWrapper'),
      selectionHud: document.getElementById('selectionHud'),
      hudCoords: document.getElementById('hudCoords'),
      canvasEmptyHint: document.getElementById('canvasEmptyHint'),

      // Header stats
      globalProgressBar: document.getElementById('globalProgressBar'),
      statValidated: document.getElementById('statValidated'),
      statAuto: document.getElementById('statAuto'),
      statEmpty: document.getElementById('statEmpty'),
      statProgressPct: document.getElementById('statProgressPct'),
      statCurrentCount: document.getElementById('statCurrentCount'),
      statTotalCount: document.getElementById('statTotalCount'),
      datasetSourceText: document.getElementById('datasetSourceText'),

      // Bubble info
      currentBubbleId: document.getElementById('currentBubbleId'),
      currentBubbleMeta: document.getElementById('currentBubbleMeta'),
      currentBubbleSplit: document.getElementById('currentBubbleSplit'),
      transcriptText: document.getElementById('transcriptText'),

      // Navigation & action buttons
      btnPrevBubble: document.getElementById('btnPrevBubble'),
      btnNextBubble: document.getElementById('btnNextBubble'),
      btnAutoAnnotate: document.getElementById('btnAutoAnnotate'),
      btnMarkValidated: document.getElementById('btnMarkValidated'),
      btnMarkEmpty: document.getElementById('btnMarkEmpty'),
      btnUndo: document.getElementById('btnUndo'),
      btnRedo: document.getElementById('btnRedo'),

      // Zoom
      btnZoomIn: document.getElementById('btnZoomIn'),
      btnZoomOut: document.getElementById('btnZoomOut'),
      btnZoomReset: document.getElementById('btnZoomReset'),
      btnZoomFit: document.getElementById('btnZoomFit'),

      // Line tools
      btnSortReadingOrder: document.getElementById('btnSortReadingOrder'),
      btnSplitSelectedLine: document.getElementById('btnSplitSelectedLine'),
      btnMergeSelectedLines: document.getElementById('btnMergeSelectedLines'),
      btnClearAllLines: document.getElementById('btnClearAllLines'),
      linesCountBadge: document.getElementById('linesCountBadge'),
      lineCardsList: document.getElementById('lineCardsList'),

      // Left sidebar
      bubbleList: document.getElementById('bubbleList'),
      searchInput: document.getElementById('searchInput'),
      btnClearSearch: document.getElementById('btnClearSearch'),
      filterTabs: document.querySelectorAll('.tab-btn'),
      btnPrevListPage: document.getElementById('btnPrevListPage'),
      btnNextListPage: document.getElementById('btnNextListPage'),
      pageInfoText: document.getElementById('pageInfoText'),

      // Modals
      modalAiSettings: document.getElementById('modalAiSettings'),
      btnOpenAiSettings: document.getElementById('btnOpenAiSettings'),
      settingConf: document.getElementById('settingConf'),
      lblConfVal: document.getElementById('lblConfVal'),
      settingIou: document.getElementById('settingIou'),
      lblIouVal: document.getElementById('lblIouVal'),
      settingPad: document.getElementById('settingPad'),
      lblPadVal: document.getElementById('lblPadVal'),
      settingRetryLowConf: document.getElementById('settingRetryLowConf'),
      engineStatus: document.getElementById('engineStatus'),

      modalExport: document.getElementById('modalExport'),
      btnOpenExportModal: document.getElementById('btnOpenExportModal'),
      exportOutputDir: document.getElementById('exportOutputDir'),
      exportOnlyValidated: document.getElementById('exportOnlyValidated'),
      btnConfirmExport: document.getElementById('btnConfirmExport'),

      modalFolder: document.getElementById('modalFolder'),
      btnOpenFolderModal: document.getElementById('btnOpenFolderModal'),
      inputFolderDir: document.getElementById('inputFolderDir'),
      btnConfirmLoadFolder: document.getElementById('btnConfirmLoadFolder'),

      modalHelp: document.getElementById('modalHelp'),
      btnHelp: document.getElementById('btnHelp'),

      toast: document.getElementById('toast'),
      toastIcon: document.getElementById('toastIcon'),
      toastMsg: document.getElementById('toastMsg')
    };

    this.ctx = this.dom.mainCanvas.getContext('2d');
    this.stitchedCtx = this.dom.stitchedCanvas.getContext('2d');
  }

  initCanvas() {
    this.dom.mainCanvas.width = 400;
    this.dom.mainCanvas.height = 300;
  }

  async initModel() {
    if (typeof ort === 'undefined') {
      this.dom.engineStatus.textContent = 'Moteur Serveur Python / ONNX (Actif)';
      return;
    }

    try {
      this.isModelLoading = true;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = '/wasm/';

      const modelUrl = '/models/bubble_line_detector_yolo26n.onnx';
      this.ortSession = await ort.InferenceSession.create(modelUrl, {
        executionProviders: ['webgpu', 'wasm']
      });
      this.dom.engineStatus.textContent = 'WebGPU / WASM Local (Actif)';
      this.isModelLoading = false;
    } catch (err) {
      console.warn('Inférence client non initialisée, fallback serveur:', err);
      this.dom.engineStatus.textContent = 'Moteur Serveur Python / GPU (Actif)';
      this.isModelLoading = false;
    }
  }

  async loadBubbles() {
    try {
      const q = new URLSearchParams({
        page: this.page.toString(),
        limit: this.limit.toString(),
        filter: this.filter,
        search: this.searchQuery
      });

      const res = await fetch(`/api/bubbles?${q.toString()}`);
      const data = await res.json();
      
      this.bubbles = data.bubbles || [];
      this.totalBubbles = data.total || 0;
      this.updateProgressStats(data.stats);

      if (data.source) {
        this.dom.datasetSourceText.textContent = data.source;
      }

      this.renderBubbleList();
      this.updatePagination(data.page, data.totalPages);

      if (this.bubbles.length > 0) {
        this.selectBubble(0);
      } else {
        this.clearStudio();
      }
    } catch (err) {
      this.showToast('Erreur chargement des bulles: ' + err.message, '⚠️');
    }
  }

  updateProgressStats(stats) {
    if (!stats) return;
    const total = stats.total || this.totalBubbles || 1;
    const validated = stats.validated || 0;
    const auto = stats.auto || 0;
    const empty = stats.empty || 0;
    const annotated = validated + auto + empty;

    const pct = Math.min(100, Math.round((annotated / total) * 100));
    this.dom.globalProgressBar.style.width = `${pct}%`;
    this.dom.statProgressPct.textContent = `${pct}%`;
    this.dom.statValidated.textContent = validated;
    this.dom.statAuto.textContent = auto;
    this.dom.statEmpty.textContent = empty;
    this.dom.statCurrentCount.textContent = annotated;
    this.dom.statTotalCount.textContent = total;
  }

  renderBubbleList() {
    const list = this.dom.bubbleList;
    list.innerHTML = '';

    if (this.bubbles.length === 0) {
      list.innerHTML = '<div class="list-loading">Aucune bulle ne correspond aux critères.</div>';
      return;
    }

    this.bubbles.forEach((b, idx) => {
      const card = document.createElement('div');
      card.className = `bubble-card ${idx === this.currentIndex ? 'active' : ''}`;
      card.dataset.index = idx;

      let statusColor = 'dot-gray';
      let statusLabel = 'À faire';
      if (b.status === 'validated') {
        statusColor = 'dot-green';
        statusLabel = 'Validée';
      } else if (b.status === 'auto_detected') {
        statusColor = 'dot-blue';
        statusLabel = 'Auto';
      } else if (b.status === 'empty') {
        statusColor = 'dot-gray';
        statusLabel = 'Vide';
      }

      const lineCount = (b.lines && b.lines.length) ? b.lines.length : 0;
      const splitClass = b.split === 'val' ? 'split-val' : (b.split === 'test' ? 'split-test' : 'split-train');
      const snippet = b.text ? b.text.slice(0, 32) + (b.text.length > 32 ? '...' : '') : 'Sans texte cible';

      card.innerHTML = `
        <div class="bubble-thumb-box">
          <img src="/api/image?file=${encodeURIComponent(b.image_file)}" class="bubble-thumb-img" loading="lazy" />
        </div>
        <div class="bubble-info">
          <div class="bubble-id-row">
            <span class="bubble-num">#${b.id}</span>
            <span class="card-split-pill ${splitClass}">${b.split || 'train'}</span>
          </div>
          <span class="bubble-snippet">${snippet}</span>
          <div class="bubble-card-status">
            <span class="stat-dot ${statusColor}"></span>
            <span>${statusLabel}</span>
            <span>&bull;</span>
            <span>${lineCount} ${lineCount > 1 ? 'lignes' : 'ligne'}</span>
          </div>
        </div>
      `;

      card.addEventListener('click', () => {
        if (idx !== this.currentIndex) {
          this.saveCurrentBubble().then(() => {
            this.selectBubble(idx);
          });
        }
      });

      list.appendChild(card);
    });
  }

  updatePagination(page, totalPages) {
    this.page = page || 1;
    this.dom.pageInfoText.textContent = `${this.page} / ${totalPages || 1}`;
    this.dom.btnPrevListPage.disabled = this.page <= 1;
    this.dom.btnNextListPage.disabled = this.page >= totalPages;
  }

  async selectBubble(index) {
    if (index < 0 || index >= this.bubbles.length) return;
    this.currentIndex = index;
    const b = this.bubbles[index];
    this.currentBubble = b;

    // Update list card selection highlight
    const cards = this.dom.bubbleList.querySelectorAll('.bubble-card');
    cards.forEach((c, i) => {
      c.classList.toggle('active', i === index);
    });

    // Populate metadata
    this.dom.currentBubbleId.textContent = `Bulle #${b.id}`;
    this.dom.currentBubbleSplit.textContent = b.split || 'train';
    this.dom.currentBubbleSplit.className = `split-pill split-${b.split || 'train'}`;
    this.dom.transcriptText.textContent = b.text || 'Aucun texte cible associé.';

    // Load Image
    const imgUrl = `/api/image?file=${encodeURIComponent(b.image_file)}`;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.currentImage = img;
      this.dom.currentBubbleMeta.textContent = `${img.naturalWidth} × ${img.naturalHeight} px`;
      
      // Load Lines
      this.lines = (b.lines || []).map((l, i) => ({
        id: l.id || `line_${i + 1}`,
        x1: Math.round(l.x1),
        y1: Math.round(l.y1),
        x2: Math.round(l.x2),
        y2: Math.round(l.y2),
        conf: l.conf || 1.0
      }));

      this.selectedLineIndex = -1;
      this.undoStack = [];
      this.redoStack = [];

      this.fitZoom();
      this.redrawCanvas();
      this.renderLineList();
      this.updateStitchedPreview();
      this.updateEmptyHint();
    };
    img.src = imgUrl;
  }

  updateEmptyHint() {
    if (this.lines.length === 0) {
      this.dom.canvasEmptyHint.classList.remove('hidden');
    } else {
      this.dom.canvasEmptyHint.classList.add('hidden');
    }
  }

  clearStudio() {
    this.currentBubble = null;
    this.currentImage = null;
    this.lines = [];
    this.ctx.clearRect(0, 0, this.dom.mainCanvas.width, this.dom.mainCanvas.height);
    this.renderLineList();
    this.updateStitchedPreview();
  }

  fitZoom() {
    if (!this.currentImage) return;
    const vp = this.dom.canvasViewport;
    const vpW = vp.clientWidth - 48;
    const vpH = vp.clientHeight - 48;

    const imgW = this.currentImage.naturalWidth;
    const imgH = this.currentImage.naturalHeight;

    const scaleX = vpW / imgW;
    const scaleY = vpH / imgH;
    let targetZoom = Math.min(scaleX, scaleY);
    targetZoom = Math.max(0.5, Math.min(targetZoom, 4.0));

    this.zoom = targetZoom;
    this.panX = (vp.clientWidth - imgW * this.zoom) / 2;
    this.panY = (vp.clientHeight - imgH * this.zoom) / 2;
    this.applyTransform();
  }

  applyTransform() {
    this.dom.canvasTransformWrapper.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
    this.dom.btnZoomReset.textContent = `${Math.round(this.zoom * 100)}%`;
  }

  redrawCanvas() {
    if (!this.currentImage) return;
    const img = this.currentImage;
    const canvas = this.dom.mainCanvas;
    
    if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);

    // Draw Line Bounding Boxes
    this.lines.forEach((line, idx) => {
      const isSelected = idx === this.selectedLineIndex;
      const x = Math.min(line.x1, line.x2);
      const y = Math.min(line.y1, line.y2);
      const w = Math.abs(line.x2 - line.x1);
      const h = Math.abs(line.y2 - line.y1);

      // Fill
      ctx.fillStyle = isSelected ? 'rgba(56, 189, 248, 0.28)' : 'rgba(16, 185, 129, 0.16)';
      ctx.fillRect(x, y, w, h);

      // Border
      ctx.lineWidth = isSelected ? 2.5 : 1.8;
      ctx.strokeStyle = isSelected ? '#38bdf8' : '#10b981';
      ctx.strokeRect(x, y, w, h);

      // Index Badge on Top-Left
      const badgeText = `#${idx + 1}`;
      ctx.font = 'bold 11px JetBrains Mono, monospace';
      const badgeW = ctx.measureText(badgeText).width + 8;
      const badgeH = 16;
      const badgeX = x;
      const badgeY = y >= badgeH ? y - badgeH : y;

      ctx.fillStyle = isSelected ? '#0284c7' : '#059669';
      ctx.fillRect(badgeX, badgeY, badgeW, badgeH);

      ctx.fillStyle = '#ffffff';
      ctx.fillText(badgeText, badgeX + 4, badgeY + 12);

      // If selected, draw 8 resize handles
      if (isSelected) {
        this.drawHandles(ctx, x, y, w, h);
      }
    });

    // Draw active drawing box
    if (this.dragMode === 'draw') {
      const x = Math.min(this.dragStart.x, this.dragCurrent.x);
      const y = Math.min(this.dragStart.y, this.dragCurrent.y);
      const w = Math.abs(this.dragCurrent.x - this.dragStart.x);
      const h = Math.abs(this.dragCurrent.y - this.dragStart.y);

      ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.fillRect(x, y, w, h);
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#38bdf8';
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
    }
  }

  drawHandles(ctx, x, y, w, h) {
    const handleSize = 6;
    const handles = this.getHandleCoordinates(x, y, w, h);

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 1.5;

    for (const hKey in handles) {
      const pt = handles[hKey];
      ctx.fillRect(pt.x - handleSize / 2, pt.y - handleSize / 2, handleSize, handleSize);
      ctx.strokeRect(pt.x - handleSize / 2, pt.y - handleSize / 2, handleSize, handleSize);
    }
  }

  getHandleCoordinates(x, y, w, h) {
    return {
      nw: { x: x, y: y },
      n:  { x: x + w / 2, y: y },
      ne: { x: x + w, y: y },
      e:  { x: x + w, y: y + h / 2 },
      se: { x: x + w, y: y + h },
      s:  { x: x + w / 2, y: y + h },
      sw: { x: x, y: y + h },
      w:  { x: x, y: y + h / 2 },
    };
  }

  renderLineList() {
    const list = this.dom.lineCardsList;
    list.innerHTML = '';
    this.dom.linesCountBadge.textContent = `${this.lines.length} ${this.lines.length > 1 ? 'lignes' : 'ligne'}`;

    if (this.lines.length === 0) {
      list.innerHTML = `
        <div class="empty-lines-state">
          <span class="empty-icon">📏</span>
          <span class="empty-title">Aucune ligne annotée</span>
          <span class="empty-desc">Tracez un rectangle à la souris sur le texte ou cliquez sur "Annoter automatiquement".</span>
        </div>
      `;
      return;
    }

    this.lines.forEach((line, idx) => {
      const card = document.createElement('div');
      card.className = `line-card ${idx === this.selectedLineIndex ? 'selected' : ''}`;
      const w = Math.abs(line.x2 - line.x1);
      const h = Math.abs(line.y2 - line.y1);
      const confStr = line.conf < 1.0 ? `(${Math.round(line.conf * 100)}%)` : '';

      card.innerHTML = `
        <div class="line-index-badge">#${idx + 1}</div>
        <div class="line-crop-preview" id="lineCrop_${idx}"></div>
        <div class="line-details">
          <span class="line-dim">${w} &times; ${h} px</span>
          <span class="line-conf">${confStr}</span>
        </div>
        <div class="line-actions">
          <button class="btn-line-act act-up" title="Monter">&uarr;</button>
          <button class="btn-line-act act-down" title="Descendre">&darr;</button>
          <button class="btn-line-act act-del" title="Supprimer">&times;</button>
        </div>
      `;

      // Click to select
      card.addEventListener('click', (e) => {
        if (!e.target.closest('.btn-line-act')) {
          this.selectedLineIndex = idx;
          this.renderLineList();
          this.redrawCanvas();
        }
      });

      // Line Action handlers
      card.querySelector('.act-up').addEventListener('click', (e) => {
        e.stopPropagation();
        this.moveLineOrder(idx, -1);
      });
      card.querySelector('.act-down').addEventListener('click', (e) => {
        e.stopPropagation();
        this.moveLineOrder(idx, 1);
      });
      card.querySelector('.act-del').addEventListener('click', (e) => {
        e.stopPropagation();
        this.deleteLine(idx);
      });

      list.appendChild(card);
      this.generateLineCropThumbnail(line, `lineCrop_${idx}`);
    });
  }

  generateLineCropThumbnail(line, elementId) {
    if (!this.currentImage) return;
    const el = document.getElementById(elementId);
    if (!el) return;

    const x = Math.max(0, Math.min(line.x1, line.x2));
    const y = Math.max(0, Math.min(line.y1, line.y2));
    const w = Math.max(1, Math.abs(line.x2 - line.x1));
    const h = Math.max(1, Math.abs(line.y2 - line.y1));

    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = w;
    thumbCanvas.height = h;
    const tctx = thumbCanvas.getContext('2d');
    tctx.drawImage(this.currentImage, x, y, w, h, 0, 0, w, h);

    const img = document.createElement('img');
    img.src = thumbCanvas.toDataURL();
    el.innerHTML = '';
    el.appendChild(img);
  }

  updateStitchedPreview() {
    const canvas = this.dom.stitchedCanvas;
    const ctx = this.stitchedCtx;
    const placeholder = this.dom.stitchedPlaceholder;

    if (!this.currentImage || this.lines.length === 0) {
      canvas.width = 0;
      placeholder.classList.remove('hidden');
      return;
    }

    placeholder.classList.add('hidden');
    const pad = this.aiSettings.pad || 2;
    const gap = 8;
    const img = this.currentImage;
    const imgW = img.naturalWidth;
    const imgH = img.naturalHeight;

    // Crop each line with padding
    const crops = this.lines.map((box) => {
      const minX = Math.max(0, Math.min(box.x1, box.x2) - pad);
      const minY = Math.max(0, Math.min(box.y1, box.y2) - pad);
      const maxX = Math.min(imgW, Math.max(box.x1, box.x2) + pad);
      const maxY = Math.min(imgH, Math.max(box.y1, box.y2) + pad);
      return {
        x1: minX,
        y1: minY,
        w: Math.max(1, maxX - minX),
        h: Math.max(1, maxY - minY)
      };
    });

    const targetH = Math.max(...crops.map(c => c.h));
    const resizedCrops = crops.map(c => {
      const w = c.h === targetH ? c.w : Math.max(1, Math.round(c.w * (targetH / c.h)));
      return { ...c, targetW: w, targetH };
    });

    const totalW = resizedCrops.reduce((sum, c) => sum + c.targetW, 0) + gap * Math.max(0, resizedCrops.length - 1);

    canvas.width = Math.max(1, totalW);
    canvas.height = targetH;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    let curX = 0;
    for (const crop of resizedCrops) {
      ctx.drawImage(img, crop.x1, crop.y1, crop.w, crop.h, curX, 0, crop.targetW, crop.targetH);
      curX += crop.targetW + gap;
    }
  }

  // Auto-Annotation execution
  async runAutoAnnotate() {
    if (!this.currentImage || !this.currentBubble || this.isDetecting) return;
    this.isDetecting = true;
    this.dom.btnAutoAnnotate.classList.add('loading');

    this.recordUndoState();

    try {
      let detectedBoxes = [];

      // Try local client-side WebGPU/WASM ONNX Runtime first
      if (this.ortSession) {
        detectedBoxes = await this.detectLinesClientSide(this.currentImage);
      } else {
        // Fallback to server API
        detectedBoxes = await this.detectLinesServerSide(this.currentBubble.id);
      }

      if (detectedBoxes.length === 0 && this.aiSettings.retryLowConf) {
        this.showToast('0 ligne avec seuil standard, retry avec seuil bas (0.08)...', '🔄');
        if (this.ortSession) {
          detectedBoxes = await this.detectLinesClientSide(this.currentImage, 0.08);
        } else {
          detectedBoxes = await this.detectLinesServerSide(this.currentBubble.id, 0.08);
        }
      }

      if (detectedBoxes.length > 0) {
        // Sort in reading order top to bottom
        detectedBoxes = this.sortBoxesTopToBottom(detectedBoxes);
        this.lines = detectedBoxes;
        this.selectedLineIndex = 0;
        this.currentBubble.status = 'auto_detected';

        this.showToast(`${detectedBoxes.length} lignes auto-détectées !`, '⚡');
      } else {
        this.showToast('Aucune ligne détectée sur cette bulle.', 'ℹ️');
      }

      this.redrawCanvas();
      this.renderLineList();
      this.updateStitchedPreview();
      this.updateEmptyHint();
      this.saveCurrentBubble();
    } catch (err) {
      console.error(err);
      this.showToast('Erreur détection: ' + err.message, '⚠️');
    } finally {
      this.isDetecting = false;
      this.dom.btnAutoAnnotate.classList.remove('loading');
    }
  }

  async detectLinesClientSide(img, customConf = null) {
    const targetSize = 1024;
    const imgW = img.naturalWidth;
    const imgH = img.naturalHeight;

    const scale = Math.min(targetSize / imgW, targetSize / imgH);
    const newW = Math.round(imgW * scale);
    const newH = Math.round(imgH * scale);
    const padX = (targetSize - newW) / 2;
    const padY = (targetSize - newH) / 2;

    const canvas = document.createElement('canvas');
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(img, padX, padY, newW, newH);

    const imgData = ctx.getImageData(0, 0, targetSize, targetSize).data;
    const pixelCount = targetSize * targetSize;
    const floatData = new Float32Array(3 * pixelCount);

    for (let i = 0; i < pixelCount; i++) {
      floatData[i] = imgData[i * 4] / 255.0;
      floatData[pixelCount + i] = imgData[i * 4 + 1] / 255.0;
      floatData[2 * pixelCount + i] = imgData[i * 4 + 2] / 255.0;
    }

    const tensor = new ort.Tensor('float32', floatData, [1, 3, targetSize, targetSize]);
    const result = await this.ortSession.run({ images: tensor });
    const raw = result.output0.data;

    const confThresh = customConf || this.aiSettings.conf;
    const padSafety = this.aiSettings.pad || 2;
    const boxes = [];

    for (let i = 0; i < raw.length; i += 6) {
      const score = raw[i + 4];
      if (score < confThresh) continue;

      let x1 = Math.max(0, Math.min((raw[i] - padX) / scale, imgW));
      let y1 = Math.max(0, Math.min((raw[i + 1] - padY) / scale, imgH));
      let x2 = Math.max(0, Math.min((raw[i + 2] - padX) / scale, imgW));
      let y2 = Math.max(0, Math.min((raw[i + 3] - padY) / scale, imgH));

      // Apply optional safety padding
      x1 = Math.max(0, x1 - padSafety);
      y1 = Math.max(0, y1 - padSafety);
      x2 = Math.min(imgW, x2 + padSafety);
      y2 = Math.min(imgH, y2 + padSafety);

      const w = x2 - x1;
      const h = y2 - y1;
      if (w >= 3 && h >= 3) {
        boxes.push({
          id: `line_${boxes.length + 1}`,
          x1: Math.round(x1),
          y1: Math.round(y1),
          x2: Math.round(x2),
          y2: Math.round(y2),
          conf: Number(score.toFixed(3))
        });
      }
    }

    return this.deduplicateBoxes(boxes, this.aiSettings.iou);
  }

  async detectLinesServerSide(bubbleId, customConf = null) {
    const confVal = customConf !== null ? customConf : this.aiSettings.conf;
    const res = await fetch('/api/detect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: bubbleId,
        conf: confVal,
        iou: this.aiSettings.iou,
        pad: this.aiSettings.pad
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Serveur HTTP ${res.status}: ${errText.slice(0, 100)}`);
    }
    const data = await res.json();
    if (data.status === 'error') {
      throw new Error(data.message || 'Erreur lors de la détection');
    }
    return data.boxes || [];
  }

  deduplicateBoxes(boxes, iouThreshold) {
    if (boxes.length <= 1) return boxes;
    // Sort by confidence descending
    const sorted = [...boxes].sort((a, b) => b.conf - a.conf);
    const kept = [];

    for (const box of sorted) {
      let isOverlap = false;
      for (const existing of kept) {
        if (this.calculateIoU(box, existing) >= iouThreshold) {
          isOverlap = true;
          break;
        }
      }
      if (!isOverlap) kept.push(box);
    }
    return kept;
  }

  calculateIoU(b1, b2) {
    const xA = Math.max(b1.x1, b2.x1);
    const yA = Math.max(b1.y1, b2.y1);
    const xB = Math.min(b1.x2, b2.x2);
    const yB = Math.min(b1.y2, b2.y2);

    const interW = Math.max(0, xB - xA);
    const interH = Math.max(0, yB - yA);
    const interArea = interW * interH;
    if (interArea === 0) return 0;

    const area1 = Math.abs((b1.x2 - b1.x1) * (b1.y2 - b1.y1));
    const area2 = Math.abs((b2.x2 - b2.x1) * (b2.y2 - b2.y1));
    return interArea / (area1 + area2 - interArea);
  }

  sortBoxesTopToBottom(boxes) {
    return [...boxes].sort((a, b) => {
      const centerYA = (a.y1 + a.y2) / 2;
      const centerYB = (b.y1 + b.y2) / 2;
      return centerYA - centerYB;
    });
  }

  // History & Editing
  recordUndoState() {
    this.undoStack.push(JSON.parse(JSON.stringify(this.lines)));
    this.redoStack = [];
    if (this.undoStack.length > 50) this.undoStack.shift();
  }

  undo() {
    if (this.undoStack.length === 0) return;
    this.redoStack.push(JSON.parse(JSON.stringify(this.lines)));
    this.lines = this.undoStack.pop();
    this.selectedLineIndex = -1;
    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.updateEmptyHint();
    this.saveCurrentBubble();
  }

  redo() {
    if (this.redoStack.length === 0) return;
    this.undoStack.push(JSON.parse(JSON.stringify(this.lines)));
    this.lines = this.redoStack.pop();
    this.selectedLineIndex = -1;
    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.updateEmptyHint();
    this.saveCurrentBubble();
  }

  moveLineOrder(index, direction) {
    const newIdx = index + direction;
    if (newIdx < 0 || newIdx >= this.lines.length) return;
    this.recordUndoState();
    const temp = this.lines[index];
    this.lines[index] = this.lines[newIdx];
    this.lines[newIdx] = temp;
    this.selectedLineIndex = newIdx;
    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.saveCurrentBubble();
  }

  deleteLine(index) {
    this.recordUndoState();
    this.lines.splice(index, 1);
    if (this.selectedLineIndex >= this.lines.length) {
      this.selectedLineIndex = this.lines.length - 1;
    }
    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.updateEmptyHint();
    this.saveCurrentBubble();
  }

  splitSelectedLine() {
    if (this.selectedLineIndex < 0 || this.selectedLineIndex >= this.lines.length) {
      this.showToast('Sélectionnez d\'abord une ligne à scinder', 'ℹ️');
      return;
    }
    this.recordUndoState();
    const box = this.lines[this.selectedLineIndex];
    const midY = Math.round((box.y1 + box.y2) / 2);

    const line1 = { ...box, y2: midY, id: `line_${this.lines.length + 1}` };
    const line2 = { ...box, y1: midY, id: `line_${this.lines.length + 2}` };

    this.lines.splice(this.selectedLineIndex, 1, line1, line2);
    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.saveCurrentBubble();
    this.showToast('Ligne scindée en 2 !', '✂️');
  }

  mergeLines() {
    if (this.lines.length < 2) return;
    this.recordUndoState();
    if (this.selectedLineIndex < 0) this.selectedLineIndex = 0;
    const targetIdx = this.selectedLineIndex;
    const nextIdx = targetIdx + 1 < this.lines.length ? targetIdx + 1 : targetIdx - 1;

    const b1 = this.lines[targetIdx];
    const b2 = this.lines[nextIdx];

    const merged = {
      id: `line_${targetIdx + 1}`,
      x1: Math.min(b1.x1, b2.x1),
      y1: Math.min(b1.y1, b2.y1),
      x2: Math.max(b1.x2, b2.x2),
      y2: Math.max(b1.y2, b2.y2),
      conf: Math.max(b1.conf, b2.conf)
    };

    const first = Math.min(targetIdx, nextIdx);
    const second = Math.max(targetIdx, nextIdx);
    this.lines.splice(second, 1);
    this.lines.splice(first, 1, merged);
    this.selectedLineIndex = first;

    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.saveCurrentBubble();
    this.showToast('Lignes fusionnées !', '🔗');
  }

  clearAllLines() {
    if (this.lines.length === 0) return;
    this.recordUndoState();
    this.lines = [];
    this.selectedLineIndex = -1;
    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.updateEmptyHint();
    this.saveCurrentBubble();
    this.showToast('Toutes les lignes ont été effacées', '🗑️');
  }

  async saveCurrentBubble() {
    if (!this.currentBubble) return;
    this.currentBubble.lines = this.lines;

    try {
      await fetch('/api/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: this.currentBubble.id,
          lines: this.lines,
          status: this.currentBubble.status || 'unannotated'
        })
      });
    } catch (err) {
      console.error('Erreur sauvegarde:', err);
    }
  }

  markValidated() {
    if (!this.currentBubble) return;
    this.currentBubble.status = 'validated';
    this.saveCurrentBubble();
    this.showToast('Bulle validée !', '✅');
    this.renderBubbleList();
    // Auto advance to next bubble
    setTimeout(() => this.nextBubble(), 250);
  }

  markEmpty() {
    if (!this.currentBubble) return;
    this.recordUndoState();
    this.lines = [];
    this.currentBubble.status = 'empty';
    this.redrawCanvas();
    this.renderLineList();
    this.updateStitchedPreview();
    this.updateEmptyHint();
    this.saveCurrentBubble();
    this.showToast('Bulle marquée vide / sans texte', '🚫');
    this.renderBubbleList();
    setTimeout(() => this.nextBubble(), 250);
  }

  nextBubble() {
    if (this.currentIndex + 1 < this.bubbles.length) {
      this.saveCurrentBubble().then(() => {
        this.selectBubble(this.currentIndex + 1);
      });
    }
  }

  prevBubble() {
    if (this.currentIndex - 1 >= 0) {
      this.saveCurrentBubble().then(() => {
        this.selectBubble(this.currentIndex - 1);
      });
    }
  }

  // Mouse & Pointer Canvas Interactions
  initCanvasInteractions() {
    const vp = this.dom.canvasViewport;

    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
      const newZoom = Math.max(0.2, Math.min(this.zoom * zoomFactor, 15.0));

      this.panX = mouseX - (mouseX - this.panX) * (newZoom / this.zoom);
      this.panY = mouseY - (mouseY - this.panY) * (newZoom / this.zoom);
      this.zoom = newZoom;
      this.applyTransform();
    }, { passive: false });

    vp.addEventListener('mousedown', (e) => {
      if (!this.currentImage) return;

      // Space + Left Click or Middle Click = Pan
      if (this.isSpacePressed || e.button === 1) {
        this.dragMode = 'pan';
        this.dragStart = { x: e.clientX - this.panX, y: e.clientY - this.panY };
        vp.style.cursor = 'grabbing';
        return;
      }

      if (e.button !== 0) return; // Left click only

      const imgPos = this.clientToImageCoords(e.clientX, e.clientY);

      // Check if clicking a resize handle of the selected line
      if (this.selectedLineIndex >= 0) {
        const box = this.lines[this.selectedLineIndex];
        const handle = this.getHitHandle(box, imgPos.x, imgPos.y);
        if (handle) {
          this.dragMode = 'resize';
          this.activeHandle = handle;
          this.dragStart = imgPos;
          this.initialBoxState = { ...box };
          this.recordUndoState();
          return;
        }
      }

      // Check if clicking inside an existing box to select / move
      let clickedBoxIdx = -1;
      for (let i = this.lines.length - 1; i >= 0; i--) {
        if (this.isPointInsideBox(this.lines[i], imgPos.x, imgPos.y)) {
          clickedBoxIdx = i;
          break;
        }
      }

      if (clickedBoxIdx >= 0) {
        this.selectedLineIndex = clickedBoxIdx;
        this.dragMode = 'move';
        this.dragStart = imgPos;
        this.initialBoxState = { ...this.lines[clickedBoxIdx] };
        this.recordUndoState();
        this.renderLineList();
        this.redrawCanvas();
        return;
      }

      // Otherwise: Start drawing a new box
      this.recordUndoState();
      this.selectedLineIndex = -1;
      this.dragMode = 'draw';
      this.dragStart = imgPos;
      this.dragCurrent = imgPos;
      this.dom.selectionHud.classList.remove('hidden');
      this.renderLineList();
      this.redrawCanvas();
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.currentImage) return;

      if (this.dragMode === 'pan') {
        this.panX = e.clientX - this.dragStart.x;
        this.panY = e.clientY - this.dragStart.y;
        this.applyTransform();
        return;
      }

      const imgPos = this.clientToImageCoords(e.clientX, e.clientY);

      if (this.dragMode === 'draw') {
        this.dragCurrent = imgPos;
        const w = Math.round(Math.abs(this.dragCurrent.x - this.dragStart.x));
        const h = Math.round(Math.abs(this.dragCurrent.y - this.dragStart.y));
        this.dom.hudCoords.textContent = `w: ${w}px, h: ${h}px`;
        this.redrawCanvas();
        return;
      }

      if (this.dragMode === 'move' && this.selectedLineIndex >= 0) {
        const dx = Math.round(imgPos.x - this.dragStart.x);
        const dy = Math.round(imgPos.y - this.dragStart.y);
        const box = this.lines[this.selectedLineIndex];
        const w = this.initialBoxState.x2 - this.initialBoxState.x1;
        const h = this.initialBoxState.y2 - this.initialBoxState.y1;

        let newX1 = Math.max(0, Math.min(this.initialBoxState.x1 + dx, this.currentImage.naturalWidth - w));
        let newY1 = Math.max(0, Math.min(this.initialBoxState.y1 + dy, this.currentImage.naturalHeight - h));

        box.x1 = newX1;
        box.y1 = newY1;
        box.x2 = newX1 + w;
        box.y2 = newY1 + h;

        this.dom.hudCoords.textContent = `x: ${newX1}, y: ${newY1}`;
        this.redrawCanvas();
        this.updateStitchedPreview();
        return;
      }

      if (this.dragMode === 'resize' && this.selectedLineIndex >= 0) {
        const box = this.lines[this.selectedLineIndex];
        const init = this.initialBoxState;
        const handle = this.activeHandle;

        if (handle.includes('e')) box.x2 = Math.max(init.x1 + 4, Math.min(imgPos.x, this.currentImage.naturalWidth));
        if (handle.includes('s')) box.y2 = Math.max(init.y1 + 4, Math.min(imgPos.y, this.currentImage.naturalHeight));
        if (handle.includes('w')) box.x1 = Math.max(0, Math.min(imgPos.x, init.x2 - 4));
        if (handle.includes('n')) box.y1 = Math.max(0, Math.min(imgPos.y, init.y2 - 4));

        this.dom.hudCoords.textContent = `w: ${box.x2 - box.x1}px, h: ${box.y2 - box.y1}px`;
        this.redrawCanvas();
        this.updateStitchedPreview();
        return;
      }

      // Update cursor when hovering handles or boxes
      this.updateCursor(imgPos.x, imgPos.y);
    });

    window.addEventListener('mouseup', () => {
      if (this.dragMode === 'draw') {
        const x1 = Math.min(this.dragStart.x, this.dragCurrent.x);
        const y1 = Math.min(this.dragStart.y, this.dragCurrent.y);
        const x2 = Math.max(this.dragStart.x, this.dragCurrent.x);
        const y2 = Math.max(this.dragStart.y, this.dragCurrent.y);

        if ((x2 - x1) >= 4 && (y2 - y1) >= 4) {
          const newLine = {
            id: `line_${this.lines.length + 1}`,
            x1: Math.round(x1),
            y1: Math.round(y1),
            x2: Math.round(x2),
            y2: Math.round(y2),
            conf: 1.0
          };
          this.lines.push(newLine);
          this.selectedLineIndex = this.lines.length - 1;
          this.renderLineList();
          this.updateStitchedPreview();
          this.updateEmptyHint();
          this.saveCurrentBubble();
        }
      }

      this.dom.selectionHud.classList.add('hidden');
      this.dragMode = null;
      this.activeHandle = null;
      this.initialBoxState = null;
      vp.style.cursor = this.isSpacePressed ? 'grab' : 'crosshair';
      this.redrawCanvas();
    });
  }

  clientToImageCoords(clientX, clientY) {
    const vp = this.dom.canvasViewport.getBoundingClientRect();
    const xInViewport = clientX - vp.left;
    const yInViewport = clientY - vp.top;

    const imgX = (xInViewport - this.panX) / this.zoom;
    const imgY = (yInViewport - this.panY) / this.zoom;
    return {
      x: Math.max(0, Math.min(Math.round(imgX), this.currentImage.naturalWidth)),
      y: Math.max(0, Math.min(Math.round(imgY), this.currentImage.naturalHeight))
    };
  }

  isPointInsideBox(box, x, y) {
    const x1 = Math.min(box.x1, box.x2);
    const x2 = Math.max(box.x1, box.x2);
    const y1 = Math.min(box.y1, box.y2);
    const y2 = Math.max(box.y1, box.y2);
    return x >= x1 && x <= x2 && y >= y1 && y <= y2;
  }

  getHitHandle(box, x, y) {
    const handles = this.getHandleCoordinates(
      Math.min(box.x1, box.x2),
      Math.min(box.y1, box.y2),
      Math.abs(box.x2 - box.x1),
      Math.abs(box.y2 - box.y1)
    );
    const hitRadius = 8 / this.zoom;

    for (const hKey in handles) {
      const pt = handles[hKey];
      if (Math.abs(x - pt.x) <= hitRadius && Math.abs(y - pt.y) <= hitRadius) {
        return hKey;
      }
    }
    return null;
  }

  updateCursor(x, y) {
    const vp = this.dom.canvasViewport;
    if (this.isSpacePressed) {
      vp.style.cursor = 'grab';
      return;
    }

    if (this.selectedLineIndex >= 0) {
      const box = this.lines[this.selectedLineIndex];
      const handle = this.getHitHandle(box, x, y);
      if (handle) {
        const cursorMap = {
          nw: 'nwse-resize', se: 'nwse-resize',
          ne: 'nesw-resize', sw: 'nesw-resize',
          n: 'ns-resize', s: 'ns-resize',
          e: 'ew-resize', w: 'ew-resize'
        };
        vp.style.cursor = cursorMap[handle] || 'crosshair';
        return;
      }
    }

    for (let i = 0; i < this.lines.length; i++) {
      if (this.isPointInsideBox(this.lines[i], x, y)) {
        vp.style.cursor = 'move';
        return;
      }
    }

    vp.style.cursor = 'crosshair';
  }

  initEventListeners() {
    this.initCanvasInteractions();

    // Top buttons
    this.dom.btnAutoAnnotate.addEventListener('click', () => this.runAutoAnnotate());
    this.dom.btnPrevBubble.addEventListener('click', () => this.prevBubble());
    this.dom.btnNextBubble.addEventListener('click', () => this.nextBubble());
    this.dom.btnMarkValidated.addEventListener('click', () => this.markValidated());
    this.dom.btnMarkEmpty.addEventListener('click', () => this.markEmpty());
    this.dom.btnUndo.addEventListener('click', () => this.undo());
    this.dom.btnRedo.addEventListener('click', () => this.redo());

    // Zoom buttons
    this.dom.btnZoomIn.addEventListener('click', () => {
      this.zoom = Math.min(15.0, this.zoom * 1.25);
      this.applyTransform();
    });
    this.dom.btnZoomOut.addEventListener('click', () => {
      this.zoom = Math.max(0.2, this.zoom / 1.25);
      this.applyTransform();
    });
    this.dom.btnZoomReset.addEventListener('click', () => {
      this.zoom = 1.0;
      this.applyTransform();
    });
    this.dom.btnZoomFit.addEventListener('click', () => this.fitZoom());

    // Line tool buttons
    this.dom.btnSortReadingOrder.addEventListener('click', () => {
      this.recordUndoState();
      this.lines = this.sortBoxesTopToBottom(this.lines);
      this.redrawCanvas();
      this.renderLineList();
      this.updateStitchedPreview();
      this.saveCurrentBubble();
      this.showToast('Lignes triées de haut en bas', '↕️');
    });

    this.dom.btnSplitSelectedLine.addEventListener('click', () => this.splitSelectedLine());
    this.dom.btnMergeSelectedLines.addEventListener('click', () => this.mergeLines());
    this.dom.btnClearAllLines.addEventListener('click', () => this.clearAllLines());

    // Filter tabs
    this.dom.filterTabs.forEach(tab => {
      tab.addEventListener('click', () => {
        this.dom.filterTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        this.filter = tab.dataset.filter;
        this.page = 1;
        this.loadBubbles();
      });
    });

    // Search
    let searchTimeout;
    this.dom.searchInput.addEventListener('input', (e) => {
      clearTimeout(searchTimeout);
      const val = e.target.value.trim();
      this.dom.btnClearSearch.classList.toggle('hidden', val.length === 0);
      searchTimeout = setTimeout(() => {
        this.searchQuery = val;
        this.page = 1;
        this.loadBubbles();
      }, 250);
    });

    this.dom.btnClearSearch.addEventListener('click', () => {
      this.dom.searchInput.value = '';
      this.dom.btnClearSearch.classList.add('hidden');
      this.searchQuery = '';
      this.page = 1;
      this.loadBubbles();
    });

    // Pagination
    this.dom.btnPrevListPage.addEventListener('click', () => {
      if (this.page > 1) {
        this.page--;
        this.loadBubbles();
      }
    });
    this.dom.btnNextListPage.addEventListener('click', () => {
      this.page++;
      this.loadBubbles();
    });

    // Modals
    this.initModal(this.dom.btnOpenAiSettings, this.dom.modalAiSettings);
    this.initModal(this.dom.btnOpenExportModal, this.dom.modalExport);
    this.initModal(this.dom.btnOpenFolderModal, this.dom.modalFolder);
    this.initModal(this.dom.btnHelp, this.dom.modalHelp);

    // AI Settings inputs
    this.dom.settingConf.addEventListener('input', (e) => {
      this.aiSettings.conf = parseFloat(e.target.value);
      this.dom.lblConfVal.textContent = this.aiSettings.conf.toFixed(2);
    });
    this.dom.settingIou.addEventListener('input', (e) => {
      this.aiSettings.iou = parseFloat(e.target.value);
      this.dom.lblIouVal.textContent = this.aiSettings.iou.toFixed(2);
    });
    this.dom.settingPad.addEventListener('input', (e) => {
      this.aiSettings.pad = parseInt(e.target.value);
      this.dom.lblPadVal.textContent = `${this.aiSettings.pad} px`;
    });
    this.dom.settingRetryLowConf.addEventListener('change', (e) => {
      this.aiSettings.retryLowConf = e.target.checked;
    });

    // Export confirmation
    this.dom.btnConfirmExport.addEventListener('click', async () => {
      const outDir = this.dom.exportOutputDir.value.trim();
      const onlyVal = this.dom.exportOnlyValidated.checked;

      this.dom.btnConfirmExport.disabled = true;
      this.dom.btnConfirmExport.textContent = 'Exportation en cours...';

      try {
        const res = await fetch('/api/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            output_dir: outDir,
            only_validated: onlyVal
          })
        });
        const d = await res.json();
        this.dom.modalExport.classList.add('hidden');
        this.showToast(`Export YOLO terminé : ${d.total_samples} bulles, ${d.total_lines} lignes !`, '🚀');
      } catch (err) {
        this.showToast('Erreur export: ' + err.message, '⚠️');
      } finally {
        this.dom.btnConfirmExport.disabled = false;
        this.dom.btnConfirmExport.textContent = 'Lancer l\'exportation';
      }
    });

    // Load folder confirmation
    this.dom.btnConfirmLoadFolder.addEventListener('click', async () => {
      const path = this.dom.inputFolderDir.value.trim();
      if (!path) return;
      try {
        const res = await fetch('/api/load_folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folder: path })
        });
        const d = await res.json();
        this.dom.modalFolder.classList.add('hidden');
        this.page = 1;
        this.loadBubbles();
        this.showToast(`Dossier chargé (${d.total} bulles trouvées)`, '📁');
      } catch (err) {
        this.showToast('Erreur chargement: ' + err.message, '⚠️');
      }
    });

    // Global Keyboard Shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target.matches('input, textarea, select')) return;

      if (e.code === 'Space') {
        this.isSpacePressed = true;
        this.dom.canvasViewport.style.cursor = 'grab';
      }

      if (e.code === 'KeyA') {
        e.preventDefault();
        this.runAutoAnnotate();
      } else if (e.code === 'KeyD' || e.code === 'ArrowRight') {
        e.preventDefault();
        this.nextBubble();
      } else if (e.code === 'KeyQ' || e.code === 'ArrowLeft') {
        e.preventDefault();
        this.prevBubble();
      } else if (e.code === 'KeyV') {
        e.preventDefault();
        this.markValidated();
      } else if (e.code === 'KeyX') {
        e.preventDefault();
        this.markEmpty();
      } else if (e.code === 'Delete' || e.code === 'Backspace') {
        if (this.selectedLineIndex >= 0) {
          e.preventDefault();
          this.deleteLine(this.selectedLineIndex);
        }
      } else if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      } else if (e.code === 'KeyY' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.redo();
      } else if (e.code === 'KeyS' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.saveCurrentBubble();
        this.showToast('Annotations sauvegardées', '💾');
      } else if (e.code === 'KeyS') {
        e.preventDefault();
        this.splitSelectedLine();
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        this.mergeLines();
      } else if (e.code === 'KeyT') {
        e.preventDefault();
        this.recordUndoState();
        this.lines = this.sortBoxesTopToBottom(this.lines);
        this.redrawCanvas();
        this.renderLineList();
        this.updateStitchedPreview();
        this.saveCurrentBubble();
        this.showToast('Lignes triées haut → bas', '↕️');
      } else if (e.code === 'KeyF') {
        e.preventDefault();
        this.fitZoom();
      } else if (e.code === 'KeyC') {
        e.preventDefault();
        this.clearAllLines();
      } else if (e.key === '?') {
        this.dom.modalHelp.classList.remove('hidden');
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.isSpacePressed = false;
        this.dom.canvasViewport.style.cursor = 'crosshair';
      }
    });
  }

  initModal(openBtn, modalEl) {
    if (!openBtn || !modalEl) return;
    openBtn.addEventListener('click', () => modalEl.classList.remove('hidden'));
    modalEl.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => modalEl.classList.add('hidden'));
    });
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) modalEl.classList.add('hidden');
    });
  }

  showToast(message, icon = '✨') {
    this.dom.toastMsg.textContent = message;
    this.dom.toastIcon.textContent = icon;
    this.dom.toast.classList.remove('hidden');

    clearTimeout(this.toastTimeout);
    this.toastTimeout = setTimeout(() => {
      this.dom.toast.classList.add('hidden');
    }, 2800);
  }
}

// Start application when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  window.app = new BubbleAnnotatorApp();
});

