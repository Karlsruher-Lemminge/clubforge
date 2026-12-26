import { expect, it } from 'vitest';
import { WINDOW_CONTROLS, windowControlsInset } from './window-controls';

const screen = { width: 834, height: 1210 };

it('macht im Fenstermodus von iPadOS 26 Platz für die Fensterknöpfe', () => {
  expect(windowControlsInset({ pad: true, version: 26, window: { width: 375, height: 1120 }, screen })).toBe(WINDOW_CONTROLS);
  expect(windowControlsInset({ pad: true, version: 26, window: { width: 834, height: 900 }, screen })).toBe(WINDOW_CONTROLS);
});

it('lässt bildschirmfüllende Fenster in Ruhe, auch gedreht', () => {
  expect(windowControlsInset({ pad: true, version: 26, window: screen, screen })).toBe(0);
  expect(windowControlsInset({ pad: true, version: 26, window: { width: 1210, height: 834 }, screen })).toBe(0);
});

it('gilt weder am iPhone noch vor iPadOS 26', () => {
  expect(windowControlsInset({ pad: false, version: 26, window: { width: 375, height: 600 }, screen })).toBe(0);
  expect(windowControlsInset({ pad: true, version: 18, window: { width: 375, height: 1120 }, screen })).toBe(0);
});
