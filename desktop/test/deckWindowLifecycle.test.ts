import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { visibleDialogParent, WindowReadiness, type ModalParentCandidate, type RevealableWindow } from '../src/main/deck/windowLifecycle.ts';

function fakeWindow(options: { destroyed?: boolean; visible?: boolean; minimized?: boolean } = {}) {
  const calls: string[] = [];
  const state = {
    destroyed: options.destroyed ?? false,
    visible: options.visible ?? false,
    minimized: options.minimized ?? false,
  };
  const win: RevealableWindow & ModalParentCandidate = {
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    restore: () => {
      state.minimized = false;
      calls.push('restore');
    },
    show: () => {
      state.visible = true;
      calls.push('show');
    },
    focus: () => void calls.push('focus'),
    showInactive: () => {
      state.visible = true;
      calls.push('showInactive');
    },
    moveTop: () => void calls.push('moveTop'),
  };
  return { win, state, calls };
}

describe('visibleDialogParent', () => {
  it('returns the window only when alive, visible, and not minimized', () => {
    const visible = fakeWindow({ visible: true });
    assert.equal(visibleDialogParent(visible.win), visible.win);
    assert.equal(visibleDialogParent(null), undefined);
    assert.equal(visibleDialogParent(undefined), undefined);
    assert.equal(visibleDialogParent(fakeWindow({ visible: false }).win), undefined);
    assert.equal(visibleDialogParent(fakeWindow({ visible: true, minimized: true }).win), undefined);
    assert.equal(visibleDialogParent(fakeWindow({ visible: true, destroyed: true }).win), undefined);
  });
});

describe('WindowReadiness', () => {
  it('registers one ready-to-show listener and coalesces pending show and attention calls', () => {
    const readiness = new WindowReadiness();
    const { win, calls } = fakeWindow();
    const listeners: (() => void)[] = [];
    readiness.attach(win, (run) => listeners.push(run));
    assert.equal(listeners.length, 1);

    readiness.requestAttention(win);
    readiness.show(win);
    readiness.show(win);
    readiness.requestAttention(win);
    assert.deepEqual(calls, [], 'waits for ready-to-show');
    assert.equal(listeners.length, 1, 'never stacks duplicate ready-to-show listeners');

    listeners[0]!();
    assert.deepEqual(calls, ['show', 'focus'], 'show takes precedence over attention and runs once');
  });

  it('reveals immediately after ready-to-show has fired once, never hanging on subsequent loads', () => {
    const readiness = new WindowReadiness();
    const { win, state, calls } = fakeWindow();
    let emitReady!: () => void;
    readiness.attach(win, (run) => {
      emitReady = run;
    });
    // Window created hidden (like on startup), emits ready-to-show while hidden.
    emitReady();
    assert.deepEqual(calls, [], 'stays hidden when nothing requested reveal');

    // Later show() and requestAttention() succeed immediately without waiting for ready-to-show again.
    state.minimized = true;
    readiness.show(win);
    assert.deepEqual(calls, ['restore', 'show', 'focus']);

    calls.length = 0;
    readiness.requestAttention(win);
    assert.deepEqual(calls, ['showInactive', 'moveTop']);
  });

  it('delivers attention when only requestAttention ran before ready-to-show', () => {
    const readiness = new WindowReadiness();
    const { win, calls } = fakeWindow();
    let emitReady!: () => void;
    readiness.attach(win, (run) => {
      emitReady = run;
    });

    readiness.requestAttention(win);
    assert.deepEqual(calls, []);
    emitReady();
    assert.deepEqual(calls, ['showInactive', 'moveTop']);
  });

  it('ignores late ready-to-show after detach and resets for a recreated window', () => {
    const readiness = new WindowReadiness();
    const first = fakeWindow();
    let emitFirst!: () => void;
    readiness.attach(first.win, (run) => {
      emitFirst = run;
    });
    readiness.show(first.win);
    readiness.detach(first.win);
    emitFirst();
    assert.deepEqual(first.calls, [], 'detached window is not shown on late event');

    const second = fakeWindow();
    let emitSecond!: () => void;
    readiness.attach(second.win, (run) => {
      emitSecond = run;
    });
    readiness.show(second.win);
    assert.deepEqual(second.calls, [], 'fresh window waits for its own ready-to-show');
    emitSecond();
    assert.deepEqual(second.calls, ['show', 'focus']);
  });
});
