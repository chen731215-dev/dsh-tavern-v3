/**
 * Layer 2 — Bundle-Carried DSH Agent Preset Bridge & Legacy Residual Cleaner.
 *
 * Our v3 single `tavern` DSH Agent Preset lives directly inside this plugin bundle's
 * own `cordis.patch.yml`, so disabling or uninstalling `dsh-tavern` removes it cleanly
 * with ZERO edits to the user's `<profileDir>/cordis.patch.yml`.
 *
 * Guarantees:
 *  - NEVER writes any new preset block into `<profileDir>/cordis.patch.yml`
 *  - Detects & cleans BOTH legacy v2 and older v3 managed blocks if left over from prior installs
 *  - Backs up `<profileDir>/cordis.patch.yml` to `<rootDir>/backups/cordis.patch.<timestamp>.bak.yml`
 *    before any cleanup write
 *  - Restores `[]` placeholder if no active YAML entries remain after stripping managed blocks
 *  - Validates zero residual markers & zero tabs before writing atomically via `writeTextAtomic`
 */

import fs from 'node:fs'
import path from 'node:path'
import type { DshPresetSyncResponse } from '../core/index'
import { ensureDir, resolveProfileDir, writeTextAtomic, type TavernPaths } from './paths'

export const LEGACY_V2_PRESET_BEGIN_MARKER =
  '# >>> dsh-tavern agent-preset declarations (managed; do not edit) >>>'
export const LEGACY_V2_PRESET_END_MARKER =
  '# <<< dsh-tavern agent-preset declarations (managed) <<<'

export const PRESET_BEGIN_MARKER = '# >>> dsh-tavern-v3-preset-begin'
export const PRESET_END_MARKER = '# <<< dsh-tavern-v3-preset-end'

interface MarkerFamily {
  label: string
  begin: string
  end: string
}

const LEGACY_MARKER_FAMILIES: readonly MarkerFamily[] = [
  {
    label: 'legacy-v2',
    begin: LEGACY_V2_PRESET_BEGIN_MARKER,
    end: LEGACY_V2_PRESET_END_MARKER,
  },
  {
    label: 'legacy-v3',
    begin: PRESET_BEGIN_MARKER,
    end: PRESET_END_MARKER,
  },
]

function getTargetProfileDir(paths: TavernPaths): string | null {
  return paths.profileDir ?? resolveProfileDir(paths.dshHome)
}

function countBlocksInText(raw: string): number {
  const src = raw.replace(/\r\n/g, '\n')
  let count = 0
  for (const family of LEGACY_MARKER_FAMILIES) {
    let cursor = 0
    while (cursor < src.length) {
      const begin = src.indexOf(family.begin, cursor)
      if (begin < 0) break
      const end = src.indexOf(family.end, begin + family.begin.length)
      if (end < 0) break
      count += 1
      cursor = end + family.end.length
    }
  }
  return count
}

function stripAllManagedBlocks(existing: string): { content: string; cleanedBlocks: number } {
  let src = existing.replace(/\r\n/g, '\n')
  let cleanedBlocks = 0

  for (const family of LEGACY_MARKER_FAMILIES) {
    while (true) {
      const begin = src.indexOf(family.begin)
      if (begin < 0) break
      const endMark = src.indexOf(family.end, begin + family.begin.length)
      if (endMark < 0) break

      const head = src.slice(0, begin).replace(/\n+$/, '')
      const tail = src.slice(endMark + family.end.length).replace(/^[ \t]*\n+/, '')
      src = [head, tail].filter(Boolean).join('\n')
      cleanedBlocks += 1
    }
  }

  if (cleanedBlocks === 0) {
    return { content: existing.replace(/\r\n/g, '\n'), cleanedBlocks: 0 }
  }

  let combined = src

  // If no active YAML entries remain after stripping managed blocks, restore `[]` placeholder
  const hasActiveYaml = combined.split('\n').some((line) => {
    const trimmed = line.trim()
    return trimmed.length > 0 && !trimmed.startsWith('#')
  })

  if (!hasActiveYaml) {
    if (/^[ \t]*#[ \t]*\[[ \t]*\][ \t]*$/m.test(combined)) {
      combined = combined.replace(/^([ \t]*)#[ \t]*\[[ \t]*\]([ \t]*)$/m, '$1[]$2')
    } else if (!combined.trim()) {
      combined = '[]'
    } else {
      combined = `${combined}\n[]`
    }
  }

  return {
    content: `${combined.replace(/\n+$/, '')}\n`,
    cleanedBlocks,
  }
}

/**
 * Deterministic YAML & marker safety validation prior to writing cleaned `cordis.patch.yml`.
 */
export function validatePatchYaml(content: string): string[] {
  const errors: string[] = []
  const src = content.replace(/\r\n/g, '\n')

  if (!src.trim()) {
    errors.push('YAML content is empty')
  }
  if (src.includes('\t')) {
    errors.push('YAML contains illegal tab characters')
  }

  for (const family of LEGACY_MARKER_FAMILIES) {
    const beginCount = src.split(family.begin).length - 1
    const endCount = src.split(family.end).length - 1
    if (beginCount !== 0 || endCount !== 0) {
      errors.push(
        `Residual ${family.label} markers still present after cleanup (begin=${beginCount}, end=${endCount})`,
      )
    }
  }

  return errors
}

/**
 * Always `true`: the single `tavern` DSH Agent Preset ships inside this plugin bundle's
 * own `cordis.patch.yml` and disappears cleanly upon plugin disable/uninstall.
 */
export function isTavernPresetDeclared(_paths?: TavernPaths): boolean {
  return true
}

/**
 * Count how many legacy v2 + older v3 managed preset blocks remain inside
 * `<profileDir>/cordis.patch.yml` (read-only, never throws, returns 0 if file missing).
 */
export function countLegacyResidualPresetBlocks(paths: TavernPaths): number {
  try {
    const profileDir = getTargetProfileDir(paths)
    if (!profileDir) return 0
    const patchFile = path.join(profileDir, 'cordis.patch.yml')
    if (!fs.existsSync(patchFile)) return 0
    const raw = fs.readFileSync(patchFile, 'utf8')
    return countBlocksInText(raw)
  } catch {
    return 0
  }
}

const LEGACY_TAVERN_SKILL_SIGNATURES = [
  '本文件由 dsh-tavern',
  '写作指令：角色：',
  '·设定索引',
  '与其它 skill 的优先级',
]

function isLegacyV2TavernSkillDir(skillsRoot: string, dirName: string): boolean {
  if (!dirName.startsWith('tavern-')) return false
  const skillFile = path.join(skillsRoot, dirName, 'SKILL.md')
  try {
    if (!fs.existsSync(skillFile)) return false
    const stat = fs.statSync(skillFile)
    if (!stat.isFile() || stat.size > 512 * 1024) return false
    const text = fs.readFileSync(skillFile, 'utf8')
    return LEGACY_TAVERN_SKILL_SIGNATURES.some((sig) => text.includes(sig))
  } catch {
    return false
  }
}

/**
 * Scan `<dshHome>/skills/` strictly read-only for legacy v2-generated `tavern-*` skills
 * (requires BOTH `tavern-` prefix AND verifiable v2 dsh-tavern signature in `SKILL.md`).
 * Never matches official DSH skills or user-authored custom skills.
 */
export function findLegacyTavernSkills(paths: TavernPaths): string[] {
  const skillsRoot = path.join(paths.dshHome, 'skills')
  try {
    if (!fs.existsSync(skillsRoot)) return []
    const entries = fs.readdirSync(skillsRoot, { withFileTypes: true })
    return entries
      .filter((ent) => ent.isDirectory() && isLegacyV2TavernSkillDir(skillsRoot, ent.name))
      .map((ent) => ent.name)
      .sort()
  } catch {
    return []
  }
}

/**
 * Back up and remove legacy v2-generated `tavern-*` skills from `<dshHome>/skills/`.
 */
export function cleanLegacyTavernSkills(paths: TavernPaths): {
  cleanedSkills: string[]
  remaining: number
} {
  const skillsRoot = path.resolve(paths.dshHome, 'skills')
  const names = findLegacyTavernSkills(paths)
  if (names.length === 0) return { cleanedSkills: [], remaining: 0 }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupRoot = path.join(paths.backupsDir, `legacy-skills-${stamp}`)
  const cleanedSkills: string[] = []

  for (const name of names) {
    const srcDir = path.resolve(skillsRoot, name)
    if (!srcDir.startsWith(skillsRoot + path.sep)) continue
    try {
      ensureDir(backupRoot)
      fs.cpSync(srcDir, path.join(backupRoot, name), { recursive: true })
      fs.rmSync(srcDir, { recursive: true, force: true })
      cleanedSkills.push(name)
    } catch {
      // Leave unremovable dir intact and report remaining count
    }
  }

  return {
    cleanedSkills,
    remaining: findLegacyTavernSkills(paths).length,
  }
}

/**
 * Clean all residual legacy v2 & older v3 managed preset blocks from
 * `<profileDir>/cordis.patch.yml` AND legacy v2 `tavern-*` skills from `<dshHome>/skills/`
 * without ever writing any new preset declaration.
 */
export function cleanLegacyResidualPresets(paths: TavernPaths): DshPresetSyncResponse {
  const profileDir = getTargetProfileDir(paths)
  const skillResult = cleanLegacyTavernSkills(paths)

  let cleanedBlocks = 0
  let blocksRemaining = 0
  let blockError: string | null = null

  if (profileDir) {
    const patchFile = path.join(profileDir, 'cordis.patch.yml')
    if (fs.existsSync(patchFile)) {
      let existing: string | null = null
      try {
        existing = fs.readFileSync(patchFile, 'utf8')
      } catch (err) {
        blockError = `读取 cordis.patch.yml 失败：${err instanceof Error ? err.message : String(err)}`
      }
      if (existing !== null) {
        const residualCount = countBlocksInText(existing)
        if (residualCount > 0) {
          const { content: candidate, cleanedBlocks: stripped } = stripAllManagedBlocks(existing)
          const problems = validatePatchYaml(candidate)
          if (problems.length > 0) {
            blocksRemaining = residualCount
            blockError = `安全校验未通过，未修改 cordis.patch.yml：${problems.join('；')}`
          } else {
            try {
              ensureDir(paths.backupsDir)
              const stamp = new Date().toISOString().replace(/[:.]/g, '-')
              const backupFile = path.join(paths.backupsDir, `cordis.patch.${stamp}.bak.yml`)
              fs.writeFileSync(backupFile, existing, 'utf8')
              const eol = existing.includes('\r\n') ? '\r\n' : '\n'
              const toWrite = eol === '\r\n' ? candidate.replace(/\n/g, '\r\n') : candidate
              writeTextAtomic(patchFile, toWrite)
              cleanedBlocks = stripped
            } catch (err) {
              blocksRemaining = residualCount
              blockError = `备份或写入 cordis.patch.yml 失败：${err instanceof Error ? err.message : String(err)}`
            }
          }
        }
      }
    }
  }

  const totalRemaining = blocksRemaining + skillResult.remaining
  const parts: string[] = []
  if (cleanedBlocks > 0) parts.push(`清理 ${cleanedBlocks} 处旧版预设声明`)
  if (skillResult.cleanedSkills.length > 0) {
    parts.push(`清理 ${skillResult.cleanedSkills.length} 个旧版 Skill（${skillResult.cleanedSkills.join('、')}）`)
  }
  if (blockError) parts.push(blockError)

  const note =
    parts.length > 0
      ? `已完成：${parts.join('；')}（已自动备份原文件）。`
      : '当前配置干净，无旧版预设或 Skill 残留。'

  return {
    declared: true,
    profileDir,
    cleanedBlocks,
    cleanedSkills: skillResult.cleanedSkills,
    legacyRemaining: totalRemaining,
    note,
  }
}

/**
 * Backward-compatible wrapper:
 *  - `enabled === false` cleans any legacy residual blocks from `<profileDir>/cordis.patch.yml`.
 *  - `enabled === true` performs NO write (the preset ships inside our plugin bundle).
 */
export function syncTavernPresetDeclaration(
  paths: TavernPaths,
  enabled: boolean,
): DshPresetSyncResponse {
  if (!enabled) {
    return cleanLegacyResidualPresets(paths)
  }

  return {
    declared: true,
    profileDir: getTargetProfileDir(paths),
    cleanedBlocks: 0,
    legacyRemaining: countLegacyResidualPresetBlocks(paths),
    note: '酒馆模式 DSH Agent 预设已内置在插件包内，随插件停用或卸载自动清除，无需写入 profile 配置。',
  }
}
