import { describe, expect, it } from 'vitest';

import { answerSticks, contentWidth, formColumns, listPaneWidth, mainWidth, splitAvailable, textScaleFromRootPx, weekInTwoRows, weekSide, widthClass } from './layout';

describe('Breitenstufen', () => {
  it('Handy, Tablet und Desktop nach der Fensterbreite', () => {
    expect([320, 360, 390, 699].map(widthClass)).toEqual(['phone', 'phone', 'phone', 'phone']);
    expect([700, 768, 844, 899].map(widthClass)).toEqual(['tablet', 'tablet', 'tablet', 'tablet']);
    expect([900, 1180, 1280].map(widthClass)).toEqual(['desktop', 'desktop', 'desktop']);
  });

  it('zweispaltig ab Tablet, neben der Seitenleiste erst mit genug Platz', () => {
    expect(splitAvailable(699)).toBe(false);
    expect(splitAvailable(768)).toBe(true);
    expect(splitAvailable(844)).toBe(true);
    // 900 px: Seitenleiste, daneben nur 624 px – bleibt einspaltig wie bisher
    expect(splitAvailable(900)).toBe(false);
    expect(splitAvailable(1180)).toBe(true);
    expect(splitAvailable(1280)).toBe(true);
  });

  it('der Inhalt neben der Liste behält mindestens 440 px', () => {
    for (const w of [700, 768, 844, 976, 1024, 1180, 1280, 1920]) {
      if (!splitAvailable(w)) continue;
      expect(mainWidth(w) - listPaneWidth(w)).toBeGreaterThanOrEqual(380);
    }
    expect(mainWidth(768) - listPaneWidth(768)).toBeGreaterThanOrEqual(440);
    expect(listPaneWidth(1920)).toBe(380);
  });

  it('Formulare zweispaltig ab etwa 750 px Inhalt', () => {
    expect(contentWidth(1280)).toBe(928);
    expect(formColumns(390)).toBe(false);
    expect(formColumns(768)).toBe(true);
    expect(formColumns(900)).toBe(false);
    expect(formColumns(1180)).toBe(true);
  });

  it('Woche in zwei Reihen, wenn sieben Spalten zu schmal würden', () => {
    expect([700, 760, 900, 1024].map((w) => weekInTwoRows(w, 1))).toEqual([true, true, true, true]);
    expect([768, 899, 1040, 1280].map((w) => weekInTwoRows(w, 1))).toEqual([false, false, false, false]);
    expect(weekInTwoRows(1280, 2)).toBe(true);
  });

  it('Monatsblatt neben der Woche nur mit viel Platz', () => {
    expect(weekSide(768)).toBe(false);
    expect(weekSide(1180)).toBe(false);
    expect(weekSide(1280)).toBe(true);
  });

  it('Antwort am Termin steht fest, außer im Querformat, auf sehr kleinen Schirmen und bei großer Schrift', () => {
    expect([[844, 1], [640, 1], [844, 1.18], [900, 1]].map(([h, s]) => answerSticks(h, s))).toEqual([true, true, true, true]);
    expect([[390, 1], [568, 1], [844, 2], [400, 1], [667, 1.18]].map(([h, s]) => answerSticks(h, s))).toEqual([false, false, false, false, false]);
    expect(answerSticks(844, 0.8)).toBe(true);
  });

  it('Textgröße aus der Basis-Schriftgröße des Browsers', () => {
    expect(textScaleFromRootPx(16)).toBe(1);
    expect(textScaleFromRootPx(32)).toBe(2);
    expect(textScaleFromRootPx(20)).toBe(1.25);
    expect(textScaleFromRootPx(12)).toBe(1);
    expect(textScaleFromRootPx(100)).toBe(3);
    expect(textScaleFromRootPx(Number.NaN)).toBe(1);
  });
});
