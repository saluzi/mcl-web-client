/**
 * Constraint-engine and sketch-interaction regression suite.
 *
 * It covers the PlaneGCS wrapper directly (fully constrained systems, complex
 * multi-constraint chains, conflicts, redundancy, diagnostic ids and
 * diagnostics-only solves) and then drives the editor through the public UI:
 * automatic constraints, context-sensitive command availability, rejected
 * constraints, rich DOF/conflict messages, immediate dimension editing,
 * keyboard/context editing and drag diagnostics.
 */
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = Number(process.env.MCL_SKETCH_TEST_PORT) || 5320;

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const server = await createServer({
  server: { port: PORT, strictPort: true, host: '127.0.0.1' },
  logLevel: 'error',
});
await server.listen();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];

// Constraints live in one dropdown; open it before choosing an entry.
const applySketchConstraint = async (action) => {
  if (!(await page.locator('#sketch-constraint-menu').isVisible())) {
    await page.click('#btn-sketch-constraint');
  }
  await page.click(`[data-sketch-constraint="${action}"]`);
};

await page.addInitScript(() => {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
    if (url.includes('/api/v1/pm/definitions')) {
      return Promise.resolve(
        new Response(JSON.stringify({ all_creator_define: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }
    if (url.includes('/api/v1/pm/skills')) {
      return Promise.resolve(
        new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }
    return originalFetch(input, init);
  };
});
page.on('console', (message) => {
  if (message.type() !== 'error') return;
  if (/ERR_CONNECTION_REFUSED/.test(message.text())) return;
  errors.push(`[console] ${message.text()}`);
});
page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
page.on('requestfailed', (request) => {
  if (request.url().includes('favicon')) return;
  if (request.url().includes('/api/v1/pm/')) return;
  errors.push(`[requestfailed] ${request.url()} :: ${request.failure()?.errorText}`);
});

const step = async (name, fn) => {
  const started = Date.now();
  try {
    await fn();
    console.log(`PASS ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    console.log(`FAIL ${name}: ${error.message}`);
    errors.push(`[step:${name}] ${error.message}`);
  }
};
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () =>
    !document.querySelector('#loading') ||
    document.querySelector('#loading').classList.contains('is-hidden'),
  null,
  { timeout: 120000 },
);

const openSketch = async () => {
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 10000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(
    () =>
      window.mcl_web.getSketchEditor().isOpen() &&
      window.mcl_web.getSketchEditor().getSolverStatus() !== 'loading',
    null,
    { timeout: 30000 },
  );
  await wait(250);
};

const closeSketch = async () => {
  if (!(await page.evaluate(() => window.mcl_web.getSketchEditor().isOpen()))) return;
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.mcl_web.getSketchEditor().close?.());
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
};

const canvasPoint = async (x, y) => {
  const rect = await page.evaluate(() => {
    const r = document.querySelector('#sketch-canvas').getBoundingClientRect();
    return { x: r.x, y: r.y };
  });
  return { x: rect.x + x, y: rect.y + y };
};

const drawLine = async (x1, y1, x2, y2) => {
  await page.click('[data-sketch-tool="line"]');
  const a = await canvasPoint(x1, y1);
  const b = await canvasPoint(x2, y2);
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await wait(500);
};

const drawRectangle = async () => {
  await page.click('[data-sketch-tool="rectangle"]');
  const a = await canvasPoint(430, 300);
  const b = await canvasPoint(910, 620);
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await wait(700);
};

const selectPoints = async (ids) => {
  await page.click('[data-sketch-tool="select"]');
  await page.keyboard.press('Escape');
  const points = await page.evaluate((wanted) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return wanted.map((id) => {
      const point = doc.primitives.find((item) => item.id === id);
      return editor.sketchToScreen(point.x, point.y);
    });
  }, ids);
  for (const [index, point] of points.entries()) {
    if (index > 0) await page.keyboard.down('Control');
    await page.mouse.click(point.x, point.y);
    if (index > 0) await page.keyboard.up('Control');
    await wait(100);
  }
};

const selectLine = async (id) => {
  await page.click('[data-sketch-tool="select"]');
  await page.keyboard.press('Escape');
  const screen = await page.evaluate((lineId) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const line = doc.primitives.find((item) => item.id === lineId);
    const a = doc.primitives.find((item) => item.id === line.p1_id);
    const b = doc.primitives.find((item) => item.id === line.p2_id);
    return editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2);
  }, id);
  await page.mouse.click(screen.x, screen.y);
  await wait(150);
};

await step('solver: fully constrained, under-constrained, conflicting and redundant systems', async () => {
  const state = await page.evaluate(async () => {
    const { solveSketch } = await import('/src/ui/sketch-solver.ts');
    const P = (id, x, y, fixed = false) => ({ id, type: 'point', x, y, fixed });
    const L = (id, a, b) => ({ id, type: 'line', p1_id: a, p2_id: b });
    const rectangle = () => [
      P('p1', 0, 0, true),
      P('p2', 40, 0),
      P('p3', 40, 20),
      P('p4', 0, 20),
      L('l1', 'p1', 'p2'),
      L('l2', 'p2', 'p3'),
      L('l3', 'p3', 'p4'),
      L('l4', 'p4', 'p1'),
      { id: 'h1', type: 'horizontal_l', l_id: 'l1' },
      { id: 'h2', type: 'horizontal_l', l_id: 'l3' },
      { id: 'v1', type: 'vertical_l', l_id: 'l2' },
      { id: 'v2', type: 'vertical_l', l_id: 'l4' },
      { id: 'd1', type: 'p2p_distance', p1_id: 'p1', p2_id: 'p2', distance: 40 },
      { id: 'd2', type: 'p2p_distance', p1_id: 'p2', p2_id: 'p3', distance: 20 },
    ];
    const base = rectangle();
    const duplicate = base.concat([
      { id: 'h1b', type: 'horizontal_l', l_id: 'l1' },
    ]);
    const conflicting = base.concat([
      { id: 'vbad', type: 'vertical_l', l_id: 'l1' },
    ]);
    const dimensionConflict = base.concat([
      { id: 'dbad', type: 'p2p_distance', p1_id: 'p1', p2_id: 'p2', distance: 20 },
    ]);
    const under = base.filter((item) => !item.id.startsWith('d'));
    const result = {};
    for (const [name, primitives] of Object.entries({
      base,
      under,
      duplicate,
      conflicting,
      dimensionConflict,
    })) {
      const solved = await solveSketch(primitives);
      result[name] = {
        status: solved.status,
        ok: solved.ok,
        dof: solved.dof,
        conflicting: solved.conflicting,
        redundant: solved.redundant,
        partiallyRedundant: solved.partiallyRedundant,
        conflictingIds: solved.conflictingIds,
        redundantIds: solved.redundantIds,
        points: solved.primitives.filter((item) => item.type === 'point'),
      };
    }
    return result;
  });
  assert(state.base.status === 'ok' && state.base.ok, 'rectangle should solve');
  assert(state.base.dof === 0, `rectangle DOF is ${state.base.dof}`);
  assert(state.under.dof === 2, `under-constrained rectangle DOF is ${state.under.dof}`);
  assert(state.duplicate.status === 'conflict', 'duplicate horizontal was not redundant');
  assert(state.duplicate.redundant >= 1, 'redundant count is missing');
  assert(
    state.duplicate.redundantIds.includes('h1b'),
    `redundant ids ${JSON.stringify(state.duplicate.redundantIds)}`,
  );
  assert(state.conflicting.status === 'failed', 'horizontal+vertical did not fail');
  assert(state.conflicting.conflicting >= 2, 'conflict count is too small');
  assert(
    state.conflicting.conflictingIds.includes('vbad'),
    `conflict ids ${JSON.stringify(state.conflicting.conflictingIds)}`,
  );
  assert(
    state.dimensionConflict.conflictingIds.includes('dbad'),
    `dimension conflict ids ${JSON.stringify(state.dimensionConflict.conflictingIds)}`,
  );
});

await step('solver: parallel/perpendicular/equal chain and tangent circles', async () => {
  const state = await page.evaluate(async () => {
    const { solveSketch } = await import('/src/ui/sketch-solver.ts');
    const P = (id, x, y, fixed = false) => ({ id, type: 'point', x, y, fixed });
    const L = (id, a, b) => ({ id, type: 'line', p1_id: a, p2_id: b });
    const C = (id, c, radius) => ({ id, type: 'circle', c_id: c, radius });
    const square = [
      P('p1', 0, 0, true), P('p2', 10, 0), P('p3', 10, 10), P('p4', 0, 10),
      L('l1', 'p1', 'p2'), L('l2', 'p2', 'p3'), L('l3', 'p3', 'p4'), L('l4', 'p4', 'p1'),
      { id: 'h', type: 'horizontal_l', l_id: 'l1' },
      { id: 'perp', type: 'perpendicular_ll', l1_id: 'l1', l2_id: 'l2' },
      { id: 'par', type: 'parallel', l1_id: 'l1', l2_id: 'l3' },
      { id: 'eq', type: 'equal_length', l1_id: 'l1', l2_id: 'l3' },
      { id: 'd1', type: 'p2p_distance', p1_id: 'p1', p2_id: 'p2', distance: 10 },
      { id: 'd2', type: 'p2p_distance', p1_id: 'p2', p2_id: 'p3', distance: 10 },
    ];
    const circles = [
      P('p1', 0, 0, true), P('p2', 20, 0),
      C('c1', 'p1', 5), C('c2', 'p2', 5),
      { id: 'hor', type: 'horizontal_pp', p1_id: 'p1', p2_id: 'p2' },
      { id: 'rad', type: 'circle_radius', c_id: 'c1', radius: 5 },
      { id: 'eqc', type: 'equal_radius_cc', c1_id: 'c1', c2_id: 'c2' },
      { id: 'tan', type: 'tangent_cc', c1_id: 'c1', c2_id: 'c2' },
    ];
    const solvedSquare = await solveSketch(square);
    const solvedCircles = await solveSketch(circles);
    return {
      square: {
        status: solvedSquare.status,
        dof: solvedSquare.dof,
        points: solvedSquare.primitives.filter((item) => item.type === 'point'),
      },
      circles: {
        status: solvedCircles.status,
        dof: solvedCircles.dof,
        points: solvedCircles.primitives.filter((item) => item.type === 'point'),
        circles: solvedCircles.primitives.filter((item) => item.type === 'circle'),
      },
    };
  });
  assert(state.square.status === 'ok' && state.square.dof === 0, 'square chain did not solve');
  const byId = Object.fromEntries(state.square.points.map((point) => [point.id, point]));
  assert(Math.abs(byId.p2.x - 10) < 1e-6, `p2.x ${byId.p2.x}`);
  assert(Math.abs(byId.p3.y - 10) < 1e-6, `p3.y ${byId.p3.y}`);
  assert(state.circles.status === 'ok' && state.circles.dof === 0, 'tangent circles did not solve');
  const c2 = state.circles.points.find((point) => point.id === 'p2');
  assert(Math.abs(c2.x - 10) < 1e-3 && Math.abs(c2.y) < 1e-6, `circle centre ${JSON.stringify(c2)}`);
  const circles = Object.fromEntries(state.circles.circles.map((item) => [item.id, item]));
  assert(Math.abs(circles.c1.radius - 5) < 1e-6, `c1 radius ${circles.c1.radius}`);
  assert(Math.abs(circles.c2.radius - 5) < 1e-6, `c2 radius ${circles.c2.radius}`);
});

await step('solver: p2l distance and diagnostics-only solves preserve geometry', async () => {
  const state = await page.evaluate(async () => {
    const { solveSketch } = await import('/src/ui/sketch-solver.ts');
    const P = (id, x, y, fixed = false) => ({ id, type: 'point', x, y, fixed });
    const L = (id, a, b) => ({ id, type: 'line', p1_id: a, p2_id: b });
    const p2l = [
      P('p', 0, 10), P('a', 0, 0, true), P('b', 20, 0), L('line', 'a', 'b'),
      { id: 'h', type: 'horizontal_l', l_id: 'line' },
      { id: 'd', type: 'p2l_distance', p_id: 'p', l_id: 'line', distance: 10 },
    ];
    const diag = [
      P('a', 0, 0, true), P('b', 10, 3), L('l', 'a', 'b'),
      { id: 'h', type: 'horizontal_l', l_id: 'l' },
    ];
    const solved = await solveSketch(p2l);
    const diagnostics = await solveSketch(diag, [], { applySolution: false });
    return {
      p2l: {
        status: solved.status,
        dof: solved.dof,
        points: solved.primitives.filter((item) => item.type === 'point'),
      },
      diag: {
        status: diagnostics.status,
        dof: diagnostics.dof,
        points: diagnostics.primitives.filter((item) => item.type === 'point'),
      },
    };
  });
  assert(state.p2l.status === 'ok' && state.p2l.dof === 2, 'p2l distance solve failed');
  const p = state.p2l.points.find((point) => point.id === 'p');
  assert(Math.abs(p.y - 10) < 1e-6, `p2l point y ${p.y}`);
  assert(state.diag.status === 'ok' && state.diag.dof === 1, 'diagnostics solve state is wrong');
  const b = state.diag.points.find((point) => point.id === 'b');
  assert(Math.abs(b.y - 3) < 1e-9, 'diagnostics-only solve moved geometry');
});

await step('solver: coincident, concentric, point-on and angle constraints', async () => {
  const state = await page.evaluate(async () => {
    const { solveSketch } = await import('/src/ui/sketch-solver.ts');
    const P = (id, x, y, fixed = false) => ({ id, type: 'point', x, y, fixed });
    const L = (id, a, b) => ({ id, type: 'line', p1_id: a, p2_id: b });
    const C = (id, center, radius) => ({ id, type: 'circle', c_id: center, radius });
    const cases = {
      coincident: [
        P('a', 0, 0, true), P('b', 5, 5),
        { id: 'same', type: 'p2p_coincident', p1_id: 'a', p2_id: 'b' },
      ],
      concentric: [
        P('a', 0, 0, true), P('b', 10, 5),
        C('c1', 'a', 5), C('c2', 'b', 3),
        { id: 'same', type: 'p2p_coincident', p1_id: 'a', p2_id: 'b' },
        { id: 'r1', type: 'circle_radius', c_id: 'c1', radius: 5 },
        { id: 'r2', type: 'circle_radius', c_id: 'c2', radius: 3 },
      ],
      pointOnLine: [
        P('p', 0, 0), P('a', 0, 10, true), P('b', 20, 10),
        L('line', 'a', 'b'),
        { id: 'h', type: 'horizontal_l', l_id: 'line' },
        { id: 'on', type: 'point_on_line_pl', p_id: 'p', l_id: 'line' },
      ],
      pointOnCircle: [
        P('p', 1, 0), P('a', 0, 0, true), C('c', 'a', 5),
        { id: 'r', type: 'circle_radius', c_id: 'c', radius: 5 },
        { id: 'on', type: 'point_on_circle', p_id: 'p', c_id: 'c' },
      ],
      angle: [
        P('a', 0, 0, true), P('b', 10, 0), P('c', 10, 10),
        L('l1', 'a', 'b'), L('l2', 'a', 'c'),
        { id: 'h', type: 'horizontal_l', l_id: 'l1' },
        { id: 'd1', type: 'p2p_distance', p1_id: 'a', p2_id: 'b', distance: 10 },
        { id: 'd2', type: 'p2p_distance', p1_id: 'a', p2_id: 'c', distance: 10 },
        { id: 'ang', type: 'l2l_angle_ll', l1_id: 'l1', l2_id: 'l2', angle: (2 * Math.PI) / 3 },
      ],
    };
    const output = {};
    for (const [name, primitives] of Object.entries(cases)) {
      const solved = await solveSketch(primitives);
      output[name] = {
        status: solved.status,
        dof: solved.dof,
        conflicting: solved.conflicting,
        redundant: solved.redundant,
        points: solved.primitives.filter((item) => item.type === 'point'),
        circles: solved.primitives.filter((item) => item.type === 'circle'),
      };
    }
    return output;
  });
  const point = (name, id) =>
    state[name].points.find((entry) => entry.id === id);
  assert(state.coincident.status === 'ok' && state.coincident.dof === 0, 'coincident solve');
  assert(
    Math.hypot(point('coincident', 'b').x, point('coincident', 'b').y) < 1e-6,
    'coincident point did not move',
  );
  assert(state.concentric.status === 'ok' && state.concentric.dof === 0, 'concentric solve');
  assert(
    Math.hypot(point('concentric', 'b').x, point('concentric', 'b').y) < 1e-6,
    'concentric centres did not merge',
  );
  assert(
    Math.abs(state.concentric.circles.find((item) => item.id === 'c1').radius - 5) < 1e-6 &&
      Math.abs(state.concentric.circles.find((item) => item.id === 'c2').radius - 3) < 1e-6,
    'concentric constraint changed circle radii',
  );
  assert(
    state.pointOnLine.status === 'ok' &&
      Math.abs(point('pointOnLine', 'p').y - 10) < 1e-6,
    `point-on-line: ${JSON.stringify(point('pointOnLine', 'p'))}`,
  );
  const onCircle = point('pointOnCircle', 'p');
  assert(
    state.pointOnCircle.status === 'ok' &&
      Math.abs(Math.hypot(onCircle.x, onCircle.y) - 5) < 1e-6,
    `point-on-circle: ${JSON.stringify(onCircle)}`,
  );
  assert(state.angle.status === 'ok' && state.angle.dof === 0, 'angle solve');
  const a = point('angle', 'a');
  const b = point('angle', 'b');
  const c = point('angle', 'c');
  const angleA = Math.atan2(b.y - a.y, b.x - a.x);
  const angleB = Math.atan2(c.y - a.y, c.x - a.x);
  let measured = Math.abs(angleA - angleB) % Math.PI;
  assert(
    Math.abs(measured - (2 * Math.PI) / 3) < 1e-3,
    `angle constraint measured ${measured}`,
  );
});

await step('editor: automatic constraints, context availability and selection hints', async () => {
  await openSketch();
  await drawRectangle();
  const doc = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      document: JSON.parse(editor.getScript()),
      dof: editor.getDof(),
      status: document.querySelector('#sketch-status')?.textContent ?? '',
    };
  });
  const types = doc.document.primitives.map((primitive) => primitive.type);
  assert(types.filter((type) => type === 'horizontal_l').length === 2, 'rectangle H constraints');
  assert(types.filter((type) => type === 'vertical_l').length === 2, 'rectangle V constraints');
  assert(doc.dof !== null && doc.dof > 0, `rectangle should be under-constrained: ${doc.dof}`);
  assert(/欠约束|Under-constrained/.test(doc.status ?? ''), `DOF prompt: ${doc.status}`);

  const line = doc.document.primitives.find((primitive) => primitive.type === 'line');
  await selectLine(line.id);
  const availability = await page.evaluate(() => {
    const disabled = (selector) =>
      document.querySelector(selector)?.disabled ?? null;
    return {
      horizontal: disabled('[data-sketch-constraint="horizontal"]'),
      vertical: disabled('[data-sketch-constraint="vertical"]'),
      parallel: disabled('[data-sketch-constraint="parallel"]'),
      fix: disabled('[data-sketch-constraint="fix"]'),
      distance: disabled('[data-sketch-dimension="distance"]'),
      radius: disabled('[data-sketch-dimension="radius"]'),
      hint: document.querySelector('#sketch-hint')?.textContent ?? '',
    };
  });
  assert(availability.horizontal === false, 'horizontal should be enabled for one line');
  assert(availability.vertical === false, 'vertical should be enabled for one line');
  assert(availability.parallel === true, 'parallel should need two lines');
  assert(availability.fix === false, 'fix should be enabled for a line');
  assert(availability.distance === false, 'distance should be enabled for a single selected line');
  assert(availability.radius === true, 'radius should need a circle/arc');
  assert(/已选择|selected/i.test(availability.hint), `selection hint: ${availability.hint}`);
});

await step('editor: redundant constraint is rejected with no undo entry', async () => {
  const stateBefore = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      horizontals: JSON.parse(editor.getScript()).primitives.filter(
        (primitive) => primitive.type === 'horizontal_l',
      ).length,
      undo: editor.undoStack.length,
    };
  });
  await applySketchConstraint('horizontal');
  await wait(700);
  const stateAfter = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      horizontals: JSON.parse(editor.getScript()).primitives.filter(
        (primitive) => primitive.type === 'horizontal_l',
      ).length,
      undo: editor.undoStack.length,
      status: editor.getStatusText() ?? '',
      diagnostics: editor.getConstraintDiagnostics(),
    };
  });
  assert(
    stateAfter.horizontals === stateBefore.horizontals,
    'redundant constraint was added',
  );
  assert(stateAfter.undo === stateBefore.undo, 'rejected constraint left an undo step');
  assert(/冗余|过定义|redundant|over-defined/i.test(stateAfter.status), `redundant prompt: ${stateAfter.status}`);
});

await step('editor: a constraint that would collapse a line is rejected', async () => {
  const before = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const line = doc.primitives.find((primitive) => primitive.type === 'line');
    const a = doc.primitives.find((point) => point.id === line.p1_id);
    const b = doc.primitives.find((point) => point.id === line.p2_id);
    return {
      id: line.id,
      length: Math.hypot(a.x - b.x, a.y - b.y),
      verticals: doc.primitives.filter((primitive) => primitive.type === 'vertical_l').length,
      undo: editor.undoStack.length,
    };
  });
  await selectLine(before.id);
  await applySketchConstraint('vertical');
  await wait(900);
  const after = await page.evaluate((lineId) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const line = doc.primitives.find((primitive) => primitive.id === lineId);
    const a = doc.primitives.find((point) => point.id === line.p1_id);
    const b = doc.primitives.find((point) => point.id === line.p2_id);
    return {
      length: Math.hypot(a.x - b.x, a.y - b.y),
      verticals: doc.primitives.filter((primitive) => primitive.type === 'vertical_l').length,
      undo: editor.undoStack.length,
      status: editor.getStatusText() ?? document.querySelector('#sketch-status')?.textContent ?? '',
    };
  }, before.id);
  assert(/退化|collapse|degenerate/i.test(after.status), `degenerate prompt: ${after.status}`);
  assert(Math.abs(after.length - before.length) < 1e-6, 'degenerate constraint changed the line');
  assert(after.verticals === before.verticals, 'degenerate constraint was added');
  assert(after.undo === before.undo, 'degenerate constraint left an undo entry');
});

await step('editor: dimensions open the value editor immediately and drive geometry', async () => {
  const points = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    const line = doc.primitives.find((primitive) => primitive.type === 'line');
    return [line.p1_id, line.p2_id];
  });
  await selectPoints(points);
  const before = await page.evaluate(() => ({
    dof: window.mcl_web.getSketchEditor().getDof(),
    undo: window.mcl_web.getSketchEditor().undoStack.length,
  }));
  await page.click('[data-sketch-dimension="distance"]');
  await wait(400);
  const opened = await page.evaluate(() => {
    const host = document.querySelector('#sketch-value-editor');
    const input = document.querySelector('#sketch-value-input');
    return {
      visible: host ? !host.hidden : false,
      focused: document.activeElement === input,
      value: input ? Number(input.value) : null,
      dof: window.mcl_web.getSketchEditor().getDof(),
      undo: window.mcl_web.getSketchEditor().undoStack.length,
    };
  });
  assert(opened.visible && opened.focused, 'value editor did not open immediately');
  assert(opened.value > 0, `measured dimension value ${opened.value}`);
  assert(before.dof !== null && opened.dof === before.dof - 1, 'dimension did not consume one DOF');
  // Accepting the measured value must not add a no-op undo step.
  await page.keyboard.press('Enter');
  await wait(250);
  const unchanged = await page.evaluate(() => ({
    undo: window.mcl_web.getSketchEditor().undoStack.length,
    visible: !document.querySelector('#sketch-value-editor')?.hidden,
  }));
  assert(!unchanged.visible, 'value editor stayed open after Enter');
  assert(unchanged.undo === opened.undo, 'accepting the measured value added undo');

  const dimensionAnchor = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const constraint = doc.primitives.find((primitive) => primitive.type === 'p2p_distance');
    const anchor = editor.constraintAnchor(constraint);
    return editor.sketchToScreen(anchor.x, anchor.y);
  });
  await page.mouse.click(dimensionAnchor.x, dimensionAnchor.y);
  await wait(200);
  const selectedDimension = await page.evaluate(
    () => window.mcl_web.getSketchEditor().constraintSelection.size,
  );
  assert(selectedDimension === 1, 'the dimension label could not be selected');
  await page.keyboard.press('Enter');
  await wait(250);
  await page.fill('#sketch-value-input', '60');
  await page.keyboard.press('Enter');
  await wait(900);
  const driven = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const constraint = doc.primitives.find((primitive) => primitive.type === 'p2p_distance');
    const a = doc.primitives.find((point) => point.id === constraint.p1_id);
    const b = doc.primitives.find((point) => point.id === constraint.p2_id);
    return {
      value: constraint.distance,
      measured: Math.hypot(a.x - b.x, a.y - b.y),
      dof: editor.getDof(),
      editorHidden: document.querySelector('#sketch-value-editor')?.hidden,
    };
  });
  assert(Math.abs(driven.value - 60) < 1e-6, `dimension value ${driven.value}`);
  assert(Math.abs(driven.measured - 60) < 1e-3, `driven length ${driven.measured}`);
  assert(driven.editorHidden !== false, 'value editor did not close');

  const dimensionBefore = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      dimensions: JSON.parse(editor.getScript()).primitives.filter(
        (primitive) => primitive.type === 'p2p_distance',
      ).length,
      undo: editor.undoStack.length,
    };
  });
  await selectPoints(points);
  await page.click('[data-sketch-dimension="distance"]');
  await wait(900);
  const duplicate = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      dimensions: JSON.parse(editor.getScript()).primitives.filter(
        (primitive) => primitive.type === 'p2p_distance',
      ).length,
      undo: editor.undoStack.length,
      status: editor.getStatusText() ?? document.querySelector('#sketch-status')?.textContent ?? '',
      editorVisible: !document.querySelector('#sketch-value-editor')?.hidden,
    };
  });
  assert(duplicate.dimensions === dimensionBefore.dimensions, 'duplicate dimension was added');
  assert(duplicate.undo === dimensionBefore.undo, 'rejected dimension left an undo entry');
  assert(/冗余|过定义|redundant|over-defined/i.test(duplicate.status), `duplicate dimension prompt: ${duplicate.status}`);
  assert(!duplicate.editorVisible, 'a rejected dimension opened the value editor');
});

await step('editor: conflicting constraint highlights existing constraints', async () => {
  const line = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return doc.primitives.find((primitive) => primitive.type === 'line').id;
  });
  const before = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return {
      verticals: doc.primitives.filter((primitive) => primitive.type === 'vertical_l').length,
      constraints: doc.primitives.filter(
        (primitive) =>
          primitive.type !== 'point' &&
          primitive.type !== 'line' &&
          primitive.type !== 'circle' &&
          primitive.type !== 'arc',
      ).length,
    };
  });
  await selectLine(line);
  await applySketchConstraint('vertical');
  await wait(1000);
  const state = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return {
      status: editor.getStatusText() ?? document.querySelector('#sketch-status')?.textContent ?? '',
      diagnostics: editor.getConstraintDiagnostics(),
      verticals: doc.primitives.filter((primitive) => primitive.type === 'vertical_l').length,
      constraints: doc.primitives.filter(
        (primitive) =>
          primitive.type !== 'point' &&
          primitive.type !== 'line' &&
          primitive.type !== 'circle' &&
          primitive.type !== 'arc',
      ).length,
    };
  });
  assert(/冲突|conflict/i.test(state.status), `conflict prompt: ${state.status}`);
  assert(state.diagnostics.conflicting.length > 0, 'conflicting constraints were not highlighted');
  assert(state.verticals === before.verticals, 'the rejected vertical constraint was kept');
  assert(state.constraints === before.constraints, 'the rejected conflict changed the constraint list');
});

await step('editor: point-on-object moves the point and keeps the target fixed', async () => {
  await page.click('[data-sketch-tool="point"]');
  const pointScreen = await canvasPoint(700, 430);
  await page.mouse.click(pointScreen.x, pointScreen.y);
  await page.click('[data-sketch-tool="select"]');
  await wait(400);
  const target = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const point = doc.primitives.filter((primitive) => primitive.type === 'point').at(-1);
    const line = doc.primitives.find((primitive) => primitive.type === 'line');
    const a = doc.primitives.find((item) => item.id === line.p1_id);
    const b = doc.primitives.find((item) => item.id === line.p2_id);
    return {
      pointId: point.id,
      lineId: line.id,
      a: { x: a.x, y: a.y },
      b: { x: b.x, y: b.y },
      lineScreen: editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2),
    };
  });
  await page.keyboard.down('Control');
  await page.mouse.click(target.lineScreen.x, target.lineScreen.y);
  await page.keyboard.up('Control');
  await wait(150);
  const enabled = await page.evaluate(
    () => !document.querySelector('[data-sketch-constraint="pointOn"]')?.disabled,
  );
  assert(enabled, 'point-on-object is not enabled for a point and a line');
  await applySketchConstraint('pointOn');
  await wait(900);
  const state = await page.evaluate(({ pointId, lineId }) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const point = doc.primitives.find((item) => item.id === pointId);
    const line = doc.primitives.find((item) => item.id === lineId);
    const a = doc.primitives.find((item) => item.id === line.p1_id);
    const b = doc.primitives.find((item) => item.id === line.p2_id);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distance =
      Math.abs((point.x - a.x) * dy - (point.y - a.y) * dx) / Math.hypot(dx, dy);
    return {
      a: { x: a.x, y: a.y },
      b: { x: b.x, y: b.y },
      distance,
      constraint: doc.primitives.some(
        (primitive) => primitive.type === 'point_on_line_pl',
      ),
      status: document.querySelector('#sketch-status')?.textContent ?? '',
    };
  }, target);
  assert(state.constraint, 'the point-on-line constraint was not created');
  assert(state.distance < 1e-3, `point is not on the line: ${state.distance}`);
  assert(
    Math.hypot(state.a.x - target.a.x, state.a.y - target.a.y) < 1e-6 &&
      Math.hypot(state.b.x - target.b.x, state.b.y - target.b.y) < 1e-6,
    'point-on-object moved the target line',
  );
  assert(!/冲突|conflict/i.test(state.status), `point-on-object conflict: ${state.status}`);
});

await step('editor: deleting and undoing a constraint refreshes DOF', async () => {
  const before = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const dimension = doc.primitives.find(
      (primitive) => primitive.type === 'p2p_distance',
    );
    editor.selection.clear();
    editor.constraintSelection = new Set([dimension.id]);
    editor.updateToolbar();
    document.querySelector('#sketch-canvas').focus();
    return {
      id: dimension.id,
      dof: editor.getDof(),
      dimensions: doc.primitives.filter(
        (primitive) => primitive.type === 'p2p_distance',
      ).length,
    };
  });
  await page.keyboard.press('Delete');
  await wait(900);
  const deleted = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      dof: editor.getDof(),
      dimensions: JSON.parse(editor.getScript()).primitives.filter(
        (primitive) => primitive.type === 'p2p_distance',
      ).length,
    };
  });
  assert(deleted.dimensions === before.dimensions - 1, 'Delete did not remove the dimension');
  assert(deleted.dof === before.dof + 1, `DOF after delete: ${deleted.dof}`);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await wait(900);
  const restored = await page.evaluate((dimensionId) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return {
      dof: editor.getDof(),
      dimensions: doc.primitives.filter(
        (primitive) => primitive.type === 'p2p_distance',
      ).length,
      restored: doc.primitives.some((primitive) => primitive.id === dimensionId),
    };
  }, before.id);
  assert(restored.restored && restored.dimensions === before.dimensions, 'undo did not restore the dimension');
  assert(restored.dof === before.dof, `DOF after undo: ${restored.dof}`);
});

await step('editor: drag keeps DOF diagnostics and fixing both endpoints reports fully constrained', async () => {
  await page.evaluate(() => window.mcl_web.getSketchEditor().close());
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
  await openSketch();
  await drawLine(500, 420, 760, 560);
  const initial = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return {
      dof: editor.getDof(),
      points: doc.primitives
        .filter((primitive) => primitive.type === 'point')
        .map((point) => ({ id: point.id, ...editor.sketchToScreen(point.x, point.y) })),
    };
  });
  assert(initial.dof === 4, `a free line should have 4 DOF, got ${initial.dof}`);
  const beforePoint = initial.points[1];
  await page.mouse.move(beforePoint.x, beforePoint.y);
  await page.mouse.down();
  await page.mouse.move(beforePoint.x + 40, beforePoint.y + 20, { steps: 5 });
  await page.mouse.up();
  await wait(900);
  const afterDrag = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const point = doc.primitives.filter((primitive) => primitive.type === 'point')[1];
    return {
      dof: editor.getDof(),
      status: document.querySelector('#sketch-status')?.textContent ?? '',
      point: { x: point.x, y: point.y },
    };
  });
  assert(afterDrag.dof === 4, `drag changed DOF to ${afterDrag.dof}`);
  assert(/欠约束|Under-constrained/.test(afterDrag.status), `status after drag: ${afterDrag.status}`);

  const pointIds = await page.evaluate(() =>
    JSON.parse(window.mcl_web.getSketchEditor().getScript())
      .primitives.filter((primitive) => primitive.type === 'point')
      .map((point) => point.id),
  );
  await selectPoints(pointIds);
  await applySketchConstraint('fix');
  await wait(900);
  const fixed = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      dof: editor.getDof(),
      status: document.querySelector('#sketch-status')?.textContent ?? '',
      solver: editor.getSolverStatus(),
    };
  });
  assert(fixed.dof === 0, `fixed endpoints left DOF ${fixed.dof}`);
  assert(fixed.solver === 'ok', `fixed endpoints solver ${fixed.solver}`);
  assert(/完全约束|Fully constrained/i.test(fixed.status), `fully constrained prompt: ${fixed.status}`);
  await closeSketch();
});

await step('editor: copy and mirror commands duplicate selected geometry', async () => {
  await openSketch();
  await drawLine(420, 360, 660, 360);
  const readDoc = () =>
    page.evaluate(() => JSON.parse(window.mcl_web.getSketchEditor().getScript()));
  const pointOf = (doc, id) => doc.primitives.find((item) => item.id === id);
  const linePoints = (doc, line) => [
    pointOf(doc, line.p1_id),
    pointOf(doc, line.p2_id),
  ];

  let doc = await readDoc();
  let lines = doc.primitives.filter((item) => item.type === 'line');
  assert(lines.length === 1, `expected one source line, got ${lines.length}`);
  const originalId = lines[0].id;
  const [beforeStart, beforeEnd] = linePoints(doc, lines[0]);

  await selectLine(originalId);
  await page.click('#sketch-copy');
  const copyBase = await canvasPoint(420, 360);
  const copyTarget = await canvasPoint(540, 480);
  await page.mouse.click(copyBase.x, copyBase.y);
  await page.mouse.click(copyTarget.x, copyTarget.y);
  await wait(800);

  doc = await readDoc();
  lines = doc.primitives.filter((item) => item.type === 'line');
  assert(lines.length === 2, `copy created ${lines.length - 1} lines`);
  const copyLine = lines.find((item) => item.id !== originalId);
  const [copyStart, copyEnd] = linePoints(doc, copyLine);
  const deltaStart = { x: copyStart.x - beforeStart.x, y: copyStart.y - beforeStart.y };
  const deltaEnd = { x: copyEnd.x - beforeEnd.x, y: copyEnd.y - beforeEnd.y };
  assert(
    Math.hypot(deltaStart.x, deltaStart.y) > 1e-3,
    'copy was not translated to the target point',
  );
  assert(
    Math.abs(deltaStart.x - deltaEnd.x) < 1e-6 &&
      Math.abs(deltaStart.y - deltaEnd.y) < 1e-6,
    `copy moved the endpoints differently: ${JSON.stringify({ deltaStart, deltaEnd })}`,
  );
  const copyStatus = await page.evaluate(
    () => document.querySelector('#sketch-status')?.textContent ?? '',
  );
  assert(/已复制|Copied/.test(copyStatus), `copy status: ${copyStatus}`);

  await page.click('#sketch-undo');
  await wait(800);
  doc = await readDoc();
  lines = doc.primitives.filter((item) => item.type === 'line');
  assert(lines.length === 1, `undo left ${lines.length} lines after copy`);

  // Mirror the same source line across a vertical sketch line.
  await drawLine(700, 300, 700, 600);
  await wait(600);
  doc = await readDoc();
  lines = doc.primitives.filter((item) => item.type === 'line');
  assert(lines.length === 2, `expected source + axis, got ${lines.length}`);
  const axis = lines.find((item) => item.id !== originalId);
  await selectLine(originalId);
  await page.click('#sketch-mirror');
  const axisPoint = await page.evaluate((axisId) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const line = doc.primitives.find((item) => item.id === axisId);
    const a = doc.primitives.find((item) => item.id === line.p1_id);
    const b = doc.primitives.find((item) => item.id === line.p2_id);
    return editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2);
  }, axis.id);
  await page.mouse.click(axisPoint.x, axisPoint.y);
  await wait(900);

  doc = await readDoc();
  lines = doc.primitives.filter((item) => item.type === 'line');
  assert(lines.length === 3, `mirror left ${lines.length} lines`);
  const mirrored = lines.find(
    (item) => item.id !== originalId && item.id !== axis.id,
  );
  const [axisStart, axisEnd] = linePoints(doc, axis);
  const axisLength = Math.hypot(
    axisEnd.x - axisStart.x,
    axisEnd.y - axisStart.y,
  );
  const ux = (axisEnd.x - axisStart.x) / axisLength;
  const uy = (axisEnd.y - axisStart.y) / axisLength;
  const reflect = (point) => {
    const dx = point.x - axisStart.x;
    const dy = point.y - axisStart.y;
    const projection = dx * ux + dy * uy;
    return {
      x: axisStart.x + 2 * projection * ux - dx,
      y: axisStart.y + 2 * projection * uy - dy,
    };
  };
  const [mirrorStart, mirrorEnd] = linePoints(doc, mirrored);
  const expectedStart = reflect(beforeStart);
  const expectedEnd = reflect(beforeEnd);
  assert(
    Math.hypot(mirrorStart.x - expectedStart.x, mirrorStart.y - expectedStart.y) <
      1e-4 &&
      Math.hypot(mirrorEnd.x - expectedEnd.x, mirrorEnd.y - expectedEnd.y) < 1e-4,
    `mirrored line is at the wrong position: ${JSON.stringify({
      expectedStart,
      expectedEnd,
      mirrorStart,
      mirrorEnd,
    })}`,
  );
  const mirrorStatus = await page.evaluate(
    () => document.querySelector('#sketch-status')?.textContent ?? '',
  );
  assert(/已镜像|Mirrored/.test(mirrorStatus), `mirror status: ${mirrorStatus}`);

  await page.click('#sketch-undo');
  await wait(800);
  doc = await readDoc();
  lines = doc.primitives.filter((item) => item.type === 'line');
  assert(lines.length === 2, `undo left ${lines.length} lines after mirror`);
  await closeSketch();
});

await step('editor: a single selected line accepts a distance dimension', async () => {
  await closeSketch();
  await openSketch();
  await drawLine(480, 360, 760, 360);
  await wait(450);
  const source = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const line = doc.primitives.find((item) => item.type === 'line');
    const a = doc.primitives.find((item) => item.id === line.p1_id);
    const b = doc.primitives.find((item) => item.id === line.p2_id);
    return {
      id: line.id,
      p1: line.p1_id,
      p2: line.p2_id,
      length: Math.hypot(a.x - b.x, a.y - b.y),
    };
  });
  await selectLine(source.id);
  await page.waitForFunction(
    () => !document.querySelector('[data-sketch-dimension="distance"]')?.disabled,
    null,
    { timeout: 4000 },
  );
  await page.click('[data-sketch-dimension="distance"]');
  await wait(450);
  const added = await page.evaluate((expected) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const dimension = doc.primitives.find(
      (item) =>
        item.type === 'p2p_distance' &&
        ((item.p1_id === expected.p1 && item.p2_id === expected.p2) ||
          (item.p1_id === expected.p2 && item.p2_id === expected.p1)),
    );
    const input = document.querySelector('#sketch-value-input');
    return {
      constraint: dimension ?? null,
      editorVisible: !document.querySelector('#sketch-value-editor')?.hidden,
      editorValue: input ? Number(input.value) : null,
    };
  }, source);
  assert(added.constraint, 'selecting one line did not add a distance dimension');
  assert(
    Math.abs(added.constraint.distance - source.length) < 1e-4,
    `line length dimension measured ${added.constraint.distance}, expected ${source.length}`,
  );
  assert(added.editorVisible && added.editorValue > 0, 'line dimension did not open its value editor');
  await page.fill('#sketch-value-input', '150');
  await page.keyboard.press('Enter');
  await wait(900);
  const driven = await page.evaluate((expected) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const a = doc.primitives.find((item) => item.id === expected.p1);
    const b = doc.primitives.find((item) => item.id === expected.p2);
    const constraint = doc.primitives.find((item) => item.type === 'p2p_distance');
    return {
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      value: constraint?.distance,
      status: editor.getSolverStatus(),
      editorHidden: document.querySelector('#sketch-value-editor')?.hidden,
    };
  }, source);
  assert(
    Math.abs(driven.distance - 150) < 1e-3 && Math.abs(driven.value - 150) < 1e-6,
    `line length dimension did not drive the line: ${JSON.stringify(driven)}`,
  );
  assert(driven.editorHidden !== false, 'value editor stayed open after editing the line length');
  await closeSketch();
});

await step('editor: rectangular and circular arrays duplicate selected geometry', async () => {
  await closeSketch();
  await openSketch();
  await drawLine(500, 360, 620, 360);
  await wait(450);
  const readDoc = () =>
    page.evaluate(() => JSON.parse(window.mcl_web.getSketchEditor().getScript()));
  const initial = await readDoc();
  const sourceLine = initial.primitives.find((item) => item.type === 'line');
  assert(sourceLine, 'array source line is missing');
  const sourcePoint = (doc, id) => doc.primitives.find((item) => item.id === id);
  const initialA = sourcePoint(initial, sourceLine.p1_id);
  const initialB = sourcePoint(initial, sourceLine.p2_id);
  const initialOrigin = { x: initialA.x, y: initialA.y };

  await selectLine(sourceLine.id);
  await page.click('#sketch-array-rect');
  await page.waitForFunction(
    () => !document.querySelector('#sketch-array-panel')?.hidden,
    null,
    { timeout: 3000 },
  );
  await page.fill('#sketch-array-cols', '3');
  await page.fill('#sketch-array-rows', '2');
  await page.fill('#sketch-array-dx', '45');
  await page.fill('#sketch-array-dy', '35');
  await page.click('#sketch-array-apply');
  await wait(1200);
  const rectDoc = await readDoc();
  const rectLines = rectDoc.primitives.filter((item) => item.type === 'line');
  assert(
    rectLines.length === 6,
    `rectangular array created ${rectLines.length} line(s) instead of 6`,
  );
  const rectOffsets = rectLines.map((line) => {
    const a = sourcePoint(rectDoc, line.p1_id);
    return `${Math.round((a.x - initialOrigin.x) / 45)},${Math.round((a.y - initialOrigin.y) / 35)}`;
  });
  for (const expected of ['0,0', '1,0', '2,0', '0,1', '1,1', '2,1']) {
    assert(rectOffsets.includes(expected), `rectangular array is missing offset ${expected}`);
  }
  const rectStatus = await page.evaluate(
    () => document.querySelector('#sketch-status')?.textContent ?? '',
  );
  assert(/矩形阵列|rectangular/i.test(rectStatus), `rectangular array status: ${rectStatus}`);

  await page.click('#sketch-undo');
  await wait(900);
  const afterUndo = await readDoc();
  assert(
    afterUndo.primitives.filter((item) => item.type === 'line').length === 1,
    'undo did not restore a single line after rectangular array',
  );

  await selectLine(sourceLine.id);
  await page.click('#sketch-array-circle');
  await page.waitForFunction(
    () => !document.querySelector('#sketch-array-panel')?.hidden,
    null,
    { timeout: 3000 },
  );
  await page.fill('#sketch-array-count', '4');
  await page.fill('#sketch-array-angle', '360');
  const pickCenter = await canvasPoint(420, 520);
  await page.mouse.click(pickCenter.x, pickCenter.y);
  await wait(250);
  const pickedCenter = await page.evaluate(() => ({
    hidden: document.querySelector('#sketch-array-panel')?.hidden,
    cx: Number(document.querySelector('#sketch-array-cx')?.value),
    cy: Number(document.querySelector('#sketch-array-cy')?.value),
    status: document.querySelector('#sketch-status')?.textContent ?? '',
  }));
  assert(pickedCenter.hidden === false, 'picking a center closed the circular array panel');
  assert(
    Number.isFinite(pickedCenter.cx) && Number.isFinite(pickedCenter.cy),
    `picked center is invalid: ${JSON.stringify(pickedCenter)}`,
  );
  assert(/阵列中心|Array center/.test(pickedCenter.status), `center pick status: ${pickedCenter.status}`);
  await page.click('#sketch-array-apply');
  await wait(1400);
  const circleDoc = await readDoc();
  const circleLines = circleDoc.primitives.filter((item) => item.type === 'line');
  assert(
    circleLines.length === 4,
    `circular array created ${circleLines.length} line(s) instead of 4`,
  );
  const vertical = circleLines.some((line) => {
    const a = sourcePoint(circleDoc, line.p1_id);
    const b = sourcePoint(circleDoc, line.p2_id);
    return Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) > 1e-3;
  });
  assert(vertical, 'circular array did not rotate a copy by 90 degrees');
  const radii = (line) => {
    const a = sourcePoint(circleDoc, line.p1_id);
    const b = sourcePoint(circleDoc, line.p2_id);
    return [
      Math.hypot(a.x - pickedCenter.cx, a.y - pickedCenter.cy),
      Math.hypot(b.x - pickedCenter.cx, b.y - pickedCenter.cy),
    ].sort((left, right) => left - right);
  };
  const baseRadii = radii(circleLines[0]);
  assert(
    circleLines.every((line) => {
      const current = radii(line);
      return (
        Math.abs(current[0] - baseRadii[0]) < 1e-2 &&
        Math.abs(current[1] - baseRadii[1]) < 1e-2
      );
    }),
    `circular array copies are not rotated about the picked center: ${JSON.stringify({ pickedCenter, baseRadii })}`,
  );
  const circleState = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return {
      status: editor.getSolverStatus(),
      diagnostics: editor.getConstraintDiagnostics(),
      text: document.querySelector('#sketch-status')?.textContent ?? '',
    };
  });
  assert(circleState.status === 'ok', `circular array solver status: ${circleState.status}`);
  assert(
    circleState.diagnostics.conflicting.length === 0 &&
      circleState.diagnostics.redundant.length === 0,
    `circular array copied invalid orientation constraints: ${JSON.stringify(circleState.diagnostics)}`,
  );
  assert(/环形阵列|circular/i.test(circleState.text), `circular array status: ${circleState.text}`);

  await page.click('#sketch-undo');
  await wait(900);
  const finalDoc = await readDoc();
  assert(
    finalDoc.primitives.filter((item) => item.type === 'line').length === 1,
    'undo did not restore a single line after circular array',
  );
  await closeSketch();
});

console.log('\n=== CONSOLE / PAGE ERRORS ===');
if (errors.length === 0) console.log('none');
else for (const error of errors) console.log(error);

await browser.close();
await server.close();
process.exit(errors.length ? 1 : 0);
