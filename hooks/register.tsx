import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  ModelUsage,
  Register,
  RenderElement,
  RenderInput,
} from 'claude-code'

import type { Feed } from '../types'
import {
  COLUMNS,
  ROWS,
  STAGES,
  framePixels,
  rasterCells,
  stageIndexFor,
  toCells,
} from './sprites'
const EMPTY: Feed = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  requests: 0,
  lastFedAt: 0,
  evolvedAt: 0,
}

const feedAtom = atom({ plugin: 'token-pet', key: 'feed' } as const, EMPTY)
const hiddenAtom = atom({ plugin: 'token-pet', key: 'isHidden' } as const, false)
const nameAtom = atom({ plugin: 'token-pet', key: 'name' } as const, '')
/** The name outlives the conversation: kept in the store shared by sessions. */
const NAME_KEY = 'name'
const MAX_NAME = 20

const FRAME_MS = 250
const EAT_MS = 3_000
const EVOLVE_MS = 4_000
const SLEEP_MS = 10 * 60_000
const RASTER_KEY = 'pet'

export const totalOf = (f: Feed) => f.input + f.output + f.cacheRead + f.cacheWrite

export function fmt(n: number): string {
  if (n < 1_000) return String(n)
  if (n < 1_000_000) return `${(n / 1_000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(2)}M`
}

/** Progress from the current form to the next, 0..1; 1 at the last form. */
export function progressOf(total: number): number {
  const i = stageIndexFor(total)
  const next = STAGES[i + 1]
  if (!next) return 1
  const from = STAGES[i]!.at
  return Math.min(1, (total - from) / (next.at - from))
}

/**
 * Share of the prompt tokens served from the cache (cheap) rather than read
 * or written fresh; null until a few requests give enough to judge.
 */
export function cacheRateOf(f: Feed): number | null {
  const prompt = f.input + f.cacheRead + f.cacheWrite
  if (f.requests < 5 || prompt === 0) return null
  return f.cacheRead / prompt
}

type Feeling = 'happy' | 'content' | 'grumpy'

/** A well-cached diet makes a happy pet, a wasteful one a grumpy pet. */
export function feelingOf(rate: number | null): Feeling | null {
  if (rate === null) return null
  return rate >= 0.8 ? 'happy' : rate >= 0.5 ? 'content' : 'grumpy'
}

function bar(progress: number, width: number): string {
  const filled = Math.round(progress * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

// What the animation timer needs. The module's own: a reload starts it over.
// The request ids of the bands currently mounted (terminal only).
const sites = new Set<string>()
let pet: { stageIndex: number; lastFedAt: number; evolvedAt: number; feeling: Feeling | null } = {
  stageIndex: 0,
  lastFedAt: 0,
  evolvedAt: 0,
  feeling: null,
}
let isWorking = false
let frame = 0
let isBlitting = false

const isAsleep = (now: number, lastFedAt: number) => lastFedAt > 0 && now - lastFedAt > SLEEP_MS

function moodAt(now: number) {
  const isEating = isWorking || now - pet.lastFedAt < EAT_MS
  const isEvolving = pet.evolvedAt > 0 && now - pet.evolvedAt < EVOLVE_MS
  const shows = !isEating && !isEvolving && !isAsleep(now, pet.lastFedAt)
  const feeling = shows && (pet.feeling === 'happy' || pet.feeling === 'grumpy') ? pet.feeling : undefined
  return { frame, isEating, isEvolving, feeling }
}

/** Everything both the full band and the compact line say about the pet. */
async function readPet($: EngineInterface) {
  const f = await read($, feedAtom)
  const name = await read($, nameAtom)
  const now = await $.clock.now()
  const total = totalOf(f)
  const stageIndex = stageIndexFor(total)
  const rate = cacheRateOf(f)
  const feeling = feelingOf(rate)
  pet = { stageIndex, lastFedAt: f.lastFedAt, evolvedAt: f.evolvedAt, feeling }
  return {
    f,
    name,
    now,
    total,
    stageIndex,
    stage: STAGES[stageIndex]!,
    nextStage: STAGES[stageIndex + 1],
    progress: progressOf(total),
    rate,
    feeling,
    mood: moodAt(now),
  }
}

type Pet = Awaited<ReturnType<typeof readPet>>

function moodLineOf({ f, name, now, stage, feeling, mood }: Pet): string {
  if (mood.isEvolving) return `✦ ${name || 'it'} evolved into a ${stage.name}!`
  if (isWorking) return stage.isEgg ? 'something stirs inside…' : 'nom nom nom…'
  if (f.lastFedAt === 0) return 'waiting for tokens'
  if (isAsleep(now, f.lastFedAt)) return 'zzz…'
  if (feeling === 'happy') return 'happy: a well-cached meal ♥'
  if (feeling === 'grumpy') return 'grumpy: too many cache misses'
  return 'digesting'
}

/** One animation frame, painted straight into each mounted Raster. */
async function tick($: EngineInterface) {
  frame += 1
  if (isBlitting || sites.size === 0) return
  isBlitting = true
  try {
    const now = await $.clock.now()
    const cells = rasterCells(toCells(framePixels(pet.stageIndex, moodAt(now))))
    // A band not mounted right now (collapsed, redrawing) answers `{ deny }`
    // rather than throwing. Its site stays listed, so the next frame tries again.
    for (const requestId of sites) await $.ui.blit({ requestId, key: RASTER_KEY, cells })
  } catch {
    // The engine went away mid-frame (a reload): nothing to paint.
  } finally {
    isBlitting = false
  }
}

type Site$ = RenderInput<'AbovePrompt', 'terminal'>

/** The band: the creature on the left, five lines of numbers beside it. */
async function drawPet($: EngineInterface, e: Site$): Promise<RenderElement> {
  const p = await readPet($)
  const { f, name, total, stageIndex, stage, nextStage, progress, rate, mood } = p
  sites.add(e.requestId)
  const { cost } = await $.session.usage()
  const { Box, Text, Raster } = $.ui.resolve(e)
  const sprite = (
    <Raster
      key={RASTER_KEY}
      columns={COLUMNS}
      rows={ROWS}
      cells={rasterCells(toCells(framePixels(stageIndex, mood)))}
    />
  )

  const moodLine = moodLineOf(p)
  const toNext = nextStage
    ? `${Math.floor(progress * 100)}% → ${nextStage.name} at ${fmt(nextStage.at)}`
    : 'fully evolved'
  const money = cost ? ` · $${cost.usd.toFixed(2)}` : ''

  return (
    <Box flexDirection="row" gap={2}>
      <Box flexShrink={0}>{sprite}</Box>
      <Box flexDirection="column" flexShrink={1}>
        <Text>
          <Text color={stage.color} bold>
            {name || stage.name.toUpperCase()}
          </Text>
          <Text dimColor>
            {'  '}
            {name ? `${stage.name} · ` : ''}form {stageIndex + 1}/{STAGES.length}
          </Text>
        </Text>
        <Text>
          <Text color={stage.color}>{bar(progress, 14)}</Text>
          <Text dimColor> {toNext}</Text>
        </Text>
        <Text>
          <Text bold>{fmt(total)}</Text>
          <Text dimColor>
            {' '}
            tokens · {f.requests} requests{money}
          </Text>
        </Text>
        <Text dimColor>
          in {fmt(f.input)} · out {fmt(f.output)} · cache read {fmt(f.cacheRead)} · write{' '}
          {fmt(f.cacheWrite)}
          {rate === null ? '' : ` · ${Math.round(rate * 100)}% cached`}
        </Text>
        <Text italic color={isWorking ? stage.color : undefined} dimColor={!isWorking}>
          {moodLine}
        </Text>
      </Box>
    </Box>
  )
}

/** One line for a band too short for the creature: name, progress, mood. */
async function drawCompact($: EngineInterface, e: Site$): Promise<RenderElement> {
  // No Raster on screen: the animation has nothing to paint here.
  sites.delete(e.requestId)
  const p = await readPet($)
  const { name, total, stage, nextStage, progress } = p
  const { Text } = $.ui.resolve(e)
  const toNext = nextStage ? ` ${Math.floor(progress * 100)}%` : ' max'
  return (
    <Text wrap="truncate-end">
      <Text color={stage.color} bold>
        {name ? `${name} (${stage.name})` : stage.name.toUpperCase()}
      </Text>{' '}
      <Text color={stage.color}>{bar(progress, 8)}</Text>
      <Text dimColor>
        {toNext} · {fmt(total)} tokens · {moodLineOf(p)}
      </Text>
    </Text>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    $.clock.every(FRAME_MS, () => void tick($))
    await $.command.register({
      name: 'pet',
      description: 'Show or put away the token pet; /pet name <name> names it',
      argumentHint: '[name <name>]',
    })
    // A name given in an earlier session comes back.
    if ((await read($, nameAtom)) === '') {
      const stored = await $.store.get(NAME_KEY)
      if (typeof stored === 'string' && stored !== '') await update($, nameAtom, () => stored)
    }
    // An earlier version docked the pet in a pane: close any it left open.
    for (const pane of await $.ui.panes()) await $.ui.close({ id: pane.id })
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (!e.agentId) isWorking = true
    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    if (!e.agentId) isWorking = false
    return next(e)
  })

  // Every model request, main loop and subagents alike, is a meal.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const usage: ModelUsage | null = result.usage
    if (usage) {
      const now = await $.clock.now()
      await update($, feedAtom, f => {
        const before = stageIndexFor(totalOf(f))
        const fed: Feed = {
          ...f,
          input: f.input + usage.input_tokens,
          output: f.output + usage.output_tokens,
          cacheRead: f.cacheRead + usage.cache_read_input_tokens,
          cacheWrite: f.cacheWrite + usage.cache_creation_input_tokens,
          requests: f.requests + 1,
          lastFedAt: now,
        }
        const after = stageIndexFor(totalOf(fed))
        return after > before ? { ...fed, evolvedAt: now } : fed
      })
    }
    return result
  })

  // /clear starts a new conversation: a new egg.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') await update($, feedAtom, () => EMPTY)
    return next(e)
  })

  on('command.run', { command: 'pet' }, async ($, e) => {
    const args = e.args.trim()
    const naming = /^name(?:\s+(.*))?$/i.exec(args)
    if (naming) {
      const name = (naming[1] ?? '').trim().slice(0, MAX_NAME)
      await update($, nameAtom, () => name)
      await $.store.set(NAME_KEY, name)
      return {
        text: name ? `Your token pet is now called ${name}.` : 'Your token pet no longer has a name.',
      }
    }
    if (args !== '') {
      return { text: 'Usage: /pet puts the pet away or brings it back; /pet name <name> names it.' }
    }
    if (await read($, hiddenAtom)) {
      await update($, hiddenAtom, () => false)
      return { text: 'Your token pet is back.' }
    }
    await update($, hiddenAtom, () => true)
    return { text: 'Token pet put away. /pet brings it back.' }
  })

  // The band above the prompt, in the CLI only: the desktop app, VS Code and
  // mobile keep their own prompt area untouched.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // The band keeps one requestId on every surface. Another surface's render
    // leaves `sites` alone, or it would stop the terminal's animation.
    if (e.surface !== 'terminal') return next(e)
    const stepAside = () => {
      sites.delete(e.requestId)
      return next(e)
    }
    if (e.props.hasSurvey || (await read($, hiddenAtom))) return stepAside()

    if (e.props.maxRows < 1) return stepAside()
    if (e.props.maxRows < ROWS) return drawCompact($, e)
    return drawPet($, e)
  })
}
