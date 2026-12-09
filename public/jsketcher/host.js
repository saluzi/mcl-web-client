/*
 * mcl-web-client host for the embedded JSketcher component.
 *
 * This file is our integration layer, not part of JSketcher: it renders the
 * unmodified bundle, maps its chrome onto the application theme, redraws the
 * toolbar icons as a consistent line-icon set, adds a CAD grid behind the
 * viewer, and removes the duplicate imperative UI the embedded component
 * creates on mount.
 */
(function () {
  'use strict';

  var language = new URLSearchParams(window.location.search).get('lang') === 'en'
    ? 'en'
    : 'zh';

  var ZH = {
    'Create new sketch': '新建草图',
    'Clone sketch': '克隆草图',
    'Open sketch': '打开草图',
    'Save sketch': '保存草图',
    'Export sketch to other formats': '导出草图',
    'Fit Sketch On Screen': '适应窗口',
    'Pan mode': '平移模式',
    'Sets reference point for commands': '设置参考点',
    'Add a point': '添加点',
    'Add a segment': '添加线段',
    'Multi line': '多段线',
    'Add a circle': '添加圆',
    'Add an arc': '添加圆弧',
    'Add an ellipse': '添加椭圆',
    'Add elliptical arc': '添加椭圆弧',
    'Add a bezier curve': '添加贝塞尔曲线',
    'Creates rectangle': '创建矩形',
    Offset: '偏移',
    'Measure distance between two points': '测量两点距离',
    'Measure horizontal distance between two points': '测量水平距离',
    'Measure vertical distance between two points': '测量竖直距离',
    'Measure circle diameter': '测量圆直径',
    'Measure angle between': '测量夹角',
    'point coincident constraint': '重合约束',
    'vertical constraint': '竖直约束',
    'horizontal constraint': '水平约束',
    'parallel constraint': '平行约束',
    'perpendicular constraint': '垂直约束',
    'distance between point and line': '点到直线距离',
    'distance between two points': '两点距离',
    'equal length or equal radius': '等长 / 等半径',
    'point on line': '点在线上',
    'tangent between different curves': '相切约束',
    'radius of a circle or arc': '圆 / 圆弧半径',
    'point on curve': '点在曲线上',
    'point in middle': '中点',
    symmetry: '对称',
    'angle between': '夹角',
    'angle of a line': '直线角度',
    'locks a point': '锁定点',
    'make a fillet': '圆角',
    'adds mirror generator': '镜像',
    'Export sketch to SVG': '导出 SVG',
    'Export sketch to DXF': '导出 DXF',
    Dimensions: '尺寸',
    Properties: '属性',
    Constraints: '约束',
    Commands: '命令',
  };

  function translate(text) {
    if (language === 'en') return text;
    return ZH[text] || text;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var LABELS = {
    DIMENSIONS: '尺寸',
    PROPERTIES: '属性',
    CONSTRAINTS: '约束',
    Stages: '阶段',
    Generators: '生成器',
    FORMAT: '导出格式',
    'Adding Mode': '添加模式',
    'Dimension Scale': '尺寸比例',
    length: '长度',
    'Label Text': '标签文字',
    'LABEL TEXT': '标签文字',
    'RADIUS LENGTH': '半径长度',
    LENGTH: '长度',
    COMMANDS: '命令',
    Cancel: '取消',
    OK: '确定',
    CANCEL: '取消',
    APPLY: '应用',
    sketch: '草图',
    construction: '构造',
    'AVAILABLE ACTIONS:': '可用操作：',
    'PARTICIPATES IN CONSTRAINTS:': '参与的约束：',
    'Radius Length': '半径长度',
    'Add Label': '添加标签',
    Angle: '角度',
    Vertical: '竖直',
    Horizontal: '水平',
    Length: '长度',
    'Segment Length': '线段长度',
    Tangent: '相切',
    Coincident: '重合',
    Parallel: '平行',
    Perpendicular: '垂直',
    Equal: '相等',
    Concentric: '同心',
    Fix: '固定',
    Diameter: '直径',
    Distance: '距离',
  };

  function maskUrl(markup) {
    var inner = markup
      .replace(/^<svg[^>]*>/, '')
      .replace(/<\/svg>\s*$/, '')
      .replace(/currentColor/g, 'black');
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ' +
      'fill="none" stroke="black" stroke-width="1.7" stroke-linecap="round" ' +
      'stroke-linejoin="round">' + inner + '</svg>';
    return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
  }

  function applyMaskIcon(element, action) {
    var markup = ICONS[action] || ICONS.__default;
    element.style.setProperty('--mcl-icon-image', maskUrl(markup));
    element.setAttribute('data-mcl-icon', action);
  }

  function firstTextNode(element) {
    var walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null, false);
    while (walker.nextNode()) {
      if (walker.currentNode.nodeValue.trim()) return walker.currentNode;
    }
    return null;
  }

  function updateActionTextNodes(element, label) {
    var updated = false;
    var walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null, false);
    while (walker.nextNode()) {
      var node = walker.currentNode;
      if (!node.nodeValue.trim()) continue;
      if (!updated) {
        if (node.nodeValue !== label) node.nodeValue = label;
        updated = true;
      } else if (node.nodeValue !== ' ') {
        node.nodeValue = ' ';
      }
    }
    return updated;
  }

  function localizeLabel(element) {
    var original = element.getAttribute('data-mcl-label');
    if (!original) {
      original = (element.textContent || '').replace(/^\s+|\s+$/g, '');
      element.setAttribute('data-mcl-label', original);
    }
    var label = language === 'en' ? original : (LABELS[original] || original);
    var node = firstTextNode(element);
    if (node && node.nodeValue !== label) node.nodeValue = label;
  }

  function decorateLabels() {
    document.querySelectorAll('#dock .tool-caption .txt').forEach(localizeLabel);
    document.querySelectorAll('#dock .x-ConstraintExplorer-titleBar').forEach(localizeLabel);
    document.querySelectorAll('#dock .x-Field > label').forEach(localizeLabel);
    document.querySelectorAll('.x-Window-title').forEach(localizeLabel);
    document.querySelectorAll('.x-ContextualControls-hr').forEach(localizeLabel);
    document.querySelectorAll('.x-Window .x-ButtonGroup button').forEach(function (button) {
      var original = button.getAttribute('data-mcl-label-text') ||
        (button.textContent || '').trim();
      if (!original) return;
      button.setAttribute('data-mcl-label-text', original);
      var label = language === 'en'
        ? original
        : (LABELS[original] || original);
      updateActionTextNodes(button, label);
    });
    document.querySelectorAll('#dock .x-RadioButtons-radioButton').forEach(function (label) {
      Array.prototype.forEach.call(label.childNodes, function (node) {
        if (node.nodeType !== 3 || !node.textContent.trim()) return;
        if (!node.__mclText) node.__mclText = node.textContent.trim();
        var value = language === 'en'
          ? node.__mclText
          : (LABELS[node.__mclText] || node.__mclText);
        if (node.textContent !== ' ' + value) node.textContent = ' ' + value;
      });
    });
    var dimensions = document.getElementById('dimTextArea');
    if (dimensions) {
      if (!dimensions.dataset.mclPlaceholder) {
        dimensions.dataset.mclPlaceholder = dimensions.placeholder;
      }
      dimensions.placeholder = language === 'en'
        ? dimensions.dataset.mclPlaceholder
        : '例如：A = 50';
    }
  }

  function icon(body) {
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ' +
      'width="18" height="18" fill="none" stroke="currentColor" ' +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" ' +
      'data-mcl-icon-svg="1" aria-hidden="true">' + body + '</svg>'
    );
  }

  var ICONS = {
    'Create new sketch': icon('<path d="M6 3.5h7l4 4V20.5H6z"/><path d="M13 3.5v4h4"/><path d="M12 11v6M9 14h6"/>'),
    'Clone sketch': icon('<rect x="8" y="3.5" width="11" height="14" rx="2"/><path d="M5 7.5H4.5A1.5 1.5 0 0 0 3 9v11.5A1.5 1.5 0 0 0 4.5 22H15a1.5 1.5 0 0 0 1.5-1.5V20"/>'),
    'Open sketch': icon('<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2H20a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 20H4.5A1.5 1.5 0 0 1 3 18.5z"/><path d="M3 10h18"/>'),
    'Save sketch': icon('<path d="M4.5 4h11l4 4v12a1 1 0 0 1-1 1h-14a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M8 4v6h8V4"/><path d="M8 21v-7h8v7"/>'),
    'Export sketch to other formats': icon('<path d="M12 3.5v11"/><path d="m8.5 7 3.5-3.5L15.5 7"/><path d="M5 13.5v6A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-6"/>'),
    'Fit Sketch On Screen': icon('<path d="M4 9.5V4h5.5M20 9.5V4h-5.5M4 14.5V20h5.5M20 14.5V20h-5.5"/>'),
    'Pan mode': icon('<path d="M7 12.5V7a1.5 1.5 0 0 1 3 0v4.5"/><path d="M10 11.5V5.5a1.5 1.5 0 0 1 3 0v6"/><path d="M13 11.5V7a1.5 1.5 0 0 1 3 0v5"/><path d="M16 10.5a1.5 1.5 0 0 1 3 0v4.5a6 6 0 0 1-6 6h-1.2a6 6 0 0 1-4.8-2.4L4.2 15a1.6 1.6 0 0 1 2.5-2l1.8 2"/>'),
    'Sets reference point for commands': icon('<circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="6.5" opacity=".35"/>'),
    'Add a point': icon('<circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3"/>'),
    'Add a segment': icon('<path d="M5 19 19 5"/><circle cx="5" cy="19" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="5" r="1.6" fill="currentColor" stroke="none"/>'),
    'Multi line': icon('<path d="M4 18 9 6l6 6 5-8"/><circle cx="4" cy="18" r="1.3" fill="currentColor" stroke="none"/><circle cx="9" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="20" cy="4" r="1.3" fill="currentColor" stroke="none"/>'),
    'Add a circle': icon('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/>'),
    'Add an arc': icon('<path d="M4 17a8 8 0 0 1 16 0"/><circle cx="12" cy="17" r="1.3" fill="currentColor" stroke="none"/><path d="M4 17h2.5M17.5 17H20"/>'),
    'Add an ellipse': icon('<ellipse cx="12" cy="12" rx="9" ry="5.5"/><path d="M12 6.5v11M3 12h18" opacity=".35"/>'),
    'Add elliptical arc': icon('<path d="M3 15.5a9 5.5 0 0 1 18 0"/><path d="M3 15.5h2M19 15.5h2"/><path d="M4 18h16" opacity=".3"/>'),
    'Add a bezier curve': icon('<path d="M4 18C8 18 7 6 12 6s4 12 8 12"/><circle cx="4" cy="18" r="1.3" fill="currentColor" stroke="none"/><circle cx="20" cy="18" r="1.3" fill="currentColor" stroke="none"/><path d="M12 6v3" opacity=".4"/>'),
    'Creates rectangle': icon('<rect x="4" y="6" width="16" height="12" rx="1"/><circle cx="4" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="20" cy="18" r="1.4" fill="currentColor" stroke="none"/>'),
    Offset: icon('<path d="M5 19V5h14"/><path d="M9 15V9h6" opacity=".75"/><path d="M7 12h2M15 12h2" opacity=".5"/>'),
    'Measure distance between two points': icon('<path d="M5 18 19 6"/><circle cx="5" cy="18" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="6" r="1.5" fill="currentColor" stroke="none"/><path d="M8 15.5h4M12 11.5v4" opacity=".65"/>'),
    'Measure horizontal distance between two points': icon('<path d="M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3"/>'),
    'Measure vertical distance between two points': icon('<path d="M12 4v16M9 7l3-3 3 3M9 17l3 3 3-3"/>'),
    'Measure circle diameter': icon('<circle cx="12" cy="12" r="7"/><path d="M7.5 16.5 16.5 7.5M7.5 13v3.5H11M13 7.5h3.5V11"/>'),
    'Measure angle between': icon('<path d="M5 19h14M5 19 17 7"/><path d="M10 19a5 5 0 0 0 2.6-4.3"/>'),
    'point coincident constraint': icon('<circle cx="9" cy="15" r="3"/><circle cx="15" cy="9" r="3"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>'),
    'vertical constraint': icon('<path d="M12 4v16M8 7l4-3 4 3M8 17l4 3 4-3"/>'),
    'horizontal constraint': icon('<path d="M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3"/>'),
    'parallel constraint': icon('<path d="M7 5 4 19M20 5l-3 14"/>'),
    'perpendicular constraint': icon('<path d="M5 19V5h14"/><path d="M5 15h4v4"/>'),
    'distance between point and line': icon('<path d="M4 18 20 10"/><circle cx="11" cy="7" r="1.6" fill="currentColor" stroke="none"/><path d="M11 8.5v5" stroke-dasharray="2 2"/>'),
    'distance between two points': icon('<path d="M5 17h14M7 15l-2 2 2 2M17 15l2 2-2 2"/><circle cx="5" cy="10" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="10" r="1.4" fill="currentColor" stroke="none"/>'),
    'equal length or equal radius': icon('<path d="M6 5 4 19M19 5l-2 14"/><path d="M7 9h4M13 9h4M7 15h4M13 15h4"/>'),
    'point on line': icon('<path d="M4 18 20 6"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>'),
    'tangent between different curves': icon('<circle cx="12" cy="13" r="6"/><path d="M4 19 20 7"/>'),
    'radius of a circle or arc': icon('<circle cx="12" cy="12" r="8"/><path d="M12 12 18 6"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><path d="M16 6h2v2"/>'),
    'point on curve': icon('<path d="M3 17c5-10 13-10 18 0"/><circle cx="12" cy="9" r="2" fill="currentColor" stroke="none"/>'),
    'point in middle': icon('<path d="M4 12h16"/><circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/><path d="M4 9v6M20 9v6"/>'),
    symmetry: icon('<path d="M12 3v18" stroke-dasharray="3 3"/><path d="M9 7 4 12l5 5M15 7l5 5-5 5"/>'),
    'angle between': icon('<path d="M4 19 12 6l8 13"/><path d="M9 13a5 5 0 0 0 6 0"/>'),
    'angle of a line': icon('<path d="M4 19h16M4 19 14 7"/><path d="M13 19a7 7 0 0 0-1.6-4.4"/>'),
    'locks a point': icon('<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),
    'make a fillet': icon('<path d="M4 20V10a6 6 0 0 1 6-6h10"/><path d="M4 14h4M14 4v4" opacity=".45"/>'),
    'adds mirror generator': icon('<path d="M12 3v18" stroke-dasharray="3 3"/><path d="M9 6 4 12l5 6" fill="currentColor" fill-opacity=".12"/><path d="M15 6l5 6-5 6"/>'),
    'Export sketch to SVG': icon('<path d="M6 3.5h7l4 4V20.5H6z"/><path d="M13 3.5v4h4"/><path d="m9 14 3 3 3-3M12 11v6"/>'),
    'Export sketch to DXF': icon('<path d="M6 3.5h7l4 4V20.5H6z"/><path d="M13 3.5v4h4"/><path d="M9 12h6M9 15h6M9 18h3"/>'),
    __default: icon('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12h8"/>'),
  };

  ICONS['Radius Length'] = ICONS['radius of a circle or arc'];
  ICONS['Add Label'] = icon('<path d="M4 6h16M4 12h10M4 18h7"/><path d="M17 14v6M14 17h6"/>');
  ICONS.Angle = ICONS['angle of a line'];
  ICONS.Vertical = ICONS['vertical constraint'];
  ICONS.Horizontal = ICONS['horizontal constraint'];
  ICONS.Length = ICONS['Measure distance between two points'];
  ICONS.Tangent = ICONS['tangent between different curves'];
  ICONS.Coincident = ICONS['point coincident constraint'];
  ICONS.Parallel = ICONS['parallel constraint'];
  ICONS.Perpendicular = ICONS['perpendicular constraint'];
  ICONS.Equal = ICONS['equal length or equal radius'];
  ICONS.Concentric = icon('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>');
  ICONS.Fix = ICONS['locks a point'];
  ICONS.Diameter = ICONS['Measure circle diameter'];
  ICONS.Distance = ICONS['distance between two points'];

  var STATUS_ICONS = {
    Dimensions: icon('<rect x="3" y="8" width="18" height="8" rx="1.5"/><path d="M7 8v3M11 8v4M15 8v3M19 8v4"/>'),
    Properties: icon('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
    Constraints: icon('<path d="M5 19V5h14"/><path d="M5 15h4v4"/>'),
    Commands: icon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>'),
  };

  // ---------------------------------------------------------------------
  // Light-theme canvas palette remap (JSketcher's canvas assumes a dark shell)
  // ---------------------------------------------------------------------
  var lightPalette = {
    '#ffffff': '#233047',
    '#ffffff88': '#233047aa',
    '#000000': '#233047',
    '#00000088': '#233047aa',
    '#ff0000': '#c2410c',
    '#f1ff3a': '#b45309',
    '#ff961f': '#d97706',
    '#00ff00': '#0f9b78',
    '#bcffc1': '#0f9b78',
    '#9cd4ff': '#4a63f5',
    '#2c44bc': '#4a63f5',
    '#576a85': '#8a97a9',
    '#964b00': '#8a97a9',
    '#888888': '#7b8799',
    '#cfba80': '#8a97a9',
    '#c5bbff': '#6d5bd0',
    '#8252bc': '#6d5bd0',
    '#101010': '#233047',
    '#fff5c3': '#8a97a9',
  };

  function applyTheme() {
    var theme = new URLSearchParams(window.location.search).get('theme') === 'light'
      ? 'light'
      : 'dark';
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    if (theme !== 'light') return;
    var proto = CanvasRenderingContext2D.prototype;
    ['strokeStyle', 'fillStyle'].forEach(function (name) {
      var descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (!descriptor || !descriptor.set || !descriptor.get) return;
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: function () {
          return descriptor.get.call(this);
        },
        set: function (value) {
          if (typeof value === 'string') {
            var mapped = lightPalette[value.toLowerCase()];
            if (mapped) value = mapped;
          }
          descriptor.set.call(this, value);
        },
      });
    });
  }

  // ---------------------------------------------------------------------
  // Combined application header: Finish / Cancel / name / engine / plane / fit
  // ---------------------------------------------------------------------
  function parentBridge() {
    try {
      return window.parent.mclJsKetcherBridge || null;
    } catch (error) {
      return null;
    }
  }

  /** Visible model geometry projected onto the sketch plane by the host app. */
  function referenceProjection() {
    var bridge = parentBridge();
    if (!bridge || typeof bridge.getProjection !== 'function') return null;
    try {
      return bridge.getProjection();
    } catch (error) {
      return null;
    }
  }

  function hostText(key) {
    var values = {
      finish: ['完成', 'Finish'],
      cancel: ['取消', 'Cancel'],
      name: ['名称', 'Name'],
      namePlaceholder: ['草图名称', 'Sketch name'],
      fit: ['适应', 'Fit'],
    };
    var entry = values[key];
    if (!entry) return key;
    return language === 'en' ? entry[1] : entry[0];
  }

  function buildHostBar() {
    var header = document.querySelector('#jsketcher-root > div > div:nth-child(2)');
    var top = document.getElementById('top-toolbar');
    if (!header || !top) return;
    if (!document.getElementById('mcl-jsketch-host-bar')) {
      var bar = document.createElement('div');
      bar.id = 'mcl-jsketch-host-bar';
      bar.innerHTML =
        '<button id="mcl-jsketch-finish" class="mcl-host-action mcl-primary" type="button">' +
        icon('<path d="m5 12 4 4 10-10"/>') +
        '<span class="mcl-host-label"></span></button>' +
        '<button id="mcl-jsketch-cancel" class="mcl-host-action" type="button">' +
        icon('<path d="M6 6l12 12M18 6 6 18"/>') +
        '<span class="mcl-host-label"></span></button>' +
        '<label class="mcl-name-field"><span class="mcl-name-label"></span>' +
        '<input id="mcl-jsketch-name" type="text" autocomplete="off" spellcheck="false" /></label>' +
        '<span class="mcl-chip mcl-engine-chip">JSketcher</span>' +
        '<span class="mcl-chip mcl-plane-chip" id="mcl-jsketch-plane"></span>' +
        '<span class="mcl-host-status" id="mcl-jsketch-status"></span>' +
        '<span class="mcl-sep" aria-hidden="true"></span>' +
        '<button id="mcl-jsketch-fit" class="mcl-host-action" type="button">' +
        icon('<path d="M4 9.5V4h5.5M20 9.5V4h-5.5M4 14.5V20h5.5M20 14.5V20h-5.5"/>') +
        '</button>';
      header.insertBefore(bar, top);

      document.getElementById('mcl-jsketch-finish').addEventListener('click', function () {
        var bridge = parentBridge();
        if (bridge && bridge.finish) bridge.finish();
      });
      document.getElementById('mcl-jsketch-cancel').addEventListener('click', function () {
        var bridge = parentBridge();
        if (bridge && bridge.cancel) bridge.cancel();
      });
      var fit = document.getElementById('mcl-jsketch-fit');
      fit.addEventListener('click', function () {
        var toolbar = document.getElementById('top-toolbar');
        var button = toolbar && toolbar.querySelector(
          'button[data-mcl-action="Fit Sketch On Screen"], button[title="Fit Sketch On Screen"]',
        );
        if (button) button.click();
      });
      var name = document.getElementById('mcl-jsketch-name');
      name.addEventListener('input', function () {
        name.dataset.mclTouched = '1';
        var bridge = parentBridge();
        if (bridge && bridge.setName) bridge.setName(name.value);
      });
      name.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          var bridge = parentBridge();
          if (bridge && bridge.finish) bridge.finish();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          var bridge = parentBridge();
          if (bridge && bridge.cancel) bridge.cancel();
        }
      });
    }
    updateHostBar();
  }

  function updateHostBar() {
    var bar = document.getElementById('mcl-jsketch-host-bar');
    if (!bar) return;
    var bridge = parentBridge();
    var config = bridge && bridge.getConfig ? bridge.getConfig() : null;
    var finish = document.getElementById('mcl-jsketch-finish');
    var cancel = document.getElementById('mcl-jsketch-cancel');
    var fit = document.getElementById('mcl-jsketch-fit');
    var labels = bar.querySelectorAll('.mcl-host-label');
    if (labels[0]) labels[0].textContent = hostText('finish');
    if (labels[1]) labels[1].textContent = hostText('cancel');
    finish.setAttribute('data-tip', hostText('finish'));
    finish.setAttribute('aria-label', hostText('finish'));
    cancel.setAttribute('data-tip', hostText('cancel'));
    cancel.setAttribute('aria-label', hostText('cancel'));
    fit.setAttribute('data-tip', hostText('fit'));
    fit.setAttribute('aria-label', hostText('fit'));
    var nameLabel = bar.querySelector('.mcl-name-label');
    if (nameLabel) nameLabel.textContent = hostText('name');
    var name = document.getElementById('mcl-jsketch-name');
    if (name) {
      name.placeholder = hostText('namePlaceholder');
      if (config && config.name && !name.dataset.mclTouched) {
        name.value = config.name;
      }
    }
    var plane = document.getElementById('mcl-jsketch-plane');
    if (plane) {
      plane.textContent = config && config.planeLabel ? config.planeLabel : '';
    }
  }

  function configureHostBar() {
    buildHostBar();
  }

  function observeContextualControls() {
    var root = document.getElementById('jsketcher-root');
    if (!root || !window.MutationObserver) return;
    var scheduled = false;
    var observer = new MutationObserver(function () {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(function () {
        scheduled = false;
        decorateContextualControls();
        positionTopWindows();
        decorateLabels();
      }, 0);
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  function observeHostBar() {
    var header = document.querySelector('#jsketcher-root > div > div:nth-child(2)');
    if (!header || !window.MutationObserver) return;
    var scheduled = false;
    var observer = new MutationObserver(function () {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(function () {
        scheduled = false;
        configureHostBar();
      }, 0);
    });
    observer.observe(header, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------------
  // Icon replacement
  // ---------------------------------------------------------------------
  function activeSketcherContext() {
    var canvas = document.getElementById('viewer');
    if (!canvas) return null;
    var key = Object.keys(canvas).find(function (name) {
      return name.indexOf('__reactInternalInstance') === 0;
    });
    var fiber = key ? canvas[key] : null;
    for (var index = 0; fiber && index < 20; index += 1, fiber = fiber.return) {
      if (
        fiber.tag === 0 &&
        fiber.memoizedState &&
        fiber.memoizedState.memoizedState &&
        fiber.memoizedState.memoizedState.viewer
      ) {
        return fiber.memoizedState.memoizedState;
      }
    }
    return null;
  }

  function bindCommandsButton() {
    var button = document.querySelector('#status .dock-btn[data-mcl-status="Commands"]');
    if (!button || button.getAttribute('data-mcl-commands-bound')) return;
    button.setAttribute('data-mcl-commands-bound', '1');
    button.addEventListener('click', function (event) {
      var context = activeSketcherContext();
      var stream = context && context.ui && context.ui.$showTerminalRequest;
      if (!stream) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      var next = stream.value ? null : 'please open';
      stream.next(next);
      button.classList.toggle('selected', Boolean(next));
      window.setTimeout(function () {
        decorateLabels();
        positionTopWindows();
      }, 0);
      if (!button.getAttribute('data-mcl-terminal-attached')) {
        button.setAttribute('data-mcl-terminal-attached', '1');
        if (stream.attach) {
          stream.attach(function (value) {
            button.classList.toggle('selected', Boolean(value));
          });
        }
      }
    }, true);
  }

  function positionTopWindows() {
    var header = document.querySelector('#jsketcher-root > div > div:nth-child(2)');
    var root = document.querySelector('#jsketcher-root > div');
    if (!header || !root) return;
    var headerRect = header.getBoundingClientRect();
    var rootRect = root.getBoundingClientRect();
    var dock = document.querySelector('#dock');
    var dockRight = dock ? dock.getBoundingClientRect().right : 12;
    document.querySelectorAll('.x-Window').forEach(function (windowElement) {
      if (windowElement.getAttribute('data-mcl-positioned')) return;
      if (windowElement.style.bottom) return;
      var rect = windowElement.getBoundingClientRect();
      if (rect.top >= headerRect.bottom + 4) return;
      windowElement.style.top = (headerRect.bottom + 8 - rootRect.top) + 'px';
      if (rect.left < dockRight + 8) {
        windowElement.style.left = (dockRight + 8 - rootRect.left) + 'px';
      }
      windowElement.setAttribute('data-mcl-positioned', '1');
    });
  }

  function decorateToolbars() {
    document.querySelectorAll('#top-toolbar button, #right-toolbar button').forEach(function (button) {
      var action = button.getAttribute('data-mcl-action') ||
        button.getAttribute('title') ||
        button.getAttribute('data-mcl-original-title');
      if (!action) return;
      button.setAttribute('data-mcl-action', action);
      applyMaskIcon(button, action);
      var label = translate(action);
      button.setAttribute('aria-label', label);
      button.setAttribute('data-tip', label);
      if (button.hasAttribute('title')) button.removeAttribute('title');
    });

    document.querySelectorAll('#status .dock-btn').forEach(function (button) {
      var action = button.getAttribute('data-mcl-status') || (button.textContent || '').trim();
      if (!action) return;
      button.setAttribute('data-mcl-status', action);
      var label = translate(action);
      var markup = STATUS_ICONS[action] || '';
      if (!button.querySelector('.mcl-status-label')) {
        button.innerHTML = markup + '<span class="mcl-status-label"></span>';
      }
      var span = button.querySelector('.mcl-status-label');
      if (span && span.textContent !== label) span.textContent = label;
      button.setAttribute('aria-label', label);
      if (button.hasAttribute('title')) button.removeAttribute('title');
    });
    bindCommandsButton();
  }

  function decorateContextualControls() {
    document.querySelectorAll('.x-ContextualControls').forEach(function (popup) {
      popup.querySelectorAll('.x-ContextualControls-objectItem').forEach(function (item) {
        var iconHost = item.querySelector('.x-ContextualControls-objectIcon');
        var tag = item.querySelector('.x-ContextualControls-objectTag');
        if (!iconHost || !tag || iconHost.getAttribute('data-mcl-object-icon')) return;
        var text = tag.textContent || '';
        var action = 'Add a point';
        if (/Circle/i.test(text)) action = 'Add a circle';
        else if (/Ellipse/i.test(text)) action = 'Add an ellipse';
        else if (/Arc/i.test(text)) action = 'Add an arc';
        else if (/Segment|Line/i.test(text)) action = 'Add a segment';
        iconHost.style.setProperty('--mcl-icon-image', maskUrl(ICONS[action] || ICONS.__default));
        iconHost.setAttribute('data-mcl-object-icon', action);
      });
      popup.querySelectorAll('.icon-button').forEach(function (button) {
        var original = button.getAttribute('data-mcl-label-text') ||
          button.getAttribute('title') ||
          (button.textContent || '').trim();
        if (!original) return;
        button.setAttribute('data-mcl-label-text', original);
        var label = language === 'en'
          ? original
          : (LABELS[original] || translate(original));
        applyMaskIcon(button, original);
        updateActionTextNodes(button, label);
        button.setAttribute('aria-label', label);
        button.setAttribute('title', label);
      });
    });
  }

  function decorateDialogs() {
    document.querySelectorAll('#global-windows .x-Window .icon-button').forEach(function (button) {
      var action = button.getAttribute('data-mcl-action') ||
        button.getAttribute('title') ||
        (button.textContent || '').trim();
      if (!action) return;
      button.setAttribute('data-mcl-action', action);
      var label = translate(action);
      applyMaskIcon(button, action);
      updateActionTextNodes(button, label);
      button.setAttribute('aria-label', label);
      if (button.hasAttribute('title')) button.removeAttribute('title');
    });
    document.querySelectorAll('#global-windows .x-Window-button').forEach(function (button) {
      button.setAttribute('aria-label', language === 'en' ? 'Close' : '关闭');
    });
    positionTopWindows();
    decorateLabels();
  }

  function observeToolbars() {
    if (!window.MutationObserver) return;
    var scheduled = false;
    var observer = new MutationObserver(function () {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(function () {
        scheduled = false;
        decorateToolbars();
      }, 0);
    });
    var top = document.getElementById('top-toolbar');
    var right = document.getElementById('right-toolbar');
    if (top) observer.observe(top, { childList: true, subtree: true });
    if (right) observer.observe(right, { childList: true, subtree: true });
  }

  function observeLabels() {
    var dock = document.getElementById('dock');
    if (!dock || !window.MutationObserver) return;
    var scheduled = false;
    var observer = new MutationObserver(function () {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(function () {
        scheduled = false;
        decorateLabels();
      }, 0);
    });
    observer.observe(dock, { childList: true, subtree: true });
  }

  function observeDialogs() {
    var host = document.getElementById('global-windows');
    if (!host || !window.MutationObserver) return;
    var scheduled = false;
    var observer = new MutationObserver(function () {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(function () {
        scheduled = false;
        decorateDialogs();
      }, 0);
    });
    observer.observe(host, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------------
  // CAD grid behind the JSketcher canvas
  // ---------------------------------------------------------------------
  var gridCanvas = null;
  var gridCtx = null;
  var gridMatrix = null;
  var gridScheduled = false;

  function multiplyMatrix(m, n) {
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  }

  function applyMatrix(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  function invertMatrix(m) {
    var det = m[0] * m[3] - m[1] * m[2];
    if (!det || Math.abs(det) < 1e-12) return null;
    return [
      m[3] / det,
      -m[1] / det,
      -m[2] / det,
      m[0] / det,
      (m[2] * m[5] - m[3] * m[4]) / det,
      (m[1] * m[4] - m[0] * m[5]) / det,
    ];
  }

  function installGridObserver() {
    var proto = CanvasRenderingContext2D.prototype;
    if (proto.__mclGridPatched) return;
    proto.__mclGridPatched = true;
    var setTransform = proto.setTransform;
    var transform = proto.transform;
    var clearRect = proto.clearRect;
    var beginPath = proto.beginPath;
    var moveTo = proto.moveTo;
    var fillText = proto.fillText;

    proto.setTransform = function (a, b, c, d, e, f) {
      setTransform.call(this, a, b, c, d, e, f);
      if (this.canvas && this.canvas.id === 'viewer') {
        this.__mclMatrix = [a, b, c, d, e, f];
      }
    };
    proto.transform = function (a, b, c, d, e, f) {
      transform.call(this, a, b, c, d, e, f);
      if (this.canvas && this.canvas.id === 'viewer') {
        this.__mclMatrix = multiplyMatrix(
          this.__mclMatrix || [1, 0, 0, 1, 0, 0],
          [a, b, c, d, e, f],
        );
      }
    };
    proto.clearRect = function (x, y, w, h) {
      clearRect.call(this, x, y, w, h);
      if (
        this.canvas &&
        this.canvas.id === 'viewer' &&
        Math.abs(w - this.canvas.width) < 1e-6 &&
        Math.abs(h - this.canvas.height) < 1e-6
      ) {
        this.__mclNeedGridMatrix = true;
        this.__mclGridMatrixTaken = false;
      }
    };
    function snapshot(ctx) {
      if (!ctx.canvas || ctx.canvas.id !== 'viewer') return;
      if (!ctx.__mclNeedGridMatrix || ctx.__mclGridMatrixTaken) return;
      ctx.__mclGridMatrixTaken = true;
      gridMatrix = (ctx.__mclMatrix || [1, 0, 0, 1, 0, 0]).slice();
      scheduleGrid();
    }
    proto.beginPath = function () {
      snapshot(this);
      return beginPath.call(this);
    };
    proto.moveTo = function () {
      snapshot(this);
      return moveTo.apply(this, arguments);
    };
    proto.fillText = function () {
      snapshot(this);
      return fillText.apply(this, arguments);
    };
  }

  function setupGrid() {
    var container = document.getElementById('viewer-container');
    var viewer = document.getElementById('viewer');
    if (!container || !viewer) return;
    if (!gridCanvas || !gridCanvas.isConnected) {
      gridCanvas = document.createElement('canvas');
      gridCanvas.id = 'mcl-sketch-grid';
      gridCanvas.setAttribute('aria-hidden', 'true');
      container.insertBefore(gridCanvas, viewer);
      gridCtx = gridCanvas.getContext('2d');
    }
    syncGridSize();
    scheduleGrid();
  }

  function syncGridSize() {
    var viewer = document.getElementById('viewer');
    if (!viewer || !gridCanvas) return;
    if (gridCanvas.width !== viewer.width || gridCanvas.height !== viewer.height) {
      gridCanvas.width = viewer.width;
      gridCanvas.height = viewer.height;
    }
  }

  function scheduleGrid() {
    if (gridScheduled) return;
    gridScheduled = true;
    window.requestAnimationFrame(function () {
      gridScheduled = false;
      drawGrid();
    });
  }

  function gridColor(name, fallback) {
    var value = getComputedStyle(document.documentElement).getPropertyValue(name);
    return value && value.trim() ? value.trim() : fallback;
  }

  function niceStep(raw) {
    var pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
    var norm = raw / pow;
    var step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
    return step * pow;
  }

  function drawGrid() {
    if (!gridCanvas || !gridCtx) return;
    var viewer = document.getElementById('viewer');
    if (!viewer) return;
    syncGridSize();
    var w = gridCanvas.width;
    var h = gridCanvas.height;
    gridCtx.setTransform(1, 0, 0, 1, 0, 0);
    gridCtx.clearRect(0, 0, w, h);
    if (!gridMatrix || !w || !h) return;
    var inverse = invertMatrix(gridMatrix);
    if (!inverse) return;
    var corners = [
      applyMatrix(inverse, 0, 0),
      applyMatrix(inverse, w, 0),
      applyMatrix(inverse, 0, h),
      applyMatrix(inverse, w, h),
    ];
    var minX = Math.min(corners[0][0], corners[1][0], corners[2][0], corners[3][0]);
    var maxX = Math.max(corners[0][0], corners[1][0], corners[2][0], corners[3][0]);
    var minY = Math.min(corners[0][1], corners[1][1], corners[2][1], corners[3][1]);
    var maxY = Math.max(corners[0][1], corners[1][1], corners[2][1], corners[3][1]);
    var scale = Math.sqrt(Math.abs(gridMatrix[0] * gridMatrix[3] - gridMatrix[1] * gridMatrix[2])) || 1;
    var minor = niceStep(26 / scale);
    var major = minor * 5;
    if (!isFinite(minor) || minor <= 0) return;
    var minorCount = (maxX - minX) / minor + (maxY - minY) / minor;
    if (minorCount > 6000) return;

    var minorColor = gridColor('--sk-grid', 'rgba(150,170,210,.13)');
    var majorColor = gridColor('--sk-grid-major', 'rgba(150,170,210,.24)');
    var axisColor = gridColor('--sk-axis', 'rgba(170,190,225,.5)');
    var lineWidth = 1 / scale;

    gridCtx.setTransform(
      gridMatrix[0], gridMatrix[1], gridMatrix[2],
      gridMatrix[3], gridMatrix[4], gridMatrix[5],
    );

    function drawLines(step, color, width) {
      gridCtx.beginPath();
      gridCtx.strokeStyle = color;
      gridCtx.lineWidth = width;
      var startX = Math.ceil(minX / step) * step;
      for (var x = startX; x <= maxX + step * 0.25; x += step) {
        gridCtx.moveTo(x, minY);
        gridCtx.lineTo(x, maxY);
      }
      var startY = Math.ceil(minY / step) * step;
      for (var y = startY; y <= maxY + step * 0.25; y += step) {
        gridCtx.moveTo(minX, y);
        gridCtx.lineTo(maxX, y);
      }
      gridCtx.stroke();
    }

    drawLines(minor, minorColor, lineWidth);
    // Draw major lines, skipping any line that is also a minor line is not
    // necessary: overlapping strokes just make the major lines slightly
    // stronger, which matches the application sketch grid.
    drawLines(major, majorColor, lineWidth * 1.15);

    gridCtx.beginPath();
    gridCtx.strokeStyle = axisColor;
    gridCtx.lineWidth = lineWidth * 1.35;
    if (minX <= 0 && maxX >= 0) {
      gridCtx.moveTo(0, minY);
      gridCtx.lineTo(0, maxY);
    }
    if (minY <= 0 && maxY >= 0) {
      gridCtx.moveTo(minX, 0);
      gridCtx.lineTo(maxX, 0);
    }
    gridCtx.stroke();
    drawReferenceProjection(scale);
    gridCtx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /**
   * Draw the host's projected model edges/vertices as a dim reference layer.
   *
   * They share the sketch transform captured from the viewer, so they pan and
   * zoom with the drawing, but they are canvas-only: JSketcher never sees them
   * as document geometry, so they cannot be selected or constrained.
   */
  function drawReferenceProjection(scale) {
    var projection = referenceProjection();
    if (!projection || !gridCtx) return;
    var lines = projection.lines || [];
    var points = projection.points || [];
    if (!lines.length && !points.length) return;
    var lineColor = gridColor('--sk-reference', 'rgba(90, 160, 220, 0.55)');
    var pointColor = gridColor(
      '--sk-reference-point',
      'rgba(90, 160, 220, 0.85)',
    );
    var width = 1.15 / scale;
    gridCtx.save();
    gridCtx.strokeStyle = lineColor;
    gridCtx.lineWidth = width;
    gridCtx.setLineDash([4 / scale, 3 / scale]);
    for (var index = 0; index < lines.length; index += 1) {
      var coords = lines[index].points;
      if (!coords || coords.length < 4) continue;
      gridCtx.beginPath();
      gridCtx.moveTo(coords[0], coords[1]);
      for (var offset = 2; offset + 1 < coords.length; offset += 2) {
        gridCtx.lineTo(coords[offset], coords[offset + 1]);
      }
      gridCtx.stroke();
    }
    gridCtx.setLineDash([]);
    gridCtx.fillStyle = pointColor;
    for (var pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
      var point = points[pointIndex];
      if (!point) continue;
      gridCtx.beginPath();
      gridCtx.arc(point.x, point.y, 2.1 / scale, 0, Math.PI * 2);
      gridCtx.fill();
    }
    gridCtx.restore();
  }

  // ---------------------------------------------------------------------
  // Duplicate imperative UI cleanup
  // ---------------------------------------------------------------------
  function cleanupImperativeUi() {
    try {
      function keepFirst(selector, keyOf) {
        var groups = new Map();
        document.querySelectorAll(selector).forEach(function (element) {
          var key = keyOf(element);
          var list = groups.get(key) || [];
          list.push(element);
          groups.set(key, list);
        });
        groups.forEach(function (list) {
          list.slice(1).forEach(function (element) {
            element.remove();
          });
        });
      }
      keepFirst('#status .button-group .dock-btn', function (element) {
        return element.getAttribute('data-mcl-status') ||
          (element.textContent || '').trim();
      });
      keepFirst('#dock .dock-node', function (element) {
        var caption = element.querySelector('.tool-caption .txt');
        return caption
          ? caption.getAttribute('data-mcl-label') ||
            (caption.textContent || '').trim()
          : '';
      });
      document.querySelectorAll('#dock .dock-node').forEach(function (node) {
        if (node.style.display !== 'block') node.style.display = 'none';
      });
    } catch (error) {
      // Layout cleanup is cosmetic.
    }
  }

  function refreshChrome() {
    cleanupImperativeUi();
    setupGrid();
    configureHostBar();
    decorateToolbars();
    decorateDialogs();
    decorateContextualControls();
    positionTopWindows();
    decorateLabels();
  }

  var notified = false;
  function notifyReady() {
    if (notified) return;
    if (!document.querySelector('#right-toolbar button')) return;
    notified = true;
    refreshChrome();
    window.setTimeout(refreshChrome, 300);
    window.setTimeout(refreshChrome, 1200);
    try {
      window.parent.postMessage({ type: 'mcl-jsketcher-ready' }, '*');
    } catch (error) {
      // The parent may have navigated away.
    }
  }

  function start() {
    applyTheme();
    installGridObserver();
    var root = document.getElementById('jsketcher-root');
    ReactDOM.render(React.createElement(window.EmbeddedSketcher), root);
    observeDialogs();
    observeToolbars();
    observeLabels();
    observeHostBar();
    observeContextualControls();
    window.mclSetLanguage = function (lang) {
      language = lang === 'en' ? 'en' : 'zh';
      decorateToolbars();
      decorateDialogs();
      decorateContextualControls();
      decorateLabels();
      updateHostBar();
    };
    window.mclSetStatus = function (message, error) {
      var status = document.getElementById('mcl-jsketch-status');
      if (!status) return;
      status.textContent = message || '';
      status.classList.toggle('is-error', Boolean(error));
    };
    window.mclRefreshGrid = scheduleGrid;
    window.addEventListener('resize', function () {
      syncGridSize();
      scheduleGrid();
    });
    // Some GPU/compositor combinations leave the sketch canvas blank for a
    // frame after a selection or tool-state change. Repaint once after each
    // pointer/key interaction so the geometry comes back without another
    // click; the calls are cheap and coalesced in requestAnimationFrame.
    var repaintScheduled = false;
    function scheduleContextRepaint() {
      if (repaintScheduled) return;
      repaintScheduled = true;
      window.requestAnimationFrame(function () {
        repaintScheduled = false;
        var context = activeSketcherContext();
        if (!context || !context.viewer) return;
        var viewer = context.viewer;
        viewer.repaint();
        [30, 90, 180].forEach(function (delay) {
          window.setTimeout(function () {
            viewer.repaint();
          }, delay);
        });
      });
    }
    document.addEventListener('pointerdown', function () {
      scheduleContextRepaint();
    }, true);
    document.addEventListener('pointerup', function () {
      scheduleContextRepaint();
    }, true);
    document.addEventListener('mouseup', function () {
      scheduleContextRepaint();
    }, false);
    document.addEventListener('click', function (event) {
      var target = event.target;
      if (target && target.closest && target.closest('input, textarea')) return;
      scheduleContextRepaint();
    }, false);
    document.addEventListener('keyup', function (event) {
      if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Meta') {
        scheduleContextRepaint();
      }
    }, false);
    var timer = window.setInterval(notifyReady, 50);
    window.setTimeout(function () {
      window.clearInterval(timer);
      notifyReady();
    }, 5000);
  }

  window.MclJsKetcherHost = { start: start };
})();