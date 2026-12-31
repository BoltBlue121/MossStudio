/*
 * The two guides below are adapted from the MOSS-Image prompt-enhancer skill
 * (skills/moss-image-prompt-enhancer/SKILL.md and references/layout.md in
 * https://github.com/OpenMOSS/MOSS-Image), copyright the MOSS-Image authors and
 * licensed under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).
 * Changed for MossStudio: rewritten, extended with MossStudio's own prompt and
 * layout rules, and pointed at MossStudio's own board tools instead of a JSON
 * output format. Each guide names its source and licence where an Agent reads it.
 * Each is also a Skill pack (`skill.moss.standard`, `skill.moss.layout`) that
 * stays out of the active Skill until the person turns it on.
 */
export const MOSS_PROMPTCRAFT_SKILL_MD = `# MOSS Promptcraft Skill (Standard Caption Mode)

Adapted from https://github.com/OpenMOSS/MOSS-Image/blob/main/skills/moss-image-prompt-enhancer/SKILL.md (Apache License 2.0), changed for MossStudio and extended with MossStudio prompt-writing rules.

## 1. Ordering (Macro -> Micro)
Write prompts in macro-to-micro order:
1. **Medium, art style & camera framing**: lead with the visual medium, style era/technique, focal feel, camera angle, and shot scale (e.g. "High-taste 2D digital painting with selective focus, medium three-quarter shot, slight low angle" or "Candid 35mm film photograph, harsh direct on-camera flash, deep depth of field").
2. **Environment & global lighting**: establish setting, key light direction/temperature, fill/rim light, and shadow behavior BEFORE describing skin or fabric.
3. **Subject pose, orientation & gaze**: state exact body/head orientation ("viewer left", "her right hand"), physical contact points, and subtle expression.
4. **Layered attire & visible materials**: describe garments from outer layer inward with tangible surface response (matte weave, translucent chiffon, specular leather, damp sheen) rather than cluttered micro-patterns.
5. **Background props & palette anchor**: finish with secondary props and a restrained 2-4 color harmony (or explicit hex palette such as "Dominant palette: #1e293b, #f8fafc, accent #f59e0b").

## 2. Visible Detail & Optical Prose (MOSS-Image 5B DiT Craft)
- **Write full optical & material prose, never telegraphic noun lists**: MOSS-Image understands 4K-token rich prose. Avoid compressed semicolon checklists or generic buzzwords ("masterpiece, 8k, ultra-detailed"). Instead describe light direction, surface sheen, shadow hue (e.g. cool slate-blue or dusty-lilac shadows), fabric tension, visible anatomy contours (rather than bare cm measurements), and physical contact feedback (e.g. stocking cuffs gently indenting soft thigh skin, weighted cloth drape, hand grip pressure).
- **100% Positive-Only Descriptions (Critical)**: Include ONLY elements that should appear in the image. Never describe absences in the positive prompt (avoid "no hat", "no mole", "no skin showing through", "zero boots") — naming an excluded item activates its tokens in diffusion attention. Omit unwanted items from the positive prompt and place exclusions solely in \`negative\`.
- **Describe visible optical/painterly results, never bare gear or engine names**: name what the eye sees (hard flash drop shadows, film grain, gouache brushwork, cel-shaded hard shadows).
- **Selective focus & visibility pruning**: concentrate crisp detail on eyes, eyelashes, lips, hair wisps, and hands while allowing breathable brushwork or natural depth-of-field falloff on secondary folds and backgrounds. Prune off-frame or fully occluded clothing/anatomy details for close-up and half-body shots.
- **Multi-subject separation**: fix the exact subject count and viewer-relative positions ("on the left side of the image", "on the right side of the image") upfront without mixing viewer-left and character-left. State shared traits once ("Both characters share...") and bind distinct hairstyles, outfits, props, and gaze targets strictly per character.
- **Exact visible text**: quote any intended visible text verbatim in its original language, preserving punctuation, casing, and line breaks; never use placeholders like "headline here" and never leak JSON/tool/coordinate notes into the prompt.

## 3. MossStudio Standard Caption Workflow
1. Call \`studio.board.read_context\` (or \`studio_read_context\`) first to inspect the selected Canvas, size, prompt, negative prompt, regions, model, and LoRAs.
2. Check \`models.catalog.installed\` (or \`remote.hosts.loras_list\` when running on a Worker host) before changing models or LoRAs; honor each active LoRA's real trigger words and the model's own defaults.
3. In Standard Caption mode, write the prompt (and optional \`negative\` / \`meta\` tags) via \`studio.board.set_prompt\` without adding regions. Use \`studio.sampling.set\` for exact custom denoise steps (1-100, e.g. 20 for quick checks or 30 for crisp finals) and target resolution (multiples of 16). If the Canvas already has regions, ask the person before removing any of them.
4. Verify readiness via \`studio.board.diagnose\`, then start generation with \`studio.runs.generate\` when requested by the user.`

export const STAGE_CALL_GUIDE = `Direct single-op calls take no op: \`stage__inspect({ canvasId })\`, \`stage__capture({ canvasId, requestId })\`. Direct multi-op calls include op: \`card__create({ op: "stage3d" })\`, \`stage__edit({ op: "entity", canvasId, expectedRevision, entityId, box, anchor })\`. Gateway: \`tools__read({ tool: "stage.inspect", op: "scene", args: { canvasId } })\`, \`tools__apply({ tool: "stage.capture", op: "layout", args: { canvasId, requestId } })\`. Legacy leaf IDs such as \`studio.stage3d.inspect\` take only leaf arguments. Use the names exposed by the current client.`

export const STAGE_FACING_GUIDE =
  'Only with the default front camera and neutral body/head pose does positive yaw face viewer right and negative yaw face left. For angled cameras or lookback, check stage.inspect projected.direction (b.x minus a.x); a missing or near-zero projection is inconclusive.'

export const LAYOUT_CALL_GUIDE = `Direct: \`card__edit\` (op=set_prompt), \`region__edit\` (op=add/add_text/update), \`board__inspect\` (op=lint/diagnose), \`board__compose\` (op=apply_fix). Gateway: \`tools__read({ tool: "board.inspect", op: "lint", args: { canvasId } })\` or \`tools__apply({ tool: "board.compose", op: "apply_fix", args: { canvasId, fixAll: true } })\`. Dotted studio.* names below are legacy leaf IDs.`

export const MOSS_LAYOUT_DESIGN_SKILL_MD = `# MOSS Layout Design Skill (Spatial Region Mode)

Adapted from https://github.com/OpenMOSS/MOSS-Image/blob/main/skills/moss-image-prompt-enhancer/references/layout.md (Apache License 2.0) with MossStudio spatial-composition rules.

## 1. When and How Layout Mode Works in MossStudio
${LAYOUT_CALL_GUIDE}
- For 3D blocking before layout: ${STAGE_CALL_GUIDE} ${STAGE_FACING_GUIDE}
- Use Layout mode whenever spatial control matters: multi-character staging, posters, typography/signage, comics/multi-panel pages, asymmetric compositions, or exact object-to-character relationships. Even a single-subject scene can use Layout to lock framing, scale, and negative space.
- MossStudio stores the global scene description on the Canvas prompt (\`summary.caption\`) and stores spatial items as Canvas regions (\`object\`, \`character\`, \`text\`). When generating, MossStudio's built-in compiler automatically converts normalized \`0..1\` \`{x, y, w, h}\` boxes on the active \`width × height\` (multiples of 16) into MOSS-Image's centered integer \`abs_centralized\` / \`yxyx\` JSON.
- **Never** hand-write raw Layout JSON into \`studio.board.set_prompt\`, **never** compute \`abs_centralized\` / \`yxyx\` coordinates by hand, and **never** invoke external \`compile_prompt.py\` scripts. Always use \`studio.regions.add\`, \`studio.regions.add_text\`, \`studio.regions.update\`, and \`studio.regions.remove\`.

## 2. Global Summary vs Per-Region Captions
- **Global Canvas prompt (\`studio.board.set_prompt\`)**: acts as \`summary.caption\` (with optional \`meta\` anchor tags for medium, lighting, composition, and core subject/prop keywords, plus optional \`negative\` exclusions). Lead with overall medium, art style, lighting chain, color harmony, and—for multi-panel, turnaround, or recurring characters—a cohesive appearance sheet that every region below stays consistent with.
- **Region labels (\`character\` vs \`object\` vs \`text\`)**:
  - Use \`character\` ONLY for regions containing a person/creature with a head/body. For inset close-ups or local sub-part boxes (eyes, face, asymmetric sleeves, stockings/boots, weapons, props), use \`object\` and lead with \`Close-up detail showing ONLY ...\` (or the exact visible part).
  - Separate two characters into two distinct \`character\` regions with clear viewer-relative positioning (\`on the left\` / \`on the right\`), repeating each character's signature hair, outfit, and legwear anchors in optical prose to prevent attribute bleeding.
  - **Hierarchical Overlapping Sub-Boxes (Anti-Bleeding Craft)**: a bounding box is a placement guide, NOT a drawn frame or border, and natural nesting/overlap is supported. Whenever a character has intricate asymmetrical attire (e.g. different left vs. right sleeves, single-side hair ornaments, high-low skirt linings, skindentation stocking cuffs, or hero weapons), do NOT cram all details into one \`character\` box as a compressed list. Instead, use ONE parent \`character\` box for full silhouette and pose, and layer smaller overlapping \`object\` sub-boxes (600-1200 chars of rich optical/material prose each, positive-only with zero \`no X\` phrasing) directly over **Head/Face**, **Left Asymmetric Sleeve**, **Right Asymmetric Sleeve**, **Legs/Stockings/Footwear**, and **Hero Props**. Because \`object\` sub-boxes differ in kind from the parent \`character\` box, they pass the same-kind \`IoU >= 72%\` lint check cleanly.
  - **Turnaround Reference Sheets & Expression Callouts**: render complex sheets at high resolution (\`2048×1344\` or \`1344×2048\`) so faces and insets retain crisp pixel budgets (\`>= 180 px\` faces, \`>= 300 px\` insets). Align sibling Front/Side/Back top \`y\` edges identically (\`0 px\` delta). For asymmetrical sleeves on Front and Back views, reinforce viewer-left vs. viewer-right sleeve contrast with dedicated overlapping \`object\` sub-boxes. For dual expression insets, differentiate gaze direction, brow angle, mouth shape, and blush placement vividly rather than reusing near-identical wording.
  - Make sure spatial words in captions ("on the left", "in the upper right") agree with their box coordinates.
- **Typography & comic speech bubbles (\`studio.regions.add_text\`)**:
  - \`caption\` describes ONLY typography, lettering style, color, surface/container, and bubble geometry—never the rendered words themselves.
  - \`text\` holds the exact characters to render (with \`\\n\` for intended line breaks and no surrounding quotes).
  - For comic/dialogue bubbles, disambiguate speaker attribution via geometry and pointer direction:
    - Spoken by an on-screen character: place the box near that speaker's head and write \`Clean [vertical/horizontal] [Chinese/English] spoken dialogue inside a rounded oval comic speech bubble with a pointer tail pointing [down/left/right] toward [Character]'s head\`.
    - Off-screen / POV monologue: write \`inside a tail-less oval thought bubble (smooth outline with NO pointer tail pointing to any character)\`.
    - Narration / title / label box: write \`inside a sharp-cornered rectangular narration box (no bubble tail)\`—never write the literal word "旁白" into \`text\`.
  - Leave generous breathing room inside text boxes; for multi-panel pages, align sibling panel top edges.

## 3. Layout Composition Linter & One-Click Auto-Fix
- Before generating on any \`layout\` Canvas with regions, run \`studio.board.lint\` (\`canvasId\`) — unified tool \`board.inspect\` with \`op: "lint"\` — to catch both compile blockers (non-16px dimensions, empty summary/caption/text, out-of-bounds/inverted boxes) and MOSS composition pitfalls:
  - Side-by-side sibling regions whose top \`y1\` edges differ by 1-18 px (\`ROW_YMIN_MISALIGNED\`).
  - Small (\`<8%\` area) close-up regions of eyes/lips/hands mistakenly tagged \`character\` instead of \`object\` (\`CLOSEUP_SHOULD_BE_OBJECT\`).
  - Chinese speech bubbles containing Arabic numerals (\`ARABIC_DIGITS_IN_BUBBLE\`); confirm text changes before applying a specific fix.
  - Long speech bubbles (\`>15\` characters) narrower than 220 px (\`LONG_BUBBLE_TOO_NARROW\`) or tiny regions \`<32\` px (\`TINY_LAYER_BOX\`).
  - Severe same-kind overlaps (\`IoU >= 72%\`, reported for manual review without deleting user regions).
- Call \`studio.board.apply_fix\` (\`canvasId\`, \`fixId\`, \`fixAll\`) with exactly one of a specific fixId or fixAll: true (safe geometry only). Check the remaining report after this single undoable step.
- **Locked-region guarantee**: regions with \`locked: true\` are never modified by \`studio.board.apply_fix\`; check \`skippedLockedLayerIds\` and inform the user instead of overriding locked boxes.

## 4. MossStudio Layout Workflow & Revision Discipline
1. Read the current Canvas with \`studio.board.read_context\`. Pick Canvas dimensions first (\`studio.sampling.set\`, multiples of 16 matching the intended aspect ratio).
2. Write the global scene/style summary via \`studio.board.set_prompt\`, then populate or refine regions via \`studio.regions.add\` (\`label\`, \`caption\`, \`bbox\`) and \`studio.regions.add_text\` (\`caption\`, \`text\`, \`bbox\`).
3. Run \`studio.board.lint\` (\`canvasId\`) after geometry or bubble edits, fix safe issues with \`studio.board.apply_fix\` (\`canvasId\`, \`fixAll\`), and verify generation readiness via \`studio.board.diagnose\` (\`canvasId\`) before calling \`studio.runs.generate\`.
4. When revising an existing Canvas on a fixed seed, preserve \`summary.caption\` and untouched regions, updating only the specific regions (\`studio.regions.update_by_id\` or \`studio.regions.update\`) that need adjustment so character identity and composition stay stable.`

export const MOSS_STAGE3D_SKILL_MD = `# MOSS 3D Director Stage Skill (Stage3D Blocking & Camera Capture)

Guide for staging multi-character scenes, depth perspective, dramatic camera angles, and repeatable multi-shot capture on MossStudio's native \`stage3d\` cards before cutting editable MOSS \`layout\` canvases.

## 1. When to Use a 3D Director Stage vs Direct 2D Layout
- **Use \`stage3d\`** whenever camera geometry or 3D blocking drives the composition: low/high angles, tilted Dutch angles, foreground-vs-midground depth scaling, face-to-face or over-the-shoulder character confrontations, or reusing one master scene across several camera shots (\`shots[]\`).
- **Use direct 2D \`layout\`** for flat posters, graphic layouts, typography-only cards, or simple single-subject framing where 3D perspective is unnecessary.
- A \`stage3d\` card is a **non-destructive master scene**—it cannot generate directly. Cutting from it (\`studio.stage3d.capture\`) always produces a fresh, standalone editable \`layout\` card with \`capturedFrom\` provenance while leaving the master 3D scene untouched.

## 2. Coordinate System, Camera & Character Facing Rules (Critical)
- **Camera angles** (\`studio.stage3d.set_camera\`):
  - \`orbit\`: horizontal camera azimuth around the stage center (\`0\` front, negative orbits left, positive orbits right).
  - \`pitch\`: vertical tilt (negative = low-angle looking up, positive = high-angle looking down).
  - \`roll\`: Dutch tilt; \`distance\`: smaller = closer/larger subjects, larger = wider breathing room; \`fov\`: lens angle.
- **Character \`yaw\` facing sign**: ${STAGE_FACING_GUIDE}
  - \`yaw: 0\` faces directly toward the default front camera.
  - **Positive \`yaw\` (\`+65\` to \`+85\`) faces viewer RIGHT** (\`+X\`).
  - **Negative \`yaw\` (\`-65\` to \`-85\`) faces viewer LEFT** (\`-X\`).
  - \`yaw: 180\` or \`-180\` faces away from the camera (from behind).
- **Proven blocking recipes**:
  - **Face-to-face standoff**: place the left character around \`z: 1.3\` with **\`yaw: +75\`** (facing right, e.g. \`posePreset: "stand"\`) and the right character around \`z: 1.4\` with **\`yaw: -75\`** (facing left, e.g. \`posePreset: "proud"\` or \`"guard"\`). Keep their captions aligned (\`facing RIGHT\` / \`facing LEFT\`, locking eyes). Do **not** assign \`posePreset: "lookback"\` to a face-to-face character—\`lookback\` adds \`body.turn = +150°\` for over-the-shoulder gazes toward the viewer.
  - **Over-the-shoulder depth shot**: place the foreground left character closer (\`z: 1.05\`, \`yaw: +125\` facing into the scene toward the right) and the midground right character deeper (\`z: 1.95\`, \`yaw: -35\` facing forward-left toward the foreground character).
- **Anatomical mirror**: use \`mirrorPose: true\` on \`studio.stage3d.edit_entity\` to flip left/right limbs cleanly without manually negating joint angles.

## 3. Unified Tool Workflow (CAS Concurrency & Idempotent Capture)
${STAGE_CALL_GUIDE}

Legacy argument reference and corresponding operations:
1. **Create or promote**: call \`studio.stage3d.create\` (\`title\`, \`prompt\`, \`width\`, \`height\`, \`fromLayoutId\`) — unified \`card.create\` with \`op: "stage3d"\`.
2. **Inspect before editing**: call \`studio.stage3d.inspect\` (\`canvasId\`) for revision, camera, shots, locks, effective body, text, original pixel baseBox, normalized box and projected bbox/mossBbox. The scene op is for Gateway only.
3. **Stage camera & entities with CAS**:
   - Call \`studio.stage3d.set_camera\` (\`canvasId\`, \`expectedRevision\`, \`preset\`, \`orbit\`, \`pitch\`, \`roll\`, \`distance\`, \`fov\`, \`pan_x\`, \`pan_y\`, \`pan_z\`) via stage.edit op=camera. Choose presets from the published enums.
   - Call \`studio.stage3d.edit_entity\` (\`canvasId\`, \`expectedRevision\`, \`entityId\`, \`createKind\`, \`box\`, \`anchor\`, \`label\`, \`caption\`, \`text\`, \`posePreset\`, \`mirrorPose\`, \`z\`, \`yaw\`, \`visible\`) via stage.edit op=entity. Supply createKind to add or entityId to update. Use normalized top-left {x,y,w,h} with w,h >= 0.02, x,y >= 0, x+w <= 1 and y+h <= 1. Choose world for camera perspective, screen for overlays or backdrop behind the scene. Mirror on creation or update.
   - Delete via \`studio.stage3d.remove_entity\` (\`canvasId\`, \`entityId\`, \`expectedRevision\`): Direct stage__edit op=remove_entity or Gateway tools__maintain with tool=stage.edit, op=remove_entity and nested args. Approval and revision are required. Locked entities are protected; attached props are detached, not deleted.
   - Always pass the latest \`expectedRevision\`. If an edit returns \`E_STAGE_CONFLICT\`, re-read via \`studio.stage3d.inspect\` before retrying.
4. **Bookmark reusable angles**: call \`studio.stage3d.save_shot\` (\`canvasId\`, \`expectedRevision\`, \`name\`, \`note\`) — unified \`stage.edit\` with \`op: "save_shot"\` — before moving the camera to another angle.
5. **Capture**: call \`studio.stage3d.capture\` (\`canvasId\`, \`expectedRevision\`, \`shotId\`, \`includeCameraHints\`, \`title\`, \`width\`, \`height\`, \`requestId\`, \`select\`). The layout op is for Gateway only. Reuse requestId and identical capture parameters for retries within the project session; use a new ID for a new shot. Check hiddenEntityIds, droppedEntityIds (outside frame) and partialEntityIds separately.
6. **Lint, fix, diagnose, then generate**: on the newly captured \`layout\` canvas, run \`studio.board.lint\` (\`canvasId\`), apply safe fixes with \`studio.board.apply_fix\` (\`canvasId\`, \`fixAll\`), confirm readiness with \`studio.board.diagnose\` (\`canvasId\`), and start generation with \`studio.runs.generate\`.
- Note: the user can also expand the interactive Three.js director modal on the Stage3D card to inspect \`clay\` / \`depth\` / \`pose\` / \`annotated\` channels and click **「切出画面 + 参考图」** to wire a rendered 3D reference image alongside the captured layout.`

export const OFFICIAL_SKILL_CATALOG = [
  {
    topic: 'promptcraft',
    uri: 'mossstudio://skill/promptcraft',
    title: 'MOSS 官方提示词 Skill',
    shortTitle: '提示词',
    name: 'Promptcraft',
    slug: 'moss-promptcraft',
    packId: 'skill.moss.standard',
    packTitle: '描述写法指南',
    description: '标准描述模式的提示词写法、可见细节与 LoRA 触发词规范',
    markdown: MOSS_PROMPTCRAFT_SKILL_MD,
  },
  {
    topic: 'layout',
    uri: 'mossstudio://skill/layout',
    title: 'MOSS 官方 Layout 设计 Skill',
    shortTitle: 'Layout',
    name: 'Layout Design',
    slug: 'moss-layout-design',
    packId: 'skill.moss.layout',
    packTitle: '分区构图指南',
    description: '多主体站位、区域版式、漫画气泡、构图体检与自动修复（含锁定保护）',
    markdown: MOSS_LAYOUT_DESIGN_SKILL_MD,
  },
  {
    topic: 'stage3d',
    uri: 'mossstudio://skill/stage3d',
    title: 'MOSS 3D 导演舞台 Skill',
    shortTitle: '3D 舞台',
    name: '3D Director Stage',
    slug: 'moss-stage3d-director',
    packId: 'skill.moss.stage3d',
    packTitle: '3D 导演舞台指南',
    description: '3D 舞台站位、角色朝向、姿态、机位书签、版本检查与幂等切图',
    markdown: MOSS_STAGE3D_SKILL_MD,
  },
] as const

export const OFFICIAL_SKILL_NAMES = OFFICIAL_SKILL_CATALOG.map((skill) => skill.name).join(', ')
export const GUIDE_TOPICS = ['all', 'tools', ...OFFICIAL_SKILL_CATALOG.map((skill) => skill.topic)] as const
export type GuideTopic = (typeof GUIDE_TOPICS)[number]

export function officialSkill(topic: Exclude<GuideTopic, 'all' | 'tools'>) {
  return OFFICIAL_SKILL_CATALOG.find((skill) => skill.topic === topic)!
}

export function composeOfficialGuide(tools: string, topic: GuideTopic = 'all'): string {
  if (topic === 'tools') return tools
  if (topic !== 'all') return officialSkill(topic).markdown
  const extra = OFFICIAL_SKILL_CATALOG.map((skill) => skill.markdown).filter((markdown) => !tools.includes(markdown))
  return [tools, ...extra].filter(Boolean).join('\n\n')
}
