import { expect, test } from 'claude-code/testing'

import { STAGES, framePixels, stageIndexFor } from '../hooks/sprites'

const BAND = {
  plugin: 'token-pet',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  viewport: { columns: 120, rows: 40, isFullscreen: false },
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 20,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

/** `/pet <args>` as the person types it at the prompt. */
const pet = (args: string) => ({
  command: 'pet',
  args,
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
} as const)

const fed = (tokens: number) => ({
  input: 0,
  output: 0,
  cacheRead: tokens,
  cacheWrite: 0,
  requests: 7,
  lastFedAt: 0,
  evolvedAt: 0,
})

test('every sprite is 12x10 and uses only its own palette', async () => {
  for (const stage of STAGES) {
    expect(stage.rows.length).toBe(10)
    for (const row of [...stage.rows, ...Object.values(stage.chomp ?? {})]) {
      expect(row.length).toBe(12)
      for (const key of row) if (key !== '.') expect(stage.palette[key] !== undefined).toBe(true)
    }
  }
  expect(stageIndexFor(0)).toBe(0)
  expect(stageIndexFor(700_000)).toBe(3)
  expect(stageIndexFor(1e9)).toBe(STAGES.length - 1)
})

test('hearts and rain show on every form, never over the creature', async () => {
  STAGES.forEach(({ name }, i) => {
    for (let frame = 0; frame < 8; frame++) {
      const plain = framePixels(i, { frame, isEating: false, isEvolving: false })
      for (const feeling of ['happy', 'grumpy'] as const) {
        const felt = framePixels(i, { frame, isEating: false, isEvolving: false, feeling })
        const changed = felt.flatMap((color, p) => (color === plain[p] ? [] : [p]))
        // Something shows on every frame, and only on pixels left transparent.
        expect(`${name} ${feeling} frame ${frame}: ${changed.length > 0}`).toBe(
          `${name} ${feeling} frame ${frame}: true`,
        )
        for (const p of changed) expect(`${name} pixel ${p}: ${plain[p]}`).toBe(`${name} pixel ${p}: -1`)
      }
    }
  })
})

test('a fresh conversation shows an egg in the band', async ($, on) => {
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [], cost: { usd: 0.12 } } }))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^EGG$/ }))?.text).toBe('EGG')
  expect((await ui.find({ type: 'Text', text: /waiting for tokens/ }))?.text).toBe('waiting for tokens')
  await ui.unmount()
})

test('the pet lives in the CLI only, not in the desktop app', async ($, on) => {
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.findAll({ type: 'Raster' })).toHaveLength(0)
  expect(await ui.findAll({ type: 'Box' })).toHaveLength(0)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(0)
  await ui.unmount()
})

test('enough tokens grow it into a Muncher, fullscreen too', async ($, on) => {
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  on('state.get', (_, e) =>
    e.key === 'feed'
      ? { value: { value: fed(700_000), version: 1 } }
      : { value: { value: undefined, version: 0 } },
  )
  const ui = await $.ui.mount({
    ...BAND,
    viewport: { columns: 160, rows: 40, isFullscreen: true },
    surface: 'terminal',
  })
  expect((await ui.find({ type: 'Text', text: /^MUNCHER$/ }))?.text).toBe('MUNCHER')
  expect((await ui.find({ type: 'Text', text: /^700k$/ }))?.text).toBe('700k')
  await ui.unmount()
})

test('a band too short for the creature gets one compact line', async ($, on) => {
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  on('state.get', (_, e) =>
    e.key === 'feed' ? { value: { value: fed(700_000), version: 1 } } : { value: { value: undefined, version: 0 } },
  )
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, maxRows: 3 }, surface: 'terminal' })
  expect(await ui.findAll({ type: 'Raster' })).toHaveLength(0)
  expect((await ui.find({ type: 'Text', text: /^MUNCHER$/ }))?.text).toBe('MUNCHER')
  expect((await ui.find({ type: 'Text', text: /700k tokens/ })) != null).toBe(true)
  await ui.unmount()
})

test('a band with no room at all steps aside', async ($, on) => {
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, maxRows: 0 }, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /EGG/ })) == null).toBe(true)
  await ui.unmount()
})

test('/pet name names it, in the band and across sessions', async ($, on) => {
  const store = new Map<string, unknown>()
  on('store.set', (_, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))

  const named = await $.command.run(pet('name  Bob '))
  expect(named.text).toBe('Your token pet is now called Bob.')
  expect(store.get('name')).toBe('Bob')

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^Bob$/ }))?.text).toBe('Bob')
  expect((await ui.find({ type: 'Text', text: /Egg · form 1\/7/ })) != null).toBe(true)
  await ui.unmount()

  const usage = await $.command.run(pet('dance'))
  expect(usage.text?.startsWith('Usage:')).toBe(true)

  const cleared = await $.command.run(pet('name'))
  expect(cleared.text).toBe('Your token pet no longer has a name.')
  expect(store.get('name')).toBe('')
})

test('a well-cached diet makes it happy, a wasteful one grumpy', async ($, on) => {
  let feed = { ...fed(0), cacheRead: 920_000, input: 30_000, cacheWrite: 50_000, lastFedAt: 900_000 }
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  on('state.get', (_, e) =>
    e.key === 'feed' ? { value: { value: feed, version: 1 } } : { value: { value: undefined, version: 0 } },
  )

  let ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /92% cached/ })) != null).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^happy/ })) != null).toBe(true)
  await ui.unmount()

  feed = { ...feed, cacheRead: 200_000, input: 500_000, cacheWrite: 300_000 }
  ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /20% cached/ })) != null).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^grumpy/ })) != null).toBe(true)
  await ui.unmount()
})
