/** 页面拥有一个轮询控制器；暂停和卸载取消计时及请求，延迟结果不再发布。 */

/** 单请求轮询，下一次计时从本次请求结算后开始。 */
export class MarketPoller<T> {
  private active = false
  private request: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly intervalMs: number,
    private readonly load: (signal: AbortSignal) => Promise<T>,
    private readonly onData: (value: T) => void,
    private readonly onError: (error: Error) => void,
  ) {}

  /** 开始或恢复读取；重复调用不增加请求。 */
  start(): void {
    if (this.active) return
    this.active = true
    void this.refresh()
  }
  /** 暂停读取并取消在途请求；后续延迟结果不发布。 */
  stop(): void {
    this.active = false
    clearTimeout(this.timer)
    this.timer = undefined
    this.request?.abort()
  }
  /** 立即读取；已经在读取或暂停时无额外操作。 */
  async refresh(): Promise<void> {
    if (!this.active || this.request !== undefined) return
    clearTimeout(this.timer)
    this.timer = undefined
    const request = new AbortController()
    this.request = request
    try {
      const value = await this.load(request.signal)
      if (!request.signal.aborted) this.onData(value)
    } catch (error) {
      if (!request.signal.aborted) this.onError(error instanceof Error ? error : new Error(String(error)))
    } finally {
      this.request = undefined
      this.continuePolling(request.signal.aborted)
    }
  }

  private continuePolling(cancelled: boolean): void {
    if (!this.active) return
    if (cancelled) void this.refresh()
    else this.timer = setTimeout(() => { void this.refresh() }, this.intervalMs)
  }
}
