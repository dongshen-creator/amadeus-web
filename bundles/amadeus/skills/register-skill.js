/* Official DSH bundled skill provider for `amadeus-architecture`.
 * Strictly follows @deepseek-ai/dsh-skill & @deepseek-ai/dsh-skill-badge:
 * - Zero resident context overhead: SKILL.md & references/*.md are loaded lazily on demand.
 * - Model-invocable & user-invocable so both developer agents and Amadeus Steady-Tier build sessions
 *   can discover and load `amadeus-architecture` natively through DSH's `skill` tool. */

import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const AMADEUS_ARCHITECTURE_SKILL_DIR = join(__dirname, 'amadeus-architecture')
export const AMADEUS_ARCHITECTURE_SKILL_MD = join(AMADEUS_ARCHITECTURE_SKILL_DIR, 'SKILL.md')
export const BUNDLED_SKILL_RANK = 600

const SKILL_NAME = 'amadeus-architecture'
const PROVIDER_NAME = 'amadeus-architecture'
const DESCRIPTION =
  'Amadeus architecture constraints & reference: 6 red lines (R-1~R-6), minimal 4-port AmadeusNode contract, R-2 Global Workspace single convergence (zero peripheral direct-emit), Fast/Steady dual-tier pipeline building, WorkSession governance, and stable DSH Cordis seams. Load whenever extending Amadeus or executing a Steady-Tier build session.'

const RESOURCE_BASE = Object.freeze({
  kind: 'directory',
  path: AMADEUS_ARCHITECTURE_SKILL_DIR,
})
const INVOCATION = Object.freeze({
  modelInvocable: true,
  userInvocable: true,
})

function stripFrontmatter(raw) {
  const text = String(raw || '')
  if (!text.startsWith('---')) return text.trim()
  const end = text.indexOf('\n---', 3)
  if (end < 0) return text.trim()
  return text.slice(end + 4).trim()
}

export function createAmadeusArchitectureSkillProvider() {
  const candidate = Object.freeze({
    name: SKILL_NAME,
    description: DESCRIPTION,
    invocation: INVOCATION,
    provider: PROVIDER_NAME,
    source: 'bundled',
    path: AMADEUS_ARCHITECTURE_SKILL_MD,
    resourceBase: RESOURCE_BASE,
    rank: BUNDLED_SKILL_RANK,
    locator: AMADEUS_ARCHITECTURE_SKILL_MD,
  })
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve(existsSync(AMADEUS_ARCHITECTURE_SKILL_MD) ? [candidate] : []),
    async get() {
      const raw = await readFile(AMADEUS_ARCHITECTURE_SKILL_MD, 'utf8')
      return {
        name: candidate.name,
        description: candidate.description,
        invocation: candidate.invocation,
        provider: candidate.provider,
        source: candidate.source,
        path: candidate.path,
        resourceBase: RESOURCE_BASE,
        content: stripFrontmatter(raw),
      }
    },
  }
}

export function registerAmadeusArchitectureSkill(ctx) {
  if (!ctx) return () => {}
  const provider = createAmadeusArchitectureSkillProvider()
  const registerInto = (skillsSvc) => {
    if (!skillsSvc) return undefined
    if (typeof skillsSvc.registerProvider === 'function') {
      const disp = skillsSvc.registerProvider(() => provider)
      console.info('[Amadeus][skills] registered bundled SkillProvider:', SKILL_NAME, 'dir=', AMADEUS_ARCHITECTURE_SKILL_DIR)
      return disp
    }
    if (typeof skillsSvc.register === 'function') {
      /* Fallback for minimal skill registries without registerProvider */
      void provider.get().then((def) => {
        skillsSvc.register({
          name: def.name,
          description: def.description,
          source: def.source,
          path: def.path,
          resourceBase: def.resourceBase,
          content: def.content,
          invocation: def.invocation,
        })
        console.info('[Amadeus][skills] registered runtime Skill:', SKILL_NAME)
      }).catch((err) => {
        console.error('[Amadeus][skills] failed to register skill:', err)
      })
    }
    return undefined
  }

  let registered = false
  if (typeof ctx.inject === 'function') {
    ctx.inject(['skills'], (child) => {
      if (registered) return
      const svc = child.skills || (typeof child.get === 'function' ? child.get('skills') : null)
      if (!svc) return
      registered = true
      if (typeof child.effect === 'function') {
        child.effect(() => registerInto(svc), 'amadeus:skill-architecture')
      } else {
        registerInto(svc)
      }
    })
  }
  if (!registered) {
    const immediate = ctx.skills || (typeof ctx.get === 'function' ? ctx.get('skills') : null)
    if (immediate) {
      registered = true
      if (typeof ctx.effect === 'function') {
        return ctx.effect(() => registerInto(immediate), 'amadeus:skill-architecture')
      }
      return registerInto(immediate) || (() => {})
    }
  }
  return () => {}
}
