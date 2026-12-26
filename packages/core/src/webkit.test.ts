import { describe, expect, it } from 'vitest';

import { isWebKit } from './webkit';

describe('isWebKit', () => {
  it('erkennt den WKWebView der Mac-App und Safari', () => {
    expect(isWebKit('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(true);
    expect(isWebKit('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15')).toBe(true);
  });

  it('erkennt alle Browser auf dem iPhone: Auch Chrome und Firefox laufen dort mit WebKit', () => {
    for (const browser of ['Version/26.5 Mobile/15E148 Safari/604.1', 'Mobile/15E148', 'CriOS/143.0.0.0 Mobile/15E148 Safari/604.1', 'FxiOS/146.0 Mobile/15E148 Safari/605.1.15'])
      expect(isWebKit(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${browser}`)).toBe(true);
  });

  it('lässt WebView2, Chrome und Firefox aus', () => {
    expect(isWebKit('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0')).toBe(false);
    expect(isWebKit('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0')).toBe(false);
  });
});
