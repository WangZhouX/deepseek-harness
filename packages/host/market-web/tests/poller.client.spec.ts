import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarketPoller } from '../src/web/poller.ts'

afterEach(() => { vi.useRealTimers() })

describe('行情轮询生命周期', () => {
  it('等待请求结算后再计时，手动刷新不会重叠，失败后仍可继续刷新', async () => {
    vi.useFakeTimers()
    let release: (() => void) | undefined
    const load = vi.fn<() => Promise<number>>().mockImplementationOnce(() => new Promise((resolve) => { release = () => { resolve(1) } }))
      .mockRejectedValueOnce(new Error('网络不可达。')).mockResolvedValue(2)
    const data = vi.fn<(value: number) => void>()
    const error = vi.fn<(error: Error) => void>()
    const poller = new MarketPoller(5000, load, data, error)
    poller.start()
    await vi.advanceTimersByTimeAsync(20_000)
    void poller.refresh()
    expect(load).toHaveBeenCalledTimes(1)
    release?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(data).toHaveBeenCalledWith(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(error).toHaveBeenCalledWith(new Error('网络不可达。'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(data).toHaveBeenLastCalledWith(2)
    poller.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('停止时取消在途请求并忽略延迟结果，重新启动后读取新快照', async () => {
    vi.useFakeTimers()
    let release: (() => void) | undefined
    let signal: AbortSignal | undefined
    const load = vi.fn<(signal: AbortSignal) => Promise<number>>().mockImplementationOnce((requestSignal) => {
      signal = requestSignal
      return new Promise((resolve) => { release = () => { resolve(1) } })
    }).mockResolvedValue(2)
    const data = vi.fn<(value: number) => void>()
    const error = vi.fn<(error: Error) => void>()
    const poller = new MarketPoller(5000, load, data, error)
    poller.start()
    poller.stop()
    expect(signal?.aborted).toBe(true)
    release?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(data).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(data).toHaveBeenCalledWith(2)
    poller.stop()
  })

  it('旧请求取消尚未结算时恢复，结算后立即读取新快照', async () => {
    vi.useFakeTimers()
    let release: (() => void) | undefined
    const load = vi.fn<(signal: AbortSignal) => Promise<number>>().mockImplementationOnce(() => new Promise((resolve) => {
      release = () => { resolve(1) }
    })).mockResolvedValue(2)
    const data = vi.fn<(value: number) => void>()
    const poller = new MarketPoller(5000, load, data, vi.fn())
    poller.start()
    poller.stop()
    poller.start()
    release?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(2)
    expect(data).toHaveBeenCalledExactlyOnceWith(2)
    poller.stop()
  })

  it('将非 Error 失败转为可报告错误，暂停中的手动刷新不发请求', async () => {
    vi.useFakeTimers()
    const load = vi.fn<(signal: AbortSignal) => Promise<number>>().mockRejectedValue('连接关闭。')
    const error = vi.fn<(error: Error) => void>()
    const poller = new MarketPoller(5000, load, vi.fn(), error)
    await poller.refresh()
    expect(load).not.toHaveBeenCalled()
    poller.start()
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledExactlyOnceWith(new Error('连接关闭。'))
    poller.stop()
  })

  it('停止产生的请求取消拒绝不向页面报告网络错误', async () => {
    vi.useFakeTimers()
    const load = vi.fn<(signal: AbortSignal) => Promise<number>>().mockImplementation(signal => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new DOMException('页面已暂停。', 'AbortError')) }, { once: true })
    }))
    const error = vi.fn<(error: Error) => void>()
    const data = vi.fn<(value: number) => void>()
    const poller = new MarketPoller(5000, load, data, error)
    poller.start()
    poller.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(data).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
