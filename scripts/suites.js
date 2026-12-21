// Approximate seconds per partition, used only to share startup between short suites.
// Each listed file registers through the test helper and owns its fixtures.
const network = 'core/network/network.test.js'
const duration = {
  [network]: [5, 6, 4, 5, 1, 3, 7, 4],
  'cero/handle/handle.test.js': [43, 16, 21, 17, 16, 18, 8],
  'cero/cero/runtime.test.js': [11, 6, 2, 2, 12, 17, 43, 9],
  'core/call/call.test.js': [24, 33, 13, 15],
  'cero/extensions/pulse.test.js': [30, 23, 10, 25, 15, 18, 17],
  'core/pairing/pairing.test.js': [14, 16, 12, 23, 14],
  'core/push/push.test.js': [16],
  'cero/extensions/calls.test.js': [20, 21, 18, 16],
  'core/database/database.test.js': [15, 20, 13, 16, 5],
  'cero/calls/media.test.js': [15, 14, 18],
  'core/database/encryption.test.js': [15, 11, 15],
  'cero/handle/invites.test.js': [19, 17],
  'cero/rpc/protocol.test.js': [16, 10],
  'cero/build/build.test.js': [15],
  'cero/operators/operators.test.js': [9],
  'core/mailbox/mailbox.test.js': [4, 4, 9],
  'core/database/dispatch.test.js': [9, 10],
  'cero/handle/rejoin.test.js': [13],
  'cero/extensions/hooks.test.js': [21],
  'cero/cero/cero.test.js': [17],
  'cero/push/topics.test.js': [15],
  'cero/cero/swap.test.js': [15],
  'cero/contexts/devices.test.js': [9],
  'cero/contexts/shared.test.js': [10],
  'cero/handle/capacity.test.js': [9],
  'cero/lib/bluetooth.test.js': [11],
  'cero/push/push.test.js': [9],
  'cero/extensions/extensions.test.js': [7],
  'core/database/boot.test.js': [4],
  'cero/cero/suspend.test.js': [5],
  'cero/cero/close.test.js': [4],
  'cero/cero/api.test.js': [4],
  'cero/lib/files.test.js': [4],
  'cero/operators/refs.test.js': [4],
  'cero/handle/replicate.test.js': [2],
  'core/database/rows.test.js': [2],
  'core/rpc/rpc.test.js': [1],
  'core/storage/storage.test.js': [3],
  'core/blobs/blobs.test.js': [1],
  'core/blobs/server.test.js': [1],
  'core/database/authority.test.js': [1],
  'core/database/tx.test.js': [1],
  'core/identity/identity.test.js': [1],
  'core/network/mirrors.test.js': [2],
  'cero/contexts/context.test.js': [1],
  'cero/lib/members.test.js': [2],
  'cero/lib/nearby.test.js': [1],
  'cero/local/local.test.js': [1],
  'cero/rpc/live.test.js': [1],
  'cero/rpc/rpc.test.js': [6]
}
const order = Object.keys(duration)

export function batches(packages, jobs) {
  const queue = Object.entries(packages).flatMap(([pkg, files]) => schedule(pkg, files, jobs))
  queue.sort((a, b) => a.suite.rank - b.suite.rank)
  return [queue, schedule('core', packages.core, jobs, 'network')]
}

export function schedule(pkg, files, jobs, group = '1/1') {
  const isolated = group === 'network'
  const shard = isolated ? '1/1' : group
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('Invalid TEST_JOBS')
  if (!/^\d+\/\d+$/.test(shard)) throw new Error('Invalid test shard')
  const [index, total] = shard.split('/').map(Number)
  if (index < 1 || index > total || !Number.isSafeInteger(total)) {
    throw new Error('Invalid test shard')
  }
  const suites = []
  for (const file of [...files].sort()) {
    const path = pkg + '/' + file
    if (!file.endsWith('.test.js') || (path === network) !== isolated) continue
    const times = duration[path]
    const count = Math.min(jobs, times?.length ?? 1)
    const rank = times ? order.indexOf(path) : order.length
    suites.push({ pkg, file: 'test/' + file, count, rank, times })
  }
  suites.sort((a, b) => b.count - a.count)
  const queue = []
  for (const [i, suite] of suites.entries()) {
    if (i % total !== index - 1) continue
    for (let part = 0; part < suite.count; part++) queue.push({ suite, part })
  }
  if (!queue.length) throw new Error('No tests found')
  return queue
}

export function pack(queue, jobs) {
  const time = ({ suite, part }) => suite.times?.[part] ?? 0
  const groups = []
  const single = []
  for (const job of [...queue].sort((a, b) => time(b) - time(a))) {
    if (!time(job)) {
      single.push([job])
      continue
    }
    let group
    if (groups.length >= jobs) {
      group = groups
        .sort((a, b) => a.total - b.total)
        .find((group) => !group.jobs.some(({ suite }) => suite === job.suite))
    }
    if (!group) {
      group = { jobs: [], total: 0 }
      groups.push(group)
    }
    group.jobs.push(job)
    group.total += time(job)
  }
  return [...groups.sort((a, b) => b.total - a.total).map((group) => group.jobs), ...single]
}

export function complete(group, plan, output) {
  const total = Number(output.match(/^# tests = (\d+)\/\1 pass\n# asserts = (\d+)\/\2 pass$/m)?.[1])
  if (!total || !/^# ok$/m.test(output)) return false
  const actual = Array.from(output.matchAll(/^ok \d+ - (.*) # time = /gm), (match) => match[1])
  if (actual.length !== total) return false
  if (group.length === 1 && group[0].suite.count === 1) return true
  try {
    const lists = JSON.parse(plan)
    if (!Array.isArray(lists) || lists.length !== group.length) return false
    const expected = []
    for (const [i, { suite, part }] of group.entries()) {
      const names = lists[i]
      if (!Array.isArray(names) || names.length < suite.count) return false
      const registered = JSON.stringify(names)
      suite.plan ??= registered
      if (suite.plan !== registered) return false
      for (let j = part; j < names.length; j += suite.count) expected.push(names[j])
    }
    return expected.length === total && expected.every((name, i) => name === actual[i])
  } catch {
    return false
  }
}
