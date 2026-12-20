// Phone emulated by the browser tests: --android (or DEVICE=android) for a Pixel 7 with Chrome, otherwise an iPhone.
const DEVICES = {
  iphone: {
    viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  },
  android: {
    viewport: { width: 412, height: 915, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true },
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
  },
};
export const DEVICE_NAME = process.argv.includes('--android') || (process.env.DEVICE || '').toLowerCase() === 'android' ? 'android' : 'iphone';
export const DEVICE = DEVICES[DEVICE_NAME];
