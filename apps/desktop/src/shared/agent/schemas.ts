import { z } from 'zod'
import { REGION_CAPTION_MAX, REGION_TOOL_TEXT_MAX, SCENE_REGIONS_MAX, STUDIO_NEGATIVE_MAX, STUDIO_PROMPT_MAX } from '../studioLimits'

/**
 * The arguments of every tool the Agent can call, as zod schemas.
 *
 * This is the only place a tool's parameters are written down: the JSON Schema
 * sent to the provider is generated from here, and the renderer parses the
 * model's arguments with the same schema. A field that exists here exists
 * everywhere; a field the executor needs cannot be missing from here.
 */

/** Normalised box: origin and size, 0-1 of the canvas width and height. */
const box = z
  .strictObject({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().min(0.02).max(1),
    h: z.number().min(0.02).max(1),
  })
  .describe('Normalised box: x and y are the top-left corner, w and h the size, all 0-1 of the canvas.')

const regionCaption = z.string().trim().min(1).max(REGION_CAPTION_MAX)
const regionText = z.string().trim().max(REGION_TOOL_TEXT_MAX)
export const negativePrompt = z.string().trim().max(STUDIO_NEGATIVE_MAX).optional().describe('Negative prompt. An empty string clears it.')

export const TOOL_SCHEMAS = {
  studio_read_context: z.strictObject({}),

  studio_read_canvas: z.strictObject({
    id: z.string().trim().min(1).max(80).describe('Canvas id, as listed by studio_read_context. The selection does not change.'),
  }),

  studio_select_canvas: z.strictObject({
    id: z.string().trim().min(1).max(80).describe('Canvas id, as listed by studio_read_context.'),
  }),

  studio_ask_user: z.strictObject({
    question: z.string().trim().min(1).max(200).describe("The one question, in the user's language."),
    why: z.string().trim().max(300).optional().describe('One sentence on why this needs the user, shown under the question.'),
    multiple: z.boolean().optional().describe('True when the user may pick more than one option.'),
    allowFreeText: z.boolean().optional().describe('True when the user may also type their own answer.'),
    options: z
      .array(
        z.strictObject({
          id: z.string().trim().min(1).max(40).describe('Short stable id, echoed back in the answer.'),
          label: z.string().trim().min(1).max(80).describe('What the user reads.'),
          detail: z.string().trim().max(160).optional().describe('One line under the label: what picking this means.'),
        }),
      )
      .min(2)
      .max(5)
      .describe('Two to five concrete choices.'),
  }),

  studio_ask_approval: z.strictObject({
    question: z.string().trim().min(1).max(200).describe("The go/no-go question, in the user's language."),
    why: z.string().trim().max(300).optional().describe('One sentence on what approving will do, shown under the question.'),
    approveLabel: z.string().trim().min(1).max(12).optional().describe('Label of the approve button, for example 开始生成.'),
    rejectLabel: z.string().trim().min(1).max(12).optional().describe('Label of the reject button, for example 先不生成.'),
  }),

  studio_set_prompt: z
    .strictObject({
      prompt: z.string().trim().min(1).max(STUDIO_PROMPT_MAX).optional().describe('The full description to write.'),
      negative: negativePrompt,
    })
    .refine(({ prompt, negative }) => prompt !== undefined || negative !== undefined, {
      path: ['prompt'],
      message: '请提供描述或反向提示词',
    })
    .meta({ minProperties: 1 }),

  studio_set_sampler: z.strictObject({
    width: z.number().int().min(256).max(2048).optional().describe('Image width in pixels, a multiple of 16.'),
    height: z.number().int().min(256).max(2048).optional().describe('Image height in pixels, a multiple of 16.'),
    steps: z.number().int().min(1).max(100).optional().describe('Exact denoise steps. Up to 8 uses DMD, higher values use base.'),
    cfg: z.number().min(0).max(20).optional().describe('Classifier-free guidance scale.'),
    seed: z.number().int().min(0).optional().describe('Random seed.'),
  }),

  studio_add_layer: z.strictObject({
    label: z.enum(['object', 'character']).describe('Region kind. Words in the picture use studio_add_text_layer.'),
    caption: regionCaption.describe('English description of what belongs inside the region.'),
    bbox: box.optional().describe('Where the region sits. Omit to stack it on top of the existing regions.'),
  }),

  studio_add_text_layer: z.strictObject({
    caption: regionCaption.describe(
      'English description of the lettering itself: style, weight, colour and where it sits, for example "large gold serif title along the top edge". Never put the words here.',
    ),
    text: regionText
      .min(1)
      .describe('The exact characters to render, in the user\'s language, without surrounding quotes and without a "reading" prefix.'),
    bbox: box.optional().describe('Where the words sit. Omit to stack the region on top of the existing ones.'),
  }),

  studio_update_layer: z.strictObject({
    index: z.number().int().min(1).describe('1-based region index, as listed by studio_read_context.'),
    caption: regionCaption.optional().describe('New English description of the region.'),
    text: regionText
      .optional()
      .describe('New characters to render on a text region. An empty string clears them, which blocks generation.'),
    bbox: box.optional().describe('New position and size.'),
    visible: z.boolean().optional().describe('False hides the region from generation.'),
    opacity: z.number().min(0.1).max(1).optional().describe('Region opacity, 0.1-1.'),
  }),

  studio_remove_layer: z.strictObject({
    index: z.number().int().min(1).describe('1-based region index, as listed by studio_read_context.'),
  }),

  studio_generate: z.strictObject({
    prompt: z.string().min(1).max(STUDIO_PROMPT_MAX).optional().describe('Optional description to write before generating.'),
  }),

  studio_create_scenes: z.strictObject({
    scenes: z
      .array(
        z.strictObject({
          title: z.string().trim().min(1).max(60).describe('Short title for this picture, shown on its card.'),
          prompt: z.string().trim().min(1).max(STUDIO_PROMPT_MAX).describe('The full English description of the picture.'),
          width: z.number().int().min(256).max(2048).optional().describe('Canvas width, a multiple of 16. Defaults to the current one.'),
          height: z.number().int().min(256).max(2048).optional().describe('Canvas height, a multiple of 16. Defaults to the current one.'),
          regions: z
            .array(
              z.strictObject({
                label: z.enum(['object', 'character']).describe('Object or character region.'),
                caption: regionCaption.describe('English description of what belongs there.'),
                bbox: box.optional().describe('Where it sits. Omit to stack it on the others.'),
              }),
            )
            .max(SCENE_REGIONS_MAX)
            .optional()
            .describe('Objects and characters of this picture.'),
          texts: z
            .array(
              z.strictObject({
                caption: regionCaption.describe('English description of the lettering style and placement.'),
                text: regionText.min(1).describe('Exactly the characters to render.'),
                bbox: box.optional().describe('Where the words sit.'),
              }),
            )
            .max(6)
            .optional()
            .describe('Words that appear in this picture.'),
        }),
      )
      .min(1)
      .max(12)
      .describe('One to twelve pictures, in the order they should be made.'),
  }),

  studio_report_problem: z.strictObject({
    category: z
      .enum(['bug', 'tool_error', 'engine_error', 'model_error', 'ui_error', 'other'])
      .describe('Fixed category of the MossStudio software issue observed.'),
    summary: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .describe('Concise, redacted one-line technical summary of the bug. Never include user prompts, file paths, URLs, or secrets.'),
    operation: z
      .enum(['load', 'submit', 'save', 'retry', 'render', 'recover', 'boot', 'resume'])
      .describe('Fixed operation type where the problem occurred.'),
    stage: z.enum(['prepare', 'request', 'response', 'render', 'recovery']).describe('Fixed stage where the problem occurred.'),
    outcome: z.enum(['failed', 'timeout', 'cancelled']).describe('Terminal failure outcome.'),
    details: z
      .string()
      .trim()
      .max(1024)
      .optional()
      .describe('Optional short redacted technical note without prompts, paths, URLs, or credentials.'),
  }),
} as const

export type ToolName = keyof typeof TOOL_SCHEMAS
export type ToolArgs<N extends ToolName> = z.infer<(typeof TOOL_SCHEMAS)[N]>
