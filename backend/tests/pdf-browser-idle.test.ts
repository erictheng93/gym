import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const launched: Array<{ close: ReturnType<typeof vi.fn>; newPage: ReturnType<typeof vi.fn>; connected: boolean }> = [];
vi.mock('puppeteer-core', () => ({
  default: {
    launch: vi.fn(async () => {
      const page = {
        setJavaScriptEnabled: vi.fn(), setRequestInterception: vi.fn(), on: vi.fn(),
        setContent: vi.fn(), $$eval: vi.fn(), pdf: vi.fn(async () => new Uint8Array([37, 80, 68, 70])), close: vi.fn(),
      };
      const browser = { connected: true, newPage: vi.fn(async () => page), close: vi.fn(async () => { browser.connected = false; }) };
      launched.push(browser);
      return browser;
    }),
  },
}));

const { generatePdfFromHtml } = await import('../src/services/pdf.js');

// The API container has 512 MB: an idle Chromium must not stay resident between bursts
describe('PDF browser lifetime', () => {
  beforeEach(() => { vi.useFakeTimers(); launched.length = 0; });
  afterEach(async () => { await vi.runAllTimersAsync(); vi.useRealTimers(); });

  it('closes the browser after 30 s idle and relaunches it for the next PDF', async () => {
    await generatePdfFromHtml('<p>1</p>');
    await vi.advanceTimersByTimeAsync(29_000);
    await generatePdfFromHtml('<p>2</p>'); // within the idle window: reuses it and restarts the timer
    await vi.advanceTimersByTimeAsync(29_000);
    expect(launched).toHaveLength(1);
    expect(launched[0]!.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(launched[0]!.close).toHaveBeenCalledOnce();

    await generatePdfFromHtml('<p>3</p>');
    expect(launched).toHaveLength(2);
  });

  it('renders with scripts off and aborts every request except inline PNGs', async () => {
    await generatePdfFromHtml('<p>1</p>');
    const page = await vi.mocked(launched[0]!.newPage).mock.results[0]!.value;
    expect(page.setJavaScriptEnabled).toHaveBeenCalledWith(false);
    expect(page.setRequestInterception).toHaveBeenCalledWith(true);
    const handle = page.on.mock.calls.find(([event]: [string]) => event === 'request')![1];
    const request = (url: string) => ({ url: () => url, abort: vi.fn(), continue: vi.fn() });
    const remote = request('http://169.254.169.254/latest/meta-data');
    const image = request('data:image/png;base64,AA==');
    handle(remote);
    handle(image);
    expect(remote.abort).toHaveBeenCalledOnce();
    expect(remote.continue).not.toHaveBeenCalled();
    expect(image.continue).toHaveBeenCalledOnce();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it('does not render on a browser that is closing', async () => {
    await generatePdfFromHtml('<p>1</p>');
    let finishClose!: () => void;
    launched[0]!.close.mockImplementationOnce(() => new Promise<void>((resolve) => { finishClose = resolve; }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(launched[0]!.close).toHaveBeenCalledOnce();

    await generatePdfFromHtml('<p>2</p>'); // the first close is still pending
    expect(launched).toHaveLength(2);
    finishClose();
  });
});
