import './native';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppState, type AppStateStatus } from 'react-native';
import { onReturn } from '../src/lib/onReturn';

test('the camera permission is read again when the person comes back from Settings, until the scanner is gone', () => {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const real = AppState.addEventListener;
  AppState.addEventListener = ((_: 'change', listener: (state: AppStateStatus) => void) => {
    listeners.add(listener);
    return { remove: () => void listeners.delete(listener) };
  }) as typeof real;
  try {
    let read = 0;
    const stop = onReturn(() => read++);
    const change = (state: AppStateStatus) => listeners.forEach((listener) => listener(state));
    change('background');
    change('inactive');
    assert.equal(read, 0);
    change('active');
    assert.equal(read, 1);
    stop();
    change('active');
    assert.equal(read, 1);
    assert.equal(listeners.size, 0);
  } finally {
    AppState.addEventListener = real;
  }
});
