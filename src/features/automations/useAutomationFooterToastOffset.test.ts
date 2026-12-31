import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTOMATION_EDITOR_FOOTER_OFFSET_VAR,
  bindAutomationFooterToastOffset,
  computeFooterToastOffsetPx,
} from './useAutomationFooterToastOffset';

function createFakeTarget(clientHeight: number) {
  const properties = new Map<string, string>();
  return {
    clientHeight,
    properties,
    style: {
      setProperty(name: string, value: string) {
        properties.set(name, value);
      },
      removeProperty(name: string) {
        properties.delete(name);
      },
    },
  };
}

test('computeFooterToastOffsetPx measures footer clearance and ignores collapsed or off-screen rects', () => {
  assert.equal(computeFooterToastOffsetPx({ width: 448, height: 88, top: 812 }, 900), 88);
  assert.equal(computeFooterToastOffsetPx({ width: 392, height: 112.4, top: 487.2 }, 600), 113);
  assert.equal(computeFooterToastOffsetPx({ width: 448, height: 950, top: -50 }, 900), 900);
  assert.equal(computeFooterToastOffsetPx({ width: 0, height: 0, top: 0 }, 900), null);
  assert.equal(computeFooterToastOffsetPx({ width: 448, height: 88, top: 920 }, 900), null);
  assert.equal(computeFooterToastOffsetPx({ width: 448, height: 88, top: 500 }, 0), null);
});

test('bindAutomationFooterToastOffset tracks footer and viewport resizes and cleans up on unmount', () => {
  let rect = { width: 448, height: 88, top: 812 };
  const target = createFakeTarget(900);
  let onFooterResize: (() => void) | null = null;
  let onViewportResize: (() => void) | null = null;
  let disconnected = false;
  let unsubscribedResize = false;

  const cleanup = bindAutomationFooterToastOffset({ getBoundingClientRect: () => rect }, target, {
    createResizeObserver(callback) {
      onFooterResize = callback;
      return {
        observe() {},
        disconnect() {
          disconnected = true;
        },
      };
    },
    subscribeViewportResize(callback) {
      onViewportResize = callback;
      return () => {
        unsubscribedResize = true;
      };
    },
  });

  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '88px');

  // Wrapped validation grows the footer taller.
  rect = { width: 392, height: 124, top: 776 };
  onFooterResize?.();
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '124px');

  // Viewport shrinks vertically while footer stays pinned to the bottom.
  target.clientHeight = 600;
  rect = { width: 392, height: 124, top: 476 };
  onViewportResize?.();
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '124px');

  // Validation clears so the footer shrinks.
  rect = { width: 392, height: 64, top: 536 };
  onFooterResize?.();
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '64px');

  // Hidden/collapsed footer removes the property instead of setting full viewport height.
  rect = { width: 0, height: 0, top: 0 };
  onFooterResize?.();
  assert.equal(target.properties.has(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), false);

  rect = { width: 448, height: 88, top: 512 };
  onFooterResize?.();
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '88px');

  cleanup();
  assert.equal(disconnected, true);
  assert.equal(unsubscribedResize, true);
  assert.equal(target.properties.has(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), false);
});

test('stale instance cleanup does not erase a newer automation editor footer offset', () => {
  const target = createFakeTarget(900);
  let onFirstResize: (() => void) | null = null;

  const cleanupFirst = bindAutomationFooterToastOffset(
    { getBoundingClientRect: () => ({ width: 448, height: 88, top: 812 }) },
    target,
    {
      createResizeObserver(callback) {
        onFirstResize = callback;
        return { observe() {}, disconnect() {} };
      },
      subscribeViewportResize: () => () => {},
    },
  );
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '88px');

  const cleanupSecond = bindAutomationFooterToastOffset(
    { getBoundingClientRect: () => ({ width: 448, height: 116, top: 784 }) },
    target,
    {
      createResizeObserver: () => ({ observe() {}, disconnect() {} }),
      subscribeViewportResize: () => () => {},
    },
  );
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '116px');

  // A late resize callback or cleanup from the first instance must not clobber the second.
  onFirstResize?.();
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '116px');

  cleanupFirst();
  assert.equal(target.properties.get(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), '116px');

  cleanupSecond();
  assert.equal(target.properties.has(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR), false);
});
