import { capabilityFail, capabilityOk, type CapabilityResult, type UnifiedOperationSpec } from '@shared/capabilities'
import { errorCode } from '../../lib/codedError'
import {
  deleteMossBotSkill,
  listMossBotSkills,
  readMossBotSkill,
  saveDistilledSkill,
  saveMossBotSkill,
  toggleMossBotSkill,
} from '../../mossBot/skillStore'
import { pushMossBotEvent } from '../../mossBot/stateStore'
import type { MainCapabilityDispatcher } from '../dispatcher'
import { enforcePermissionAndApproval } from './approval'
import { asString, type UnifiedExecutionContext } from './context'

/**
 * Execute an already-authorized skill operation (`operation.originalId`).
 * Draft creation uses `createOnly: true` under the skill store lock so it can
 * never overwrite an existing enabled custom skill.
 */
export async function executeSkillOperation(
  dispatcher: MainCapabilityDispatcher,
  operation: UnifiedOperationSpec,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  if (operation.originalId === 'moss_bot_skill_list') {
    return capabilityOk({ skills: listMossBotSkills(dispatcher) })
  }
  if (operation.originalId === 'moss_bot_skill_read') {
    const slug = asString(args.slug)
    if (!slug) return capabilityFail('E_INVALID_ARGS', '读取技能需要提供 slug')
    const skill = readMossBotSkill(slug, dispatcher)
    if (!skill) return capabilityFail('E_NOT_FOUND', `找不到技能「${slug}」`)
    return capabilityOk({ skill })
  }

  if (operation.originalId === 'moss_bot_skill_save') {
    const name = asString(args.name)
    const content = asString(args.content)
    if (!name || !content) return capabilityFail('E_INVALID_ARGS', '保存技能草稿需要提供 name 与 content')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'skill.draft.save',
      packId: operation.packId,
      title: '保存技能草稿',
      summary: `新建技能草稿「${name}」（默认停用，不覆盖已有技能）`,
      isSideEffect: true,
      policyFloor: operation.policyFloor,
      argsPreview: JSON.stringify({ slug: args.slug, name }),
    })
    if (gate.blocked) return gate.blocked
    try {
      const saved = await saveMossBotSkill(
        {
          slug: asString(args.slug),
          name,
          description: asString(args.description) ?? '',
          content,
          enabled: false,
          createOnly: true,
        },
        dispatcher,
      )
      pushMossBotEvent({ kind: 'skills-updated', skills: listMossBotSkills(dispatcher) })
      return capabilityOk({ draft: true, skill: saved.skill })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_SKILL', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_skill_distill') {
    const name = asString(args.name)
    const content = asString(args.content)
    const derivedFrom = Array.isArray(args.derivedFrom) ? args.derivedFrom.filter((v): v is string => typeof v === 'string') : []
    if (!name || !content || derivedFrom.length === 0) {
      return capabilityFail('E_INVALID_ARGS', '从记忆提炼技能草稿需要提供 name、content 与非空 derivedFrom')
    }
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'skill.draft.distill',
      packId: operation.packId,
      title: '从记忆提炼技能草稿',
      summary: `提炼技能草稿「${name}」`,
      isSideEffect: true,
      policyFloor: operation.policyFloor,
      argsPreview: JSON.stringify({ name, derivedFrom }),
    })
    if (gate.blocked) return gate.blocked
    try {
      const saved = await saveDistilledSkill(
        {
          slug: asString(args.slug),
          name,
          description: asString(args.description) ?? '',
          content,
          derivedFrom,
          evidenceSummary: asString(args.evidenceSummary) ?? '',
        },
        dispatcher,
      )
      pushMossBotEvent({ kind: 'skills-updated', skills: listMossBotSkills(dispatcher) })
      return capabilityOk({ draft: true, skill: saved.skill })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_SKILL', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_skill_manage') {
    const slug = asString(args.slug)
    if (!slug) return capabilityFail('E_INVALID_ARGS', '管理技能需要提供 slug')
    const enabled = typeof args.enabled === 'boolean' ? args.enabled : undefined
    const name = asString(args.name)
    const content = asString(args.content)
    if (enabled === undefined && (!name || !content)) {
      return capabilityFail('E_INVALID_ARGS', 'skill.manage 需要提供 enabled 开关，或提供 (name + content) 以确认修改已有技能')
    }
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'skill.manage',
      packId: operation.packId,
      title: enabled !== undefined ? (enabled ? '启用技能' : '停用技能') : '覆盖已有自定义技能',
      summary: enabled !== undefined ? `${enabled ? '启用' : '停用'}技能「${slug}」` : `覆盖更新自定义技能「${slug}」`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ slug, enabled, hasContent: Boolean(content) }),
    })
    if (gate.blocked) return gate.blocked
    try {
      if (enabled !== undefined) {
        const skills = await toggleMossBotSkill(slug, enabled, dispatcher)
        pushMossBotEvent({ kind: 'skills-updated', skills })
        return capabilityOk({ skill: skills.find((s) => s.slug === slug) ?? null })
      }
      const saved = await saveMossBotSkill(
        {
          slug,
          name: name!,
          description: asString(args.description) ?? '',
          content: content!,
        },
        dispatcher,
      )
      pushMossBotEvent({ kind: 'skills-updated', skills: listMossBotSkills(dispatcher) })
      return capabilityOk({ skill: saved.skill })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_SKILL', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'skills.delete') {
    const slug = asString(args.slug)
    if (!slug) return capabilityFail('E_INVALID_ARGS', '删除自定义技能需要提供 slug')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'skill.delete',
      packId: operation.packId,
      title: '删除自定义技能',
      summary: `删除自定义技能「${slug}」`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ slug }),
    })
    if (gate.blocked) return gate.blocked
    try {
      await deleteMossBotSkill(slug, dispatcher)
      pushMossBotEvent({ kind: 'skills-updated', skills: listMossBotSkills(dispatcher) })
      return capabilityOk({ deleted: true, slug })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_SKILL', error instanceof Error ? error.message : String(error))
    }
  }

  return capabilityFail('E_UNSUPPORTED_OPERATION', `不支持的技能操作：${operation.originalId}`)
}
