import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskCanvasReturn } from './taskCanvasReturn';

test('a canvas opened from a task returns once to its task and design trigger', () => {
  const navigation = new TaskCanvasReturn();
  navigation.open({ projectId: 'project', taskId: 'task', canvasId: 'design', sessionId: 'chat' });
  assert.deepEqual(navigation.take('chat', 'design', ['task']), {
    projectId: 'project',
    taskId: 'task',
    triggerId: 'basis:canvas:design',
  });
  assert.equal(navigation.take('chat', 'design', ['task']), null);
});

test('a removed task returns to the project task list', () => {
  const navigation = new TaskCanvasReturn();
  navigation.open({ projectId: 'project', taskId: 'task', canvasId: 'design', sessionId: 'chat' });
  assert.deepEqual(navigation.take('chat', 'design', []), { projectId: 'project' });
});

test('other canvases and sessions never inherit a task return', () => {
  const navigation = new TaskCanvasReturn();
  assert.equal(navigation.take('chat', 'design', ['task']), null);
  navigation.open({ projectId: 'project', taskId: 'task', canvasId: 'design', sessionId: 'chat' });
  navigation.leave('other', 'design');
  assert.equal(navigation.take('chat', 'design', ['task']), null);
  navigation.open({ projectId: 'project', taskId: 'task', canvasId: 'design', sessionId: 'chat' });
  navigation.leave('chat', null);
  assert.equal(navigation.take('chat', 'design', ['task']), null);
});
