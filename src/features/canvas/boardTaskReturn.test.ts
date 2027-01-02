import assert from 'node:assert/strict';
import test from 'node:test';
import type { KeyboardEvent } from 'react';
import { onBoardKeyDown, type BoardKeyActions } from './boardKeyDown';
import { SELECT_MODE } from './canvasState';

Object.assign(globalThis, { HTMLElement: class {}, SVGElement: class {} });

function press(actions: BoardKeyActions) {
  const target = new EventTarget();
  let prevented = false;
  const event = {
    key: 'Escape',
    target,
    currentTarget: target,
    preventDefault: () => {
      prevented = true;
    },
  } as unknown as KeyboardEvent<HTMLDivElement>;
  onBoardKeyDown(event, actions);
  return prevented;
}

function actions(overrides: Partial<BoardKeyActions> = {}): BoardKeyActions {
  return {
    interaction: SELECT_MODE,
    order: [],
    dispatch: () => {},
    cancel: () => false,
    annotationKey: () => false,
    editKey: () => false,
    zoom: () => {},
    setMode: () => {},
    holdSpace: () => {},
    pan: () => {},
    nudge: () => {},
    removeSelection: () => false,
    history: () => false,
    focusBoard: () => {},
    focusLabel: () => {},
    tagFrames: undefined,
    ...overrides,
  };
}

test('board gives an idle Escape to a task return only when there is an origin', () => {
  assert.equal(press(actions()), true);
  assert.equal(press(actions({ returnToTask: true })), false);
});

test('board consumes Escape for a gesture, selected frame, or active mode before task return', () => {
  assert.equal(press(actions({ returnToTask: true, cancel: () => true })), true);
  assert.equal(
    press(
      actions({ returnToTask: true, interaction: { ...SELECT_MODE, selectedFrameIds: ['frame'] } }),
    ),
    true,
  );
  assert.equal(
    press(actions({ returnToTask: true, interaction: { ...SELECT_MODE, mode: 'edit' } })),
    true,
  );
});
