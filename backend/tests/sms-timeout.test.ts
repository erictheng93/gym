import { expect, it, vi } from 'vitest';
import { checkBalance, getConfigForBranch, initSmsService, sendSms } from '../src/services/sms.js';

it('aborts unresponsive Mitake send and balance requests', async () => {
  const original = await getConfigForBranch();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(10));
  const gateway = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => new Promise((_resolve, reject) => {
    const signal = options?.signal;
    if (!signal) throw new Error('missing request deadline');
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  try {
    initSmsService({ username: 'test', password: 'test' });
    expect(await sendSms({ type: 'otp', data: { code: '123456' }, phoneNumber: '0912345678' })).toMatchObject({ success: false });
    expect(await checkBalance()).toMatchObject({ success: false });
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(deadline.mock.calls).toEqual([[10_000], [10_000]]);
    // both requests must carry the deadline, not merely create it
    expect(gateway.mock.calls.map(([, options]) => options?.signal?.aborted)).toEqual([true, true]);
  } finally {
    deadline.mockRestore();
    gateway.mockRestore();
    initSmsService({ ...original, username: original.username ?? undefined, password: original.password ?? undefined });
  }
});
