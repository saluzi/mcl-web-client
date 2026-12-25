/**
 * GLB/glTF reference-model animation smoke test.
 *
 * Starts Vite on port 5223 and drives headless Edge: uploads generated GLB
 * models with two animation clips, then verifies autoplay, timeline/play/pause
 * inspector controls, animated bounds + selection highlight, snapshots at the
 * current pose, clip switching, speed/loop persistence, triangle-mode dynamic
 * overlays, reload/undo restoration and duplicate clip-name handling via
 * clipIndex.
 */
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import {
  makeAnimatedGlb,
  makeMorphGlb,
  makeSkinnedGlb,
} from './fixtures/animated-glb.mjs';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 5223;

let viteServer = null;
let browser = null;
let exitCode = 0;
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

try {
  viteServer = await createServer({
    server: { port: PORT, strictPort: true },
    logLevel: 'error',
  });
  await viteServer.listen();
  browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
  });
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.mcl_web && window.mcl_web.ready, null, {
    timeout: 120000,
  });
  await page.waitForTimeout(300);
  await page.setInputFiles('#upload-three-model', {
    name: 'anim.glb',
    mimeType: 'model/gltf-binary',
    buffer: makeAnimatedGlb(),
  });
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((n) => n.type === 'three-model' && n.name === 'anim'),
    null,
    { timeout: 30000 },
  );
  const nodeId = await page.evaluate(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((n) => n.type === 'three-model' && n.name === 'anim').id,
  );
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.hasAnimations === true,
    nodeId,
    { timeout: 30000 },
  );
  // Add a static reference triangle far to the left so snapshots have a fixed
  // frame of reference and the moving triangle visibly changes pose.
  await page.setInputFiles('#upload-three-model', {
    name: 'static.obj',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'o tri\nv -30 0 0\nv -20 0 0\nv -30 10 0\nf 1 2 3\n',
    ),
  });
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((n) => n.type === 'three-model' && n.name === 'static'),
    null,
    { timeout: 30000 },
  );
  const staticId = await page.evaluate(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((n) => n.type === 'three-model' && n.name === 'static').id,
  );
  await page.waitForFunction(
    (id) => window.mcl_web.viewer.getReferenceScene(id) !== null,
    staticId,
    { timeout: 30000 },
  );
  await page.locator(`[data-node-id="${nodeId}"]`).click();
  await page.waitForFunction(
    (id) => window.mcl_web.getSelectedNode()?.id === id,
    nodeId,
    { timeout: 10000 },
  );
  const getState = (id = nodeId) =>
    page.evaluate((nodeId) => window.mcl_web.getReferenceAnimationState(nodeId), id);
  const meshMetrics = (id = nodeId) =>
    page.evaluate((nodeId) => {
      const ref = window.mcl_web.viewer.getReferenceScene(nodeId);
      ref.group.updateMatrixWorld(true);
      let mesh = null;
      ref.group.traverse((o) => {
        if (o.isMesh) mesh = o;
      });
      return mesh
        ? {
            x: mesh.matrixWorld.elements[12],
            sx: Math.hypot(
              mesh.matrixWorld.elements[0],
              mesh.matrixWorld.elements[1],
              mesh.matrixWorld.elements[2],
            ),
          }
        : null;
    }, id);
  const highlightCenterX = () =>
    page.evaluate((nodeId) => {
      const visual = window.mcl_web.viewer.scene.children.find(
        (object) =>
          object.userData?.mclReferenceHighlight === 'selection' &&
          object.userData?.mclReferenceNodeId === nodeId,
      );
      return visual ? { x: visual.position.x, visible: visual.visible } : null;
    }, nodeId);
  const capturePose = () =>
    page.evaluate(
      ({ nodeId, staticId }) => {
        const captures = window.mcl_web.viewer.captureModelViews({
          bodyIds: [],
          referenceSceneIds: [nodeId, staticId],
          views: [{ view: 'front', label: 'front' }],
          size: 256,
          showLabels: false,
        });
        return captures?.[0]?.dataUrl ?? '';
      },
      { nodeId, staticId },
    );

  const initial = await getState();
  assert(initial.hasAnimations, 'no animations detected');
  assert(initial.clips.length === 2, `clips ${initial.clips.length}`);
  assert(initial.activeClipName === 'Move', `active clip ${initial.activeClipName}`);
  assert(initial.playing === true, 'animation should autoplay');
  assert(initial.loop === true && initial.speed === 1, 'default loop/speed wrong');

  // The tree click selects the animated node, so the inspector and highlight exist.
  const selected = await page.evaluate(() => window.mcl_web.getSelectedNode()?.id ?? '');
  assert(selected === nodeId, `animated node was not selected (${selected})`);
  const readout1 = await page
    .locator('#inspector [data-insp-animation-readout]')
    .textContent();
  await page.waitForTimeout(350);
  const moving = await getState();
  assert(moving.currentTime > 0.1, `animation did not advance: ${moving.currentTime}`);
  const readout2 = await page
    .locator('#inspector [data-insp-animation-readout]')
    .textContent();
  assert(readout1 !== readout2, 'inspector animation readout did not update');
  const m1 = await meshMetrics();
  assert(m1.x > 0.5, `mesh did not move: x=${m1.x}`);

  // Pause via the inspector control; bounds/highlight freeze with the pose.
  const pauseButton = page.locator('#inspector [data-insp-animation="toggle"]');
  assert((await pauseButton.count()) === 1, 'inspector animation toggle missing');
  await pauseButton.click();
  const paused = await getState();
  assert(paused.playing === false, 'toggle did not pause');
  const pausedTime = paused.currentTime;
  await page.waitForTimeout(200);
  const stillPaused = await getState();
  assert(Math.abs(stillPaused.currentTime - pausedTime) < 0.01, 'paused animation advanced');
  await pauseButton.click();
  await page.waitForTimeout(150);
  const resumed = await getState();
  assert(resumed.playing === true, 'toggle did not resume');

  // Seek while paused to 0.5 => translation x=2.5; highlight box follows bounds.
  await page.evaluate((id) => window.mcl_web.pauseReferenceAnimation(id), nodeId);
  await page.evaluate((id) => window.mcl_web.seekReferenceAnimation(id, 0.5), nodeId);
  const atHalf = await getState();
  assert(Math.abs(atHalf.currentTime - 0.5) < 0.02, `seek time ${atHalf.currentTime}`);
  await page.waitForTimeout(100);
  const mHalf = await meshMetrics();
  assert(Math.abs(mHalf.x - 2.5) < 0.15, `seek position ${mHalf.x}`);
  const highlightHalf = await highlightCenterX();
  assert(
    highlightHalf?.visible &&
      Math.abs(highlightHalf.x - (mHalf.x + 5)) < 0.5,
    `selection highlight did not follow animated bounds: ${JSON.stringify(highlightHalf)}`,
  );
  const poseHalf = await capturePose();
  await page.evaluate((id) => window.mcl_web.seekReferenceAnimation(id, 0.9), nodeId);
  await page.waitForTimeout(60);
  const poseLate = await capturePose();
  assert(
    poseHalf.startsWith('data:image/png;base64,') &&
      poseLate.startsWith('data:image/png;base64,') &&
      poseHalf !== poseLate,
    'snapshot did not capture the current animation pose',
  );
  await page.evaluate((id) => window.mcl_web.playReferenceAnimation(id), nodeId);

  // Switch clip through the inspector; script config updates with clipIndex.
  await page.selectOption('#inspector [data-insp-animation="clip"]', '1');
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.activeClipName === 'Grow',
    nodeId,
    { timeout: 10000 },
  );
  const clipState = await getState();
  assert(clipState.activeClipName === 'Grow' && clipState.playing, 'clip switch failed');
  const script1 = JSON.parse(
    await page.evaluate(
      (id) => window.mcl_web.getTreeModel().getScriptNode(id).script,
      nodeId,
    ),
  );
  assert(
    script1.animation.clip === 'Grow' && script1.animation.clipIndex === 1,
    `script clip ${JSON.stringify(script1.animation)}`,
  );
  await page.waitForTimeout(200);
  const mGrow = await meshMetrics();
  assert(mGrow.sx > 1.02, `scale animation did not grow: ${mGrow.sx}`);

  // Speed and loop controls persist in the node script.
  await page.fill('#inspector [data-insp-animation="speed"]', '2');
  await page.locator('#inspector [data-insp-animation="speed"]').dispatchEvent('change');
  await page.uncheck('#inspector [data-insp-animation="loop"]');
  await page.waitForTimeout(150);
  const script2 = JSON.parse(
    await page.evaluate(
      (id) => window.mcl_web.getTreeModel().getScriptNode(id).script,
      nodeId,
    ),
  );
  assert(
    script2.animation.speed === 2 && script2.animation.loop === false,
    `script animation ${JSON.stringify(script2.animation)}`,
  );
  const state2 = await getState();
  assert(state2.speed === 2 && state2.loop === false, 'runtime speed/loop wrong');

  // Display mode triangles overlay still exists for the animated model.
  await page.evaluate(() => window.mcl_web.setRenderMode('triangles'));
  const overlay = await page.evaluate((id) => {
    const ref = window.mcl_web.viewer.getReferenceScene(id);
    let found = null;
    ref.group.traverse((o) => {
      if (o.userData?.mclReferenceOverlay) found = o.visible;
    });
    return found;
  }, nodeId);
  assert(overlay === true, 'triangle overlay missing for animated model');
  await page.evaluate(() => window.mcl_web.setRenderMode('solid'));

  // Morph-target animation refreshes bounds and dynamic triangle overlays.
  await page.setInputFiles('#upload-three-model', {
    name: 'morph.glb',
    mimeType: 'model/gltf-binary',
    buffer: makeMorphGlb(),
  });
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((n) => n.type === 'three-model' && n.name === 'morph'),
    null,
    { timeout: 30000 },
  );
  const morphId = await page.evaluate(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((n) => n.type === 'three-model' && n.name === 'morph').id,
  );
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.hasAnimations === true,
    morphId,
    { timeout: 30000 },
  );
  await page.evaluate((id) => window.mcl_web.pauseReferenceAnimation(id), morphId);
  await page.evaluate(() => window.mcl_web.setRenderMode('triangles'));
  const morphProbe = () =>
    page.evaluate((id) => {
      const ref = window.mcl_web.viewer.getReferenceScene(id);
      ref.group.updateMatrixWorld(true);
      const bounds = ref.computeBounds();
      let mesh = null;
      let overlayMaxX = -Infinity;
      ref.group.traverse((o) => {
        if (o.isMesh) mesh = o;
        if (o.userData?.mclReferenceOverlay) {
          const pos = o.geometry?.getAttribute('position');
          if (pos) {
            for (let index = 0; index < pos.count; index += 1) {
              overlayMaxX = Math.max(overlayMaxX, pos.getX(index));
            }
          }
        }
      });
      return {
        width: bounds ? bounds.max.x - bounds.min.x : 0,
        radius: mesh?.geometry?.boundingSphere?.radius ?? 0,
        overlayMaxX,
        state: window.mcl_web.getReferenceAnimationState(id),
      };
    }, morphId);
  await page.evaluate((id) => window.mcl_web.seekReferenceAnimation(id, 0), morphId);
  await page.waitForTimeout(100);
  const morph0 = await morphProbe();
  assert(morph0.state.activeClipName === 'Morph', `morph clip ${morph0.state.activeClipName}`);
  assert(morph0.width < 12, `morph base width ${morph0.width}`);
  assert(morph0.overlayMaxX < 12, `morph base overlay ${morph0.overlayMaxX}`);
  await page.evaluate((id) => window.mcl_web.seekReferenceAnimation(id, 1), morphId);
  await page.waitForTimeout(100);
  const morph1 = await morphProbe();
  assert(morph1.width > 18, `morph bounds did not grow: ${morph1.width}`);
  assert(morph1.radius > morph0.radius + 1, 'morph geometry bounding sphere was not refreshed');
  assert(morph1.overlayMaxX > 18, `morph dynamic overlay did not follow pose: ${morph1.overlayMaxX}`);
  await page.evaluate(() => window.mcl_web.setRenderMode('solid'));

  // Skinned-mesh animation refreshes bounds and dynamic triangle overlays.
  await page.setInputFiles('#upload-three-model', {
    name: 'skin.glb',
    mimeType: 'model/gltf-binary',
    buffer: makeSkinnedGlb(),
  });
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((n) => n.type === 'three-model' && n.name === 'skin'),
    null,
    { timeout: 30000 },
  );
  const skinId = await page.evaluate(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((n) => n.type === 'three-model' && n.name === 'skin').id,
  );
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.hasAnimations === true,
    skinId,
    { timeout: 30000 },
  );
  await page.evaluate((id) => window.mcl_web.pauseReferenceAnimation(id), skinId);
  await page.evaluate(() => window.mcl_web.setRenderMode('triangles'));
  const skinProbe = () =>
    page.evaluate((id) => {
      const ref = window.mcl_web.viewer.getReferenceScene(id);
      ref.group.updateMatrixWorld(true);
      const bounds = ref.computeBounds();
      let mesh = null;
      let overlayMinX = Infinity;
      ref.group.traverse((o) => {
        if (o.isSkinnedMesh || o.isMesh) mesh = o;
        if (o.userData?.mclReferenceOverlay) {
          const pos = o.geometry?.getAttribute('position');
          if (pos) {
            for (let index = 0; index < pos.count; index += 1) {
              overlayMinX = Math.min(overlayMinX, pos.getX(index));
            }
          }
        }
      });
      return {
        width: bounds ? bounds.max.x - bounds.min.x : 0,
        overlayMinX,
        isSkinned: Boolean(mesh?.isSkinnedMesh),
        state: window.mcl_web.getReferenceAnimationState(id),
      };
    }, skinId);
  await page.evaluate((id) => window.mcl_web.seekReferenceAnimation(id, 0), skinId);
  await page.waitForTimeout(100);
  const skin0 = await skinProbe();
  assert(
    skin0.isSkinned && skin0.state.activeClipName === 'Spin',
    `skinned clip/model ${JSON.stringify(skin0)}`,
  );
  assert(skin0.width < 12 && skin0.overlayMinX > -1, `skinned base pose wrong: ${JSON.stringify(skin0)}`);
  await page.evaluate((id) => window.mcl_web.seekReferenceAnimation(id, 0.5), skinId);
  await page.waitForTimeout(100);
  const skin1 = await skinProbe();
  assert(skin1.width > 13, `skinned bounds did not rotate: ${skin1.width}`);
  assert(
    skin1.overlayMinX < -5,
    `skinned dynamic overlay did not follow pose: ${skin1.overlayMinX}`,
  );
  await page.evaluate(() => window.mcl_web.setRenderMode('solid'));

  // Duplicate clip names still resolve by clipIndex after a reload.
  const dupGlb = makeAnimatedGlb({ clipNames: ['Same', 'Same'] });
  await page.setInputFiles('#upload-three-model', {
    name: 'dup.glb',
    mimeType: 'model/gltf-binary',
    buffer: dupGlb,
  });
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((n) => n.type === 'three-model' && n.name === 'dup'),
    null,
    { timeout: 30000 },
  );
  const dupId = await page.evaluate(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((n) => n.type === 'three-model' && n.name === 'dup').id,
  );
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.hasAnimations === true,
    dupId,
    { timeout: 30000 },
  );
  assert(
    (await page.evaluate(() => window.mcl_web.getSelectedNode()?.id ?? '')) === dupId,
    'duplicate-clip node was not selected',
  );
  await page.selectOption('#inspector [data-insp-animation="clip"]', '1');
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.activeClipIndex === 1,
    dupId,
    { timeout: 10000 },
  );
  const dupScript = JSON.parse(
    await page.evaluate(
      (id) => window.mcl_web.getTreeModel().getScriptNode(id).script,
      dupId,
    ),
  );
  assert(
    dupScript.animation.clip === 'Same' && dupScript.animation.clipIndex === 1,
    `duplicate clip config ${JSON.stringify(dupScript.animation)}`,
  );
  await page.waitForTimeout(250);
  const dupMetrics = await meshMetrics(dupId);
  assert(dupMetrics.sx > 1.02, `duplicate clip index did not select Grow: ${dupMetrics.sx}`);

  // Reload: persisted scripts restore model, clips, speed and loop config.
  await page.waitForTimeout(250);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.mcl_web && window.mcl_web.ready, null, {
    timeout: 120000,
  });
  const restoredIds = await page.evaluate(() => {
    const roots = window.mcl_web.getTreeModel().roots();
    return {
      anim:
        roots.find((n) => n.type === 'three-model' && n.name === 'anim')?.id ?? '',
      dup: roots.find((n) => n.type === 'three-model' && n.name === 'dup')?.id ?? '',
    };
  });
  assert(restoredIds.anim && restoredIds.dup, 'animated nodes were not restored after reload');
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.hasAnimations === true,
    restoredIds.anim,
    { timeout: 30000 },
  );
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.hasAnimations === true,
    restoredIds.dup,
    { timeout: 30000 },
  );
  const restored = await getState(restoredIds.anim);
  assert(restored.activeClipIndex === 1 && restored.activeClipName === 'Grow', `restored clip ${restored.activeClipName}`);
  assert(restored.speed === 2 && restored.loop === false, 'restored config wrong');
  const restoredDup = await getState(restoredIds.dup);
  assert(
    restoredDup.activeClipIndex === 1 && restoredDup.activeClipName === 'Same',
    `restored duplicate clip ${JSON.stringify(restoredDup)}`,
  );

  // Undo/redo speed config through the public API restores the previous config.
  await page.evaluate(
    (id) => window.mcl_web.setReferenceAnimationSpeed(id, 0.5),
    restoredIds.anim,
  );
  await page.waitForTimeout(150);
  await page.evaluate(() => window.mcl_web.undo());
  await page.waitForFunction(
    (id) => window.mcl_web.getReferenceAnimationState(id)?.speed === 2,
    restoredIds.anim,
    { timeout: 30000 },
  );

  console.log('errors', errors);
  console.log('PASS');
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (viteServer) await viteServer.close();
}
process.exit(exitCode);