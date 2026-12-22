import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { onMounted, onUnmounted, ref } from 'vue'
import QrScanner from './QrScanner.vue'

const decode = vi.hoisted(() => vi.fn())
vi.mock('jsqr', () => ({ default: decode }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reuses the canvas, limits decoding to 10 Hz and cancels the loop on success', async () => {
  const stop = vi.fn()
  const stream = { getTracks: () => [{ stop }], getVideoTracks: () => [] }
  const frame = vi.fn().mockReturnValue(42)
  const cancel = vi.fn()
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('onUnmounted', onUnmounted)
  vi.stubGlobal('requestAnimationFrame', frame)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  vi.stubGlobal('navigator', { mediaDevices: {
    getUserMedia: async () => stream,
    enumerateDevices: async () => []
  } })
  const drawImage = vi.fn()
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 })
  } as unknown as CanvasRenderingContext2D)
  const wrapper = mount(QrScanner)
  const video = wrapper.get('video').element
  Object.defineProperties(video, {
    videoWidth: { value: 1280 }, videoHeight: { value: 720 },
    play: { value: async () => {} }, srcObject: { writable: true }
  })
  await wrapper.get('.btn-start').trigger('click')
  await flushPromises()
  await vi.dynamicImportSettled()
  const tick = frame.mock.calls[0]![0] as FrameRequestCallback
  tick(0)
  tick(50)
  tick(99)
  expect(decode).toHaveBeenCalledTimes(1)
  decode.mockReturnValueOnce({ data: 'ok' })
  tick(100)
  expect(decode).toHaveBeenCalledTimes(2)
  expect(getContext).toHaveBeenCalledTimes(1)
  // Frames are downscaled to 640px on the long side before decoding
  expect(drawImage).toHaveBeenLastCalledWith(video, 0, 0, 640, 360)
  expect(wrapper.emitted('scan')).toEqual([['ok']])
  expect(cancel).toHaveBeenCalledWith(42)
  expect(stop).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})
