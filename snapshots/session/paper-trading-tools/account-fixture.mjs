/** 模拟网页操作先创建共享账户，模型本身没有创建账户工具。 */
export const name = 'paper-account-fixture'
export const inject = ['paperTrading']

/**
 * 通过真实服务建立测试所需的用户账户。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 真实模拟账本所在的Host。
 */
export async function apply(ctx) {
  await ctx.paperTrading.execute({ operation: 'create-account', requestId: 'snapshot-human-create',
    name: '用户共享账户', initialCapital: '1000', asset: 'USDT',
  }, { kind: 'human', id: 'human:operator', name: '用户' }, new AbortController().signal)
}
