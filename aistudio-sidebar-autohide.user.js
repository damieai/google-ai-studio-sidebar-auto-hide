// ==UserScript==
// @name         AI Studio 侧边栏自动隐藏 / Sidebar Auto-Hide
// @namespace    https://github.com/yourname/aistudio-sidebar-autohide
// @version      7.2.0
// @description  隐藏 Google AI Studio 左右侧边栏；左栏隐藏后顶部原生菜单按钮（Open navigation menu）仍可来回展开/收起，原生按钮消失时自动在原位补一个备用按钮。自动锁定 Thinking=High、Grounding、URL context，并自动在 System instructions 里选中指定模板（默认 search）后关闭面板。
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
  // 顶部汉堡按钮：AI Studio 改版后 aria-label 从 "Toggle navigation menu" 变成了 "Open navigation menu"，
  // 用「包含 navigation menu」兼容 Open / Close / Toggle 各种写法。
  const NAV_TOGGLE = 'button[aria-label*="navigation menu" i]';
  const SI_CARD    = 'button.system-instructions-card, button[aria-label="System instructions"]';
  const SI_PANEL   = 'ms-system-instructions';

  const STORE_KEY = 'aish_settings';
  const DEFAULTS = {
    left: 'hide', right: 'hide',
    leftSel: '', rightSel: '',
    lockThinkingHigh: true, lockGrounding: true, lockUrlContext: true,
    lockSystemInstruction: true, siTemplate: 'search',
    launcher: null, panelOpen: false,
  };

  const store = {
    get(d) { try { if (typeof GM_getValue === 'function') { const v = GM_getValue(STORE_KEY); return v ? Object.assign({}, d, v) : Object.assign({}, d); } const r = localStorage.getItem(STORE_KEY); return r ? Object.assign({}, d, JSON.parse(r)) : Object.assign({}, d); } catch (e) { return Object.assign({}, d); } },
    set(o) { try { if (typeof GM_setValue === 'function') GM_setValue(STORE_KEY, o); else localStorage.setItem(STORE_KEY, JSON.stringify(o)); } catch (e) {} },
  };
  const settings = store.get(DEFAULTS);
  if (settings.left === 'auto') settings.left = 'hide';
  if (settings.right === 'auto') settings.right = 'hide';
  const save = () => store.set(settings);

  const resolved = { left: null, right: null };
  let leftUserShow = false;

  const setStyle = (el, o) => { for (const k in o) el.style.setProperty(k, o[k], 'important'); };
  const CTRL_PROPS = ['display', 'position', 'top', 'bottom', 'left', 'right', 'width', 'height', 'z-index', 'transition', 'transform', 'box-shadow'];
  const clearStyle = (el) => CTRL_PROPS.forEach((p) => el.style.removeProperty(p));
  // 左栏「抽屉」内层 .nav-content 的强制样式（折叠态下它是 width:0 / translateX(-100%)，必须自己摆出来）
  const NAV_INNER_PROPS = ['display', 'position', 'top', 'bottom', 'left', 'width', 'min-width', 'padding-left', 'padding-right', 'transform', 'z-index', 'box-shadow', 'overflow-y', 'visibility', 'opacity', 'background-color'];
  const clearInner = (el) => el && NAV_INNER_PROPS.forEach((p) => el.style.removeProperty(p));
  const navInner = (host) => host.querySelector('.nav-content') || host.firstElementChild;
  // 原生汉堡按钮（排除侧栏内部自带的同名按钮）
  const nativeToggle = () => [...document.querySelectorAll(NAV_TOGGLE)].find((b) => !b.closest('ms-navbar-v2, ms-navbar-v, ms-navbar') && b.getAttribute('data-aish') !== 'proxy') || null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 归一化文本：AI Studio 的选项里含不间断空格(\u00a0)
  const norm = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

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
        if (norm(h.textContent) === norm(titleText)) {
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
        for (const o of opts) { if (norm(o.textContent) === 'high') { o.click(); done = true; break; } }
        if (!done) for (const o of opts) { if (/high/i.test(o.textContent)) { o.click(); break; } }
        setTimeout(() => { thinkBusy = false; }, 500);
      }, 220);
    }
    return 'pending';
  }

  /* ===== System instructions：选中指定模板后关闭面板 ===== */
  let siDone = false, siBusy = false, siNote = '未开始';

  const siCard = () => [...document.querySelectorAll(SI_CARD)].find((b) => !b.closest('mat-dialog-container')) || document.querySelector(SI_CARD);
  const siPanel = () => document.querySelector(SI_PANEL);
  function siCurrentTemplate() {
    const p = siPanel(); if (!p) return null;
    const sel = p.querySelector('mat-select');
    const v = sel && sel.querySelector('.mat-mdc-select-min-line, .mat-mdc-select-value-text');
    return v ? norm(v.textContent) : null;
  }

  // 面板其实是个 mat-dialog，关闭要用它自己的关闭按钮 / Esc / backdrop，
  // 点外面那张 card 是打开用的，关不掉对话框。
  function siCloseButton() {
    const dlg = document.querySelector('mat-dialog-container');
    if (!dlg) return null;
    const byLabel = dlg.querySelector('button[aria-label="关闭面板"], button[aria-label="Close panel"], button[aria-label*="关闭"], button[aria-label*="Close" i]');
    if (byLabel) return byLabel;
    // 兜底：图标文字为 close 的按钮
    return [...dlg.querySelectorAll('button')].find((b) => norm(b.textContent) === 'close') || null;
  }

  async function siClosePanel() {
    for (let i = 0; i < 4 && siPanel(); i++) {
      const btn = siCloseButton();
      if (btn) { btn.click(); }
      else {
        // Esc 关闭 mat-dialog
        const dlg = document.querySelector('mat-dialog-container') || document;
        const opt = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
        dlg.dispatchEvent(new KeyboardEvent('keydown', opt));
        document.dispatchEvent(new KeyboardEvent('keydown', opt));
        await sleep(200);
        if (siPanel()) { const bd = document.querySelector('.cdk-overlay-backdrop-showing'); if (bd) bd.click(); }
      }
      await sleep(320);
    }
    return !siPanel();
  }

  async function applySystemInstruction() {
    if (siBusy || siDone || !settings.lockSystemInstruction) return;
    const target = norm(settings.siTemplate);
    if (!target) { siDone = true; siNote = '未设置模板名'; return; }
    const card = siCard();
    if (!card) { siNote = '等待 System instructions 按钮出现'; return; }  // 下次 tick 再试

    siBusy = true;
    try {
      // 1) 打开面板
      if (!siPanel()) { card.click(); await sleep(420); }
      if (!siPanel()) { siNote = '❌ 打不开面板'; siDone = true; return; }

      // 2) 已经是目标模板 → 直接关掉
      if (siCurrentTemplate() === target) { const ok = await siClosePanel(); siNote = '✅ 已是「' + settings.siTemplate + '」' + (ok ? '，面板已关闭' : '，⚠️面板未关闭'); siDone = true; return; }

      // 3) 展开模板下拉
      const sel = siPanel().querySelector('mat-select');
      if (!sel) { await siClosePanel(); siNote = '❌ 找不到模板下拉'; siDone = true; return; }
      sel.click();
      await sleep(380);

      // 4) 选中目标项
      const opts = [...document.querySelectorAll('.cdk-overlay-pane mat-option, mat-option')];
      let opt = opts.find((o) => norm(o.textContent) === target);
      if (!opt) opt = opts.find((o) => norm(o.textContent).includes(target) && !norm(o.textContent).includes('create new'));
      if (opt) {
        opt.click();
        await sleep(500);
        siNote = '✅ 已选中「' + settings.siTemplate + '」';
      } else {
        // 没找到就关掉下拉，别把界面卡在展开状态
        const bd = document.querySelector('.cdk-overlay-backdrop-showing');
        if (bd) bd.click(); else document.body.click();
        await sleep(250);
        siNote = '❌ 下拉里没有「' + settings.siTemplate + '」：' + opts.map((o) => o.textContent.trim()).join(' / ').slice(0, 80);
      }

      // 5) 关闭面板
      const closed = await siClosePanel();
      if (!closed) siNote += '（⚠️ 面板未能关闭）';
      else if (siNote.startsWith('✅')) siNote += '，面板已关闭';
      siDone = true;
    } catch (e) {
      console.error('[AI Studio] 系统指令设置出错', e);
      siNote = '❌ 出错，见 Console';
      siDone = true;
    } finally {
      siBusy = false;
    }
  }

  // 锁定期间是否需要右栏可见（下拉/面板都需要真实交互）
  function lockNeedsUI() {
    if (settings.lockSystemInstruction && !siDone) return true;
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
      const inner = navInner(el);
      if (settings.left !== 'hide') {            // 「显示」：完全交还给页面原生逻辑
        clearStyle(el); clearInner(inner);
      } else if (!leftUserShow) {                // 隐藏：只藏外壳，不动 Angular 的折叠状态 → 原生按钮一直在
        clearInner(inner); setStyle(el, { display: 'none' });
      } else {                                   // 用户点了汉堡：把抽屉以浮层形式强制摆出来
        clearStyle(el);
        if (inner) setStyle(inner, {
          // top 留出 60px：抽屉打开后左上角的汉堡按钮不被盖住，仍可再点一次收起
          display: 'flex', position: 'fixed', top: '60px', bottom: '0', left: '0',
          width: '240px', 'min-width': '240px', 'padding-left': '8px', 'padding-right': '8px',
          transform: 'none', visibility: 'visible', opacity: '1', 'z-index': '1000',
          'overflow-y': 'auto', 'box-shadow': '0 8px 32px rgba(0,0,0,.28)',
          'background-color': 'var(--color-v3-surface-container, #fff)',
        });
      }
      return;
    }
    let mode = settings.right;
    if (lockNeedsUI()) mode = 'show';
    if (mode === 'hide') setStyle(el, { display: 'none' });
    else clearStyle(el);
  }

  function tick() {
    const nL = resolveSide('left'), nR = resolveSide('right');
    if (nL) resolved.left = nL;
    if (nR) resolved.right = nR;
    // 切换对话后全部重新执行
    if (location.pathname !== lockPath) {
      if (rightLocked || siDone) { rightLocked = false; lockStart = 0; siDone = false; siNote = '未开始'; }
      lockPath = location.pathname;
    }
    if (lockingActive()) ensureLock();
    if (settings.lockSystemInstruction && !siDone) applySystemInstruction();
    applyOne('left');
    applyOne('right');
    updateProxy();
    updatePanelUI();
  }

  /* ===== 接管顶部菜单按钮 ===== */
  // 要点：隐藏模式下拦截点击，不让它到达 Angular。这样页面原生的「侧栏已折叠」状态永远不变，
  // 汉堡按钮（受 *ngIf 控制，只在折叠态渲染）就不会因为状态被翻转而消失；展开/收起由脚本自己的浮层负责。
  const toggleLeft = (v) => { leftUserShow = typeof v === 'boolean' ? v : !leftUserShow; applyOne('left'); };
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const btn = t.closest(NAV_TOGGLE);
    if (btn && settings.left === 'hide' && btn.getAttribute('data-aish') !== 'proxy') {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleLeft();
      return;
    }
    // 在抽屉里点了链接（新建对话/历史记录）后自动收起
    if (leftUserShow && settings.left === 'hide' && t.closest('a[href]') && resolved.left && t.closest(resolved.left)) {
      setTimeout(() => toggleLeft(false), 150);
    }
  }, true);
  // 点抽屉外部 → 收起（忽略悬浮球、CDK 弹层、汉堡按钮本身）
  document.addEventListener('pointerdown', (e) => {
    if (!leftUserShow || settings.left !== 'hide') return;
    const p = e.composedPath();
    const host = resolved.left && document.querySelector(resolved.left);
    if (host && p.includes(host)) return;
    if (p.includes(proxyBtn) || p.includes(ui)) return;
    if (p.some((n) => n.matches && (n.matches(NAV_TOGGLE) || n.matches('.cdk-overlay-container')))) return;
    toggleLeft(false);
  }, true);

  /* ===== 备用汉堡按钮：原生按钮不在时（页面刚加载 / 原生状态是展开 / 没有 ms-header 的页面）在原位补一个 ===== */
  const proxyBtn = document.createElement('button');
  proxyBtn.type = 'button';
  proxyBtn.title = '展开/收起侧栏';
  proxyBtn.setAttribute('aria-label', '展开/收起侧栏（脚本）');
  proxyBtn.setAttribute('data-aish', 'proxy');
  (() => {
    const s = svgEl2('svg', { viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round' });
    [7, 12, 17].forEach((y) => s.appendChild(svgEl2('line', { x1: '4', y1: String(y), x2: '20', y2: String(y) })));
    proxyBtn.appendChild(s);
    function svgEl2(tag, attrs) { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }
  })();
  setStyle(proxyBtn, {
    position: 'fixed', top: '10px', left: '12px', width: '44px', height: '44px', 'z-index': '1001',
    display: 'none', 'align-items': 'center', 'justify-content': 'center', 'border-radius': '14px', cursor: 'pointer',
    border: '1px solid rgba(128,128,128,.35)', background: 'var(--color-v3-surface, #fff)', color: 'var(--color-v3-on-surface, #1f1f1f)', padding: '0',
  });
  proxyBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggleLeft(); });
  document.body.appendChild(proxyBtn);
  let proxyMissSince = 0;
  function updateProxy() {
    const miss = settings.left === 'hide' && !nativeToggle();
    if (!miss) proxyMissSince = 0;
    else if (!proxyMissSince) proxyMissSince = Date.now();
    // 缺失超过 1.5 秒才显示，避免页面加载/路由切换时闪一下
    const show = miss && Date.now() - proxyMissSince > 1500;
    proxyBtn.style.setProperty('display', show ? 'flex' : 'none', 'important');
  }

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
  setStyle(panel, { position: 'fixed', width: '250px', padding: '14px', background: '#1b1b29', color: '#e6e6f0', border: '1px solid rgba(255,255,255,.12)', 'border-radius': '14px', 'box-shadow': '0 12px 40px rgba(0,0,0,.5)', display: 'none', 'font-family': FONT, 'box-sizing': 'border-box' });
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
        if (side === 'left') leftUserShow = false;
        save(); tick();
      });
      seg.appendChild(b);
    });
    row.appendChild(seg);
    panel.appendChild(row);
  }
  makeRow('left', '左侧栏（对话/历史）');
  makeRow('right', '右侧栏（模型/设置）');

  const lockBox = document.createElement('div');
  setStyle(lockBox, { 'margin-top': '4px', padding: '10px', background: '#11111b', 'border-radius': '9px' });
  const lockTitle = document.createElement('div');
  lockTitle.textContent = '每次对话自动锁定：';
  setStyle(lockTitle, { 'font-size': '11px', color: '#a9a9c0', 'margin-bottom': '8px' });
  lockBox.appendChild(lockTitle);
  function makeCheck(key, label) {
    const wrap = document.createElement('label');
    setStyle(wrap, { display: 'flex', 'align-items': 'center', gap: '8px', 'font-size': '12px', color: '#d6d6e6', cursor: 'pointer', 'margin-bottom': '6px' });
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!settings[key];
    setStyle(cb, { width: '15px', height: '15px', 'accent-color': '#4452d6', cursor: 'pointer' });
    cb.addEventListener('change', () => {
      settings[key] = cb.checked;
      rightLocked = false; lockStart = 0;
      if (key === 'lockSystemInstruction') { siDone = false; siNote = '未开始'; }
      save(); tick();
    });
    const sp = document.createElement('span'); sp.textContent = label;
    wrap.appendChild(cb); wrap.appendChild(sp); lockBox.appendChild(wrap);
    return sp;
  }
  makeCheck('lockThinkingHigh', 'Thinking level = High');
  makeCheck('lockGrounding', 'Grounding with Google Search');
  makeCheck('lockUrlContext', 'URL context');
  const siLabel = makeCheck('lockSystemInstruction', '系统指令 = ' + settings.siTemplate);

  const siStatus = document.createElement('div');
  setStyle(siStatus, { 'font-size': '10.5px', color: '#6f6f88', 'margin-top': '2px', 'line-height': '1.5', 'word-break': 'break-all' });
  lockBox.appendChild(siStatus);
  panel.appendChild(lockBox);

  const hint = document.createElement('div');
  hint.textContent = '左栏隐藏后，点左上角菜单按钮可随时展开/收起（原生按钮不在时会在原位补一个备用按钮）。悬浮球可拖动。';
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
    if (siLabel) siLabel.textContent = '系统指令 = ' + settings.siTemplate;
    if (siStatus) siStatus.textContent = settings.lockSystemInstruction ? ('　' + siNote) : '';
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
    const pw = 250, ph = 380, gap = 10;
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
    GM_registerMenuCommand('设置系统指令模板名称', () => {
      const v = prompt('要自动选中的系统指令模板名称（需与下拉里的名字一致）:', settings.siTemplate);
      if (v !== null) { settings.siTemplate = v.trim(); siDone = false; siNote = '未开始'; save(); tick(); }
    });
    GM_registerMenuCommand('立即重新应用右栏设置', () => { rightLocked = false; lockStart = 0; siDone = false; siNote = '未开始'; tick(); });
    GM_registerMenuCommand('诊断', () => {
      const g = findToggle(['Grounding with Google Search'], 'Grounding with Google Search');
      const u = findToggle(['Browse the url context', 'URL context'], 'URL context');
      const opts = [...document.querySelectorAll(SI_PANEL + ' mat-select')].length;
      alert([
        `左 = ${resolved.left || '未找到'}`,
        `右 = ${resolved.right || '未找到'}`,
        `顶部原生菜单按钮: ${nativeToggle() ? '找到（' + nativeToggle().getAttribute('aria-label') + '）' : '未找到（已启用备用按钮）'}`,
        `左栏原生状态: ${(() => { const h = resolved.left && document.querySelector(resolved.left); const n = h && navInner(h); return n ? (n.classList.contains('collapsed') ? '折叠' : '展开') : '未知'; })()}`,
        `脚本抽屉: ${leftUserShow ? '已展开' : '已收起'}`,
        `Thinking: ${thinkingSelect() ? (thinkingIsHigh() ? 'High' : '非High') : '未找到'}`,
        `Grounding: ${g ? (g.getAttribute('aria-checked') === 'true' ? '已开' : '关') : '未找到'}`,
        `URL context: ${u ? (u.getAttribute('aria-checked') === 'true' ? '已开' : '关') : '未找到'}`,
        `System instructions 按钮: ${siCard() ? '找到' : '未找到'}`,
        `SI 面板当前: ${siPanel() ? '打开（下拉 ' + opts + ' 个）' : '关闭'}`,
        `SI 关闭按钮: ${siCloseButton() ? '找到' : '未找到（将用 Esc/backdrop）'}`,
        `SI 目标模板: ${settings.siTemplate}`,
        `SI 状态: ${siNote}`,
        `右栏锁定: ${rightLocked ? '已完成' : '处理中/未启用'}`,
      ].join('\n'));
    });
    GM_registerMenuCommand('设置左侧栏选择器（覆盖）', () => { const v = prompt('左侧栏 CSS 选择器（留空=自动）:', settings.leftSel || resolved.left || ''); if (v !== null) { settings.leftSel = v.trim(); resolved.left = null; save(); tick(); } });
    GM_registerMenuCommand('设置右侧栏选择器（覆盖）', () => { const v = prompt('右侧栏 CSS 选择器（留空=自动）:', settings.rightSel || resolved.right || ''); if (v !== null) { settings.rightSel = v.trim(); resolved.right = null; save(); tick(); } });
    GM_registerMenuCommand('重置悬浮球位置', () => { settings.launcher = null; placeLauncher(); save(); });
    GM_registerMenuCommand('恢复默认设置', () => { Object.assign(settings, DEFAULTS, { launcher: null }); resolved.left = resolved.right = null; leftUserShow = false; rightLocked = false; lockStart = 0; siDone = false; siNote = '未开始'; placeLauncher(); tick(); save(); });
  }

  /* ===== 启动 ===== */
  placeLauncher();
  lockPath = location.pathname;
  tick();
  if (settings.panelOpen) { panel.style.setProperty('display', 'block', 'important'); placePanel(); updatePanelUI(); }
  let reTimer = null;
  new MutationObserver(() => { clearTimeout(reTimer); reTimer = setTimeout(tick, 120); }).observe(document.body, { childList: true, subtree: true });
  setInterval(tick, 700);
})();
