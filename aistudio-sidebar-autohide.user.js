// ==UserScript==
// @name         AI Studio 侧边栏自动隐藏 / Sidebar Auto-Hide
// @namespace    https://github.com/yourname/aistudio-sidebar-autohide
// @version      6.0.0
// @description  隐藏 Google AI Studio 左右侧边栏。左栏隐藏后，顶部“Toggle navigation menu”按钮仍可随时点击来回展开/收起。右栏隐藏前锁定 Thinking=High、Grounding、URL context。行内样式实现，规避 Trusted Types / CSP。
// @author       you
// @match        https://aistudio.google.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const CANDIDATES = {
    left:  ['ms-navbar-v2', 'ms-navbar-v', 'ms-navbar', 'ms-side-navigation'],
    right: ['ms-right-side-panel', 'ms-run-settings', 'ms-sliding-right-panel'],
  };
  const NAV_TOGGLE = 'button[aria-label="Toggle navigation menu"]';

  const STORE_KEY = 'aish_settings';
  const DEFAULTS = {
    left: 'hide', right: 'hide',                 // 仅 'show' | 'hide'
    leftSel: '', rightSel: '',
    lockThinkingHigh: true, lockGrounding: true, lockUrlContext: true,
    launcher: null, panelOpen: false,
  };

  const store = {
    get(d) { try { if (typeof GM_getValue === 'function') { const v = GM_getValue(STORE_KEY); return v ? Object.assign({}, d, v) : Object.assign({}, d); } const r = localStorage.getItem(STORE_KEY); return r ? Object.assign({}, d, JSON.parse(r)) : Object.assign({}, d); } catch (e) { return Object.assign({}, d); } },
    set(o) { try { if (typeof GM_setValue === 'function') GM_setValue(STORE_KEY, o); else localStorage.setItem(STORE_KEY, JSON.stringify(o)); } catch (e) {} },
  };
  const settings = store.get(DEFAULTS);
  // 旧版本可能存了 'auto'，迁移为 'hide'
  if (settings.left === 'auto') settings.left = 'hide';
  if (settings.right === 'auto') settings.right = 'hide';
  const save = () => store.set(settings);

  const resolved = { left: null, right: null };
  let leftUserShow = false;   // 隐藏模式下，用户是否通过顶部按钮临时展开了左栏

  const setStyle = (el, obj) => { for (const k in obj) el.style.setProperty(k, obj[k], 'important'); };
  const CTRL_PROPS = ['display', 'position', 'top', 'bottom', 'left', 'right', 'width', 'height', 'z-index', 'transition', 'transform', 'box-shadow'];
  const clearStyle = (el) => CTRL_PROPS.forEach((p) => el.style.removeProperty(p));

  /* ===== 识别侧栏 ===== */
  function detectByGeometry(side) {
    const cs = [...document.querySelectorAll('body *')].filter((e) => {
      if (!e.tagName.startsWith('MS-')) return false;
      const r = e.getBoundingClientRect();
      return r.height > innerHeight * 0.5 && r.width > 40 && r.width < 560;
    });
    if (!cs.length) return null;
    cs.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const el = side === 'left' ? cs[0] : cs[cs.length - 1];
    const r = el.getBoundingClientRect();
    if (side === 'left' && r.left > 220) return null;
    if (side === 'right' && r.right < innerWidth - 220) return null;
    return el.tagName.toLowerCase();
  }
  function resolveSide(side) {
    const ov = side === 'left' ? settings.leftSel : settings.rightSel;
    if (ov && document.querySelector(ov)) return ov;
    for (const sel of CANDIDATES[side]) if (document.querySelector(sel)) return sel;
    return detectByGeometry(side);
  }

  /* ===== 右栏设置锁定 ===== */
  let rightLocked = false, lockStart = 0, lockPath = '';
  const lockingActive = () => settings.lockThinkingHigh || settings.lockGrounding || settings.lockUrlContext;

  function findToggle(labels, titleText) {
    for (const l of labels) { const b = document.querySelector(`mat-slide-toggle button[aria-label="${l}"]`); if (b) return b; }
    if (titleText) {
      const titles = [...document.querySelectorAll('.item-description-title, h3')];
      for (const h of titles) {
        if (h.textContent.trim().toLowerCase() === titleText.toLowerCase()) {
          const item = h.closest('.settings-item') || (h.parentElement && h.parentElement.parentElement);
          const b = item && item.querySelector('mat-slide-toggle button');
          if (b) return b;
        }
      }
    }
    return null;
  }
  function toggleStatus(labels, titleText) {
    const b = findToggle(labels, titleText);
    if (!b) return 'absent';
    if (b.getAttribute('aria-checked') === 'true') return 'done';
    b.click();
    return 'pending';
  }
  function thinkingSelect() { return document.querySelector('mat-select[aria-label="Thinking Level"], mat-select[aria-label="Thinking level"]'); }
  function thinkingIsHigh() {
    const sel = thinkingSelect();
    if (!sel) return null;
    const cur = sel.querySelector('.mat-mdc-select-min-line, .mat-mdc-select-value-text, .mat-mdc-select-value');
    return cur ? /high/i.test(cur.textContent) : false;
  }
  let thinkBusy = false;
  function thinkStatus() {
    const h = thinkingIsHigh();
    if (h === null) return 'absent';
    if (h === true) return 'done';
    if (!thinkBusy) {
      thinkBusy = true;
      const sel = thinkingSelect();
      if (sel) sel.click();
      setTimeout(() => {
        const opts = document.querySelectorAll('.cdk-overlay-pane mat-option, .cdk-overlay-pane .mat-mdc-option, mat-option');
        let done = false;
        for (const o of opts) { if (o.textContent.trim().toLowerCase() === 'high') { o.click(); done = true; break; } }
        if (!done) for (const o of opts) { if (/high/i.test(o.textContent)) { o.click(); break; } }
        setTimeout(() => { thinkBusy = false; }, 500);
      }, 220);
    }
    return 'pending';
  }
  function lockNeedsUI() {
    if (rightLocked || !lockingActive()) return false;
    if (settings.lockThinkingHigh && thinkingIsHigh() === false) return true;
    if (settings.lockGrounding) { const b = findToggle(['Grounding with Google Search'], 'Grounding with Google Search'); if (b && b.getAttribute('aria-checked') !== 'true') return true; }
    if (settings.lockUrlContext) { const b = findToggle(['Browse the url context', 'URL context'], 'URL context'); if (b && b.getAttribute('aria-checked') !== 'true') return true; }
    return false;
  }
  function ensureLock() {
    if (rightLocked || !lockingActive()) return;
    if (!lockStart) { lockStart = Date.now(); lockPath = location.pathname; }
    const g = settings.lockGrounding ? toggleStatus(['Grounding with Google Search'], 'Grounding with Google Search') : 'done';
    const u = settings.lockUrlContext ? toggleStatus(['Browse the url context', 'URL context'], 'URL context') : 'done';
    const t = settings.lockThinkingHigh ? thinkStatus() : 'done';
    if ((g === 'done' && u === 'done' && t === 'done') || Date.now() - lockStart > 9000) rightLocked = true;
  }

  /* ===== 应用模式 ===== */
  function applyOne(side) {
    const sel = resolved[side] || (resolved[side] = resolveSide(side));
    if (!sel) return;
    const el = document.querySelector(sel);
    if (!el) return;

    if (side === 'left') {
      // 隐藏模式：若用户用顶部按钮展开了，则显示完整侧栏，否则隐藏
      if (settings.left === 'hide' && !leftUserShow) setStyle(el, { display: 'none' });
      else clearStyle(el);
      return;
    }

    // 右栏
    let mode = settings.right;
    if (lockNeedsUI()) mode = 'show';   // 锁定进行中需要可见时临时显示
    if (mode === 'hide') setStyle(el, { display: 'none' });
    else clearStyle(el);
  }

  function tick() {
    const nL = resolveSide('left'), nR = resolveSide('right');
    if (nL) resolved.left = nL;
    if (nR) resolved.right = nR;
    if (rightLocked && location.pathname !== lockPath) { rightLocked = false; lockStart = 0; }
    if (lockingActive()) ensureLock();
    applyOne('left');
    applyOne('right');
    updatePanelUI();
  }

  /* ===== 接管顶部“Toggle navigation menu”按钮（隐藏模式下，来回切换都有效）===== */
  document.addEventListener('click', (e) => {
    const t = e.target;
    const btn = t && t.closest ? t.closest(NAV_TOGGLE) : null;
    if (!btn) return;
    if (settings.left !== 'hide') return;       // 显示模式：放行，按钮恢复原生功能
    e.preventDefault();
    e.stopImmediatePropagation();               // 拦掉原生折叠，避免展开成细条
    leftUserShow = !leftUserShow;               // 我隐藏 ↔ 我显示完整侧栏
    applyOne('left');
  }, true);                                      // 捕获阶段，先于 Angular 处理

  /* ===== 悬浮 UI ===== */
  const ui = document.createElement('div');
  setStyle(ui, { position: 'fixed', 'z-index': '2147483647', width: '0', height: '0' });
  document.body.appendChild(ui);

  const FONT = "'Google Sans',Roboto,system-ui,-apple-system,sans-serif";
  const launcher = document.createElement('div');
  launcher.title = '侧边栏控制';
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const svg = svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: '#c9d1ff', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', width: '22', height: '22' });
  svg.appendChild(svgEl('rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }));
  svg.appendChild(svgEl('line', { x1: '8', y1: '4', x2: '8', y2: '20' }));
  svg.appendChild(svgEl('line', { x1: '16', y1: '4', x2: '16', y2: '20' }));
  launcher.appendChild(svg);
  setStyle(launcher, { position: 'fixed', width: '44px', height: '44px', 'border-radius': '50%', background: '#1f1f2e', border: '1px solid rgba(255,255,255,.12)', display: 'flex', 'align-items': 'center', 'justify-content': 'center', cursor: 'grab', 'box-shadow': '0 6px 20px rgba(0,0,0,.4)', 'user-select': 'none', 'touch-action': 'none', transition: 'background .2s,transform .15s' });
  launcher.addEventListener('mouseenter', () => { launcher.style.setProperty('background', '#2a2a40', 'important'); launcher.style.setProperty('transform', 'scale(1.06)', 'important'); });
  launcher.addEventListener('mouseleave', () => { launcher.style.setProperty('background', '#1f1f2e', 'important'); launcher.style.setProperty('transform', 'scale(1)', 'important'); });
  ui.appendChild(launcher);

  const panel = document.createElement('div');
  setStyle(panel, { position: 'fixed', width: '244px', padding: '14px', background: '#1b1b29', color: '#e6e6f0', border: '1px solid rgba(255,255,255,.12)', 'border-radius': '14px', 'box-shadow': '0 12px 40px rgba(0,0,0,.5)', display: 'none', 'font-family': FONT, 'box-sizing': 'border-box' });
  ui.appendChild(panel);

  const title = document.createElement('div');
  title.textContent = '侧边栏控制';
  setStyle(title, { 'font-size': '13px', 'font-weight': '600', 'letter-spacing': '.3px', margin: '0 0 12px', color: '#c9d1ff' });
  panel.appendChild(title);

  const tagSpans = {};
  function makeRow(side, labelText) {
    const row = document.createElement('div');
    setStyle(row, { 'margin-bottom': '12px' });
    const lab = document.createElement('div');
    setStyle(lab, { 'font-size': '12px', color: '#a9a9c0', 'margin-bottom': '6px', display: 'flex', 'justify-content': 'space-between', gap: '8px' });
    const t1 = document.createElement('span'); t1.textContent = labelText;
    const t2 = document.createElement('span'); t2.textContent = '?'; setStyle(t2, { color: '#5a5a72', 'font-size': '10px', 'font-family': 'monospace', 'white-space': 'nowrap' });
    tagSpans[side] = t2;
    lab.appendChild(t1); lab.appendChild(t2); row.appendChild(lab);
    const seg = document.createElement('div');
    setStyle(seg, { display: 'flex', background: '#11111b', 'border-radius': '9px', padding: '3px', gap: '2px' });
    [['show', '显示'], ['hide', '隐藏']].forEach(([mode, txt]) => {
      const b = document.createElement('button');
      b.textContent = txt; b.dataset.mode = mode; b.dataset.side = side;
      setStyle(b, { flex: '1', border: '0', background: 'transparent', color: '#b8b8cc', 'font-size': '12px', padding: '7px 0', 'border-radius': '7px', cursor: 'pointer', 'font-family': FONT, transition: 'background .15s,color .15s' });
      b.addEventListener('click', () => {
        settings[side] = mode;
        if (side === 'left') leftUserShow = false;   // 重新进入隐藏时从收起开始
        save(); tick();
      });
      seg.appendChild(b);
    });
    row.appendChild(seg);
    panel.appendChild(row);
    return seg;
  }
  makeRow('left', '左侧栏（对话/历史）');
  makeRow('right', '右侧栏（模型/设置）');

  const lockBox = document.createElement('div');
  setStyle(lockBox, { 'margin-top': '4px', padding: '10px', background: '#11111b', 'border-radius': '9px' });
  const lockTitle = document.createElement('div');
  lockTitle.textContent = '始终锁定（不论右栏模式）：';
  setStyle(lockTitle, { 'font-size': '11px', color: '#a9a9c0', 'margin-bottom': '8px' });
  lockBox.appendChild(lockTitle);
  function makeCheck(key, label) {
    const wrap = document.createElement('label');
    setStyle(wrap, { display: 'flex', 'align-items': 'center', gap: '8px', 'font-size': '12px', color: '#d6d6e6', cursor: 'pointer', 'margin-bottom': '6px' });
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!settings[key];
    setStyle(cb, { width: '15px', height: '15px', 'accent-color': '#4452d6', cursor: 'pointer' });
    cb.addEventListener('change', () => { settings[key] = cb.checked; rightLocked = false; lockStart = 0; save(); tick(); });
    const sp = document.createElement('span'); sp.textContent = label;
    wrap.appendChild(cb); wrap.appendChild(sp); lockBox.appendChild(wrap);
  }
  makeCheck('lockThinkingHigh', 'Thinking level = High');
  makeCheck('lockGrounding', 'Grounding with Google Search');
  makeCheck('lockUrlContext', 'URL context');
  panel.appendChild(lockBox);

  const hint = document.createElement('div');
  hint.textContent = '左栏隐藏后，点顶部菜单按钮可随时展开/收起。悬浮球可拖动。';
  setStyle(hint, { 'font-size': '10.5px', color: '#6f6f88', 'margin-top': '12px', 'line-height': '1.5' });
  panel.appendChild(hint);

  function updatePanelUI() {
    panel.querySelectorAll('button[data-side]').forEach((b) => {
      const active = b.dataset.mode === settings[b.dataset.side];
      b.style.setProperty('background', active ? '#4452d6' : 'transparent', 'important');
      b.style.setProperty('color', active ? '#fff' : '#b8b8cc', 'important');
      b.style.setProperty('font-weight', active ? '600' : '400', 'important');
    });
    if (tagSpans.left)  tagSpans.left.textContent  = resolved.left  || '未找到';
    if (tagSpans.right) tagSpans.right.textContent = resolved.right || '未找到';
  }

  /* ===== 定位 + 拖动 ===== */
  function placeLauncher() {
    let p = settings.launcher || { left: innerWidth - 64, top: innerHeight - 96 };
    p.left = Math.max(8, Math.min(p.left, innerWidth - 52));
    p.top  = Math.max(8, Math.min(p.top,  innerHeight - 52));
    settings.launcher = p;
    launcher.style.left = p.left + 'px'; launcher.style.top = p.top + 'px';
    placePanel();
  }
  function placePanel() {
    const pw = 244, ph = 320, gap = 10;
    let l = settings.launcher.left - pw + 44, t = settings.launcher.top - ph - gap;
    if (l < 8) l = settings.launcher.left;
    if (t < 8) t = settings.launcher.top + 44 + gap;
    panel.style.left = Math.min(l, innerWidth - pw - 8) + 'px';
    panel.style.top = Math.max(8, t) + 'px';
  }
  let dragging = false, moved = false, sx = 0, sy = 0, ox = 0, oy = 0;
  launcher.addEventListener('pointerdown', (e) => { dragging = true; moved = false; sx = e.clientX; sy = e.clientY; ox = settings.launcher.left; oy = settings.launcher.top; launcher.setPointerCapture(e.pointerId); });
  launcher.addEventListener('pointermove', (e) => { if (!dragging) return; const dx = e.clientX - sx, dy = e.clientY - sy; if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true; settings.launcher = { left: ox + dx, top: oy + dy }; placeLauncher(); });
  launcher.addEventListener('pointerup', (e) => { dragging = false; launcher.releasePointerCapture(e.pointerId); if (moved) { save(); return; } togglePanel(); });
  function togglePanel() { const open = panel.style.display === 'none'; panel.style.setProperty('display', open ? 'block' : 'none', 'important'); settings.panelOpen = open; if (open) { placePanel(); updatePanelUI(); } save(); }
  document.addEventListener('pointerdown', (e) => { if (panel.style.display === 'none') return; const p = e.composedPath(); if (!p.includes(panel) && !p.includes(launcher)) { panel.style.setProperty('display', 'none', 'important'); settings.panelOpen = false; save(); } });
  window.addEventListener('resize', placeLauncher);

  /* ===== 菜单 ===== */
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('诊断', () => {
      const g = findToggle(['Grounding with Google Search'], 'Grounding with Google Search');
      const u = findToggle(['Browse the url context', 'URL context'], 'URL context');
      alert([
        `左 = ${resolved.left || '未找到'}`,
        `右 = ${resolved.right || '未找到'}`,
        `顶部菜单按钮: ${document.querySelector(NAV_TOGGLE) ? '找到' : '未找到'}`,
        `Thinking: ${thinkingSelect() ? (thinkingIsHigh() ? 'High' : '非High') : '未找到'}`,
        `Grounding: ${g ? (g.getAttribute('aria-checked') === 'true' ? '已开' : '关') : '未找到'}`,
        `URL context: ${u ? (u.getAttribute('aria-checked') === 'true' ? '已开' : '关') : '未找到'}`,
        `右栏锁定: ${rightLocked ? '已完成' : '处理中/未启用'}`,
      ].join('\n'));
    });
    GM_registerMenuCommand('立即重新锁定右栏设置', () => { rightLocked = false; lockStart = 0; tick(); });
    GM_registerMenuCommand('设置左侧栏选择器（覆盖）', () => { const v = prompt('左侧栏 CSS 选择器（留空=自动）:', settings.leftSel || resolved.left || ''); if (v !== null) { settings.leftSel = v.trim(); resolved.left = null; save(); tick(); } });
    GM_registerMenuCommand('设置右侧栏选择器（覆盖）', () => { const v = prompt('右侧栏 CSS 选择器（留空=自动）:', settings.rightSel || resolved.right || ''); if (v !== null) { settings.rightSel = v.trim(); resolved.right = null; save(); tick(); } });
    GM_registerMenuCommand('重置悬浮球位置', () => { settings.launcher = null; placeLauncher(); save(); });
    GM_registerMenuCommand('恢复默认设置', () => { Object.assign(settings, DEFAULTS, { launcher: null }); resolved.left = resolved.right = null; leftUserShow = false; rightLocked = false; lockStart = 0; placeLauncher(); tick(); save(); });
  }

  /* ===== 启动 ===== */
  placeLauncher();
  tick();
  if (settings.panelOpen) { panel.style.setProperty('display', 'block', 'important'); placePanel(); updatePanelUI(); }
  let reTimer = null;
  new MutationObserver(() => { clearTimeout(reTimer); reTimer = setTimeout(tick, 120); }).observe(document.body, { childList: true, subtree: true });
  setInterval(tick, 700);
})();
