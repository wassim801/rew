import crypto from 'crypto';
import fs from 'fs';
import {
  LONG_PROJECTS_DIR,
  longStore,
  resolveSafePath,
  store,
  type LongFormChapterInternal,
  type LongFormProjectInternal,
  type LongFormSceneInternal,
} from '../db';
import { generateCommentStrategy } from '../agents/commentEngagementAgent';
import { extractRetryDelayMs, formatGeminiError, isDailyQuotaError } from '../geminiClient';
import {
  runChapterScriptAndStoryboardAgent,
  runChapterStoryboardAgent,
  runMetadataPackagingAgent,
  runPromptUnderstandingAgent,
  runResearchAgent,
} from './agents';
import {
  assembleLongFormProject,
  packageLongFormExports,
  renderLongSceneClip,
  validateLongFormOutput,
} from './renderer';
import {
  analyzeRetentionLearnings,
  evaluateAllScenesRetention,
  generateRetentionPlan,
} from './retentionEngine';
import { generateProjectCaptionVisuals } from './captionVisuals';
import { generateHighCtrThumbnail } from './thumbnailEngine';
import { generateSceneVisualAsset } from './visualProvider';
import { generateSceneNarrationAudio } from './voiceProvider';

interface RunControl {
  pauseRequested: boolean;
  cancelRequested: boolean;
}

class PipelineInterruptedError extends Error {
  reason: 'paused' | 'cancelled';
  constructor(reason: 'paused' | 'cancelled') {
    super(`Pipeline ${reason}`);
    this.reason = reason;
  }
}

const activeRunControls = new Map<string, RunControl>();
const activeRunPromises = new Map<string, Promise<void>>();

export function isLongProjectActive(projectId: string): boolean {
  return activeRunPromises.has(projectId);
}

export function requestPauseLongProject(projectId: string): void {
  const ctrl = activeRunControls.get(projectId);
  if (ctrl) {
    ctrl.pauseRequested = true;
    longStore.updateProject(projectId, {
      stageMessage: 'Pausing cleanly after current step finishes...',
    });
  } else {
    const p = longStore.getProject(projectId);
    if (p && p.status !== 'completed' && p.status !== 'cancelled') {
      longStore.updateProject(projectId, {
        status: 'paused',
        stageMessage: 'Paused. Completed stages are saved—click Resume to continue.',
      });
    }
  }
}

export function requestCancelLongProject(projectId: string): void {
  const ctrl = activeRunControls.get(projectId);
  if (ctrl) {
    ctrl.cancelRequested = true;
    longStore.updateProject(projectId, {
      stageMessage: 'Cancelling production...',
    });
  } else {
    longStore.updateProject(projectId, {
      status: 'cancelled',
      stageMessage: 'Production cancelled by user.',
    });
  }
}

function recordJob(
  projectId: string,
  stage: string,
  status: 'running' | 'completed' | 'failed' | 'paused' | 'cancelled',
  detail: string
): void {
  if (!longStore.getProjectInternal(projectId)) return;
  const now = new Date().toISOString();
  try {
    longStore.upsertJob({
      id: `job_${projectId}_${stage}`,
      projectId,
      stage,
      status,
      detail,
      startedAt: now,
      completedAt: status === 'running' ? null : now,
    });
  } catch (err) {
    console.warn(`[LongForm] Skipped job log for ${projectId}/${stage}:`, err);
  }
}

function checkInterruption(projectId: string): void {
  const ctrl = activeRunControls.get(projectId);
  if (ctrl?.cancelRequested) throw new PipelineInterruptedError('cancelled');
  if (ctrl?.pauseRequested) throw new PipelineInterruptedError('paused');
  if (!longStore.getProjectInternal(projectId)) {
    throw new PipelineInterruptedError('cancelled');
  }
}

export function isRateLimitError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('rate-limit') ||
    msg.includes('too many requests')
  );
}

export async function interruptibleSleep(projectId: string, ms: number): Promise<void> {
  const stepMs = 500;
  let remaining = Math.max(0, ms);
  while (remaining > 0) {
    checkInterruption(projectId);
    const slice = Math.min(stepMs, remaining);
    await new Promise((resolve) => setTimeout(resolve, slice));
    remaining -= slice;
  }
  checkInterruption(projectId);
}

const DEFAULT_COOLDOWN_ROUNDS_MS = [30_000, 45_000, 65_000];

export async function runWithRateLimitCooldown<T>(
  projectId: string,
  stageLabel: string,
  fn: () => Promise<T>,
  cooldownRoundsMs: number[] = DEFAULT_COOLDOWN_ROUNDS_MS
): Promise<T> {
  for (let attempt = 0; attempt <= cooldownRoundsMs.length; attempt++) {
    checkInterruption(projectId);
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PipelineInterruptedError) {
        throw err;
      }
      if (isDailyQuotaError(err)) {
        throw err;
      }
      if (!isRateLimitError(err) || attempt === cooldownRoundsMs.length) {
        throw err;
      }

      const hintedMs = extractRetryDelayMs(err);
      const waitMs =
        hintedMs && hintedMs > 0 && hintedMs <= 120_000
          ? Math.max(cooldownRoundsMs[attempt], hintedMs + 2000)
          : cooldownRoundsMs[attempt];
      const totalSec = Math.ceil(waitMs / 1000);
      console.warn(
        `[LongForm] ${projectId} hit 429 rate limit during "${stageLabel}". Auto-cooling down ${totalSec}s (round ${
          attempt + 1
        }/${cooldownRoundsMs.length})...`
      );

      for (let rem = totalSec; rem > 0; rem--) {
        checkInterruption(projectId);
        if (rem === totalSec || rem % 3 === 0 || rem <= 3) {
          longStore.updateProject(projectId, {
            stageMessage: `${stageLabel} · Rate limit (429) cooling down — auto-resuming in ${rem}s (progress saved)...`,
          });
        }
        await interruptibleSleep(projectId, 1000);
      }

      longStore.updateProject(projectId, {
        stageMessage: `${stageLabel} · Resuming automatically...`,
      });
    }
  }
  throw new Error(`Exceeded rate-limit cooldown rounds during ${stageLabel}`);
}

export async function startOrResumeLongProject(
  projectId: string,
  options?: { assembleOnly?: boolean; refreshCaptionImages?: boolean }
): Promise<void> {
  const existing = activeRunPromises.get(projectId);
  if (existing) {
    return existing;
  }

  const ctrl: RunControl = { pauseRequested: false, cancelRequested: false };
  activeRunControls.set(projectId, ctrl);

  const runPromise = (async () => {
    try {
      const initialProject = longStore.getProjectInternal(projectId);
      if (!initialProject) return;
      let project: LongFormProjectInternal = initialProject;

      longStore.updateProject(projectId, {
        errorMessage: null,
        status: options?.refreshCaptionImages
          ? 'producing_visuals'
          : project.plan
          ? 'researching'
          : 'planning',
        stageMessage: options?.refreshCaptionImages
          ? 'Fetching caption-matched real images & smooth transitions for every scene...'
          : options?.assembleOnly
          ? 'Re-assembling edited scenes into final video...'
          : 'Starting or resuming long-form production pipeline...',
      });

      if (options?.refreshCaptionImages) {
        checkInterruption(projectId);
        recordJob(
          projectId,
          'caption_images',
          'running',
          'Matching real photographs & xfade transitions to subtitle captions'
        );
        const capRes = await generateProjectCaptionVisuals({
          project,
          chapters: longStore.listChapters(projectId),
          scenes: longStore.listScenesByProject(projectId),
          onProgress: (msg) => {
            longStore.updateProject(projectId, {
              status: 'producing_visuals',
              currentStage: 'producing_visuals',
              progress: 76,
              stageMessage: msg,
            });
          },
        });
        recordJob(
          projectId,
          'caption_images',
          'completed',
          `Matched ${capRes.fetchedImages}/${capRes.totalBeats} real images across ${capRes.updatedScenes} scenes`
        );
        longStore.updateProject(projectId, {
          progress: 85,
          stageMessage: `Matched ${capRes.fetchedImages}/${capRes.totalBeats} caption-synced images — re-rendering smooth transitions...`,
        });
      }

      if (!options?.assembleOnly && !options?.refreshCaptionImages) {
        // 1. Prompt Understanding & Project Plan
        let plan = project.plan;
        let chapters = longStore.listChapters(projectId);
        if (!plan || chapters.length === 0) {
          checkInterruption(projectId);
          longStore.updateProject(projectId, {
            status: 'planning',
            currentStage: 'planning',
            progress: 6,
            stageMessage: 'Planning chapter architecture, pacing, and word budget...',
          });
          recordJob(projectId, 'planning', 'running', 'Analyzing prompt & building chapter outline');

          plan = await runWithRateLimitCooldown(projectId, 'Planning chapters', () =>
            runPromptUnderstandingAgent(project)
          );
          const nextTitle =
            project.title === 'Untitled Long-Form Video' || !project.title.trim()
              ? plan.workingTitle
              : project.title;

          longStore.updateProject(projectId, {
            title: nextTitle,
            plan,
            progress: 12,
            stageMessage: `Planned ${plan.chapters.length} chapters (~${plan.totalTargetWords} words).`,
          });

          const chapterRows = plan.chapters.map((c) => ({
            id: `lch_${projectId}_${c.orderIndex}_${crypto.randomUUID().slice(0, 6)}`,
            orderIndex: c.orderIndex,
            title: c.title,
            summary: c.goal,
            targetDurationSec: Math.round(c.targetMinutes * 60),
            bgmMood: c.suggestedBgmMood,
          }));
          chapters = longStore.replaceChapters(projectId, chapterRows);
          recordJob(projectId, 'planning', 'completed', `Planned ${chapters.length} chapters`);
          project = longStore.getProjectInternal(projectId) ?? project;
          await interruptibleSleep(projectId, 1000);
        }

        // 1.5 FUNDAMENTAL RULE: Never generate a video before generating its Retention Plan
        let retentionPlan = project.retentionPlan ?? null;
        if (!retentionPlan) {
          checkInterruption(projectId);
          longStore.updateProject(projectId, {
            status: 'retention_planning',
            currentStage: 'retention_planning',
            progress: 14,
            stageMessage:
              'Audience Retention Engine: Building hook, open loops, pacing timeline & 12-technique plan...',
          });
          recordJob(
            projectId,
            'retention_planning',
            'running',
            'Designing pre-production retention plan from channel learnings'
          );

          const learningReport = analyzeRetentionLearnings(
            longStore.listRetentionAnalytics(),
            store.getGrowthWorkspace().retention
          );
          retentionPlan = await runWithRateLimitCooldown(
            projectId,
            'Building retention plan',
            () =>
              generateRetentionPlan({
                project,
                plan: plan!,
                research: project.research,
                learningReport,
                useAi: Boolean(process.env.GEMINI_API_KEY?.trim()),
              })
          );
          longStore.updateProject(projectId, {
            retentionPlan,
            progress: 15,
            stageMessage: `Retention plan locked (${retentionPlan.strategyLabel}) with ${retentionPlan.openLoops.length} open loops.`,
          });
          recordJob(
            projectId,
            'retention_planning',
            'completed',
            `Locked ${retentionPlan.strategyLabel} retention blueprint (${retentionPlan.timelineBeats.length} phases)`
          );
          project = longStore.getProjectInternal(projectId) ?? project;
          await interruptibleSleep(projectId, 800);
        }

        // 2. Research Agent (skip web search on locked verbatim fictional Shorts to keep script pure & save quota)
        let research = project.research;
        if (!research) {
          checkInterruption(projectId);
          if (plan?.isShortsMode && plan?.lockVerbatim) {
            research = {
              researchModeEnabled: false,
              summary: `Creative Shorts mode locked to user's exact scene sequence and narration: ${plan.subject}`,
              verifiedFacts: plan.chapters.flatMap((c) => c.keyBeats).slice(0, 8),
              keyChronology: [],
              researchedSources: [],
              knowledgeDisclaimer:
                'Skipped web search because Shorts & verbatim script lock mode is active.',
              generatedAt: new Date().toISOString(),
            };
            longStore.updateProject(projectId, {
              research,
              progress: 20,
              stageMessage: 'Verbatim Shorts lock active — skipping external research.',
            });
            recordJob(projectId, 'researching', 'completed', research.knowledgeDisclaimer);
            project = longStore.getProjectInternal(projectId) ?? project;
          } else {
            longStore.updateProject(projectId, {
              status: 'researching',
              currentStage: 'researching',
              progress: 17,
              stageMessage: project.researchMode
                ? 'Running live Google Search grounded research...'
                : 'Organizing background context from prompt & model knowledge...',
            });
            recordJob(projectId, 'researching', 'running', 'Compiling factual brief');

            research = await runWithRateLimitCooldown(projectId, 'Compiling research', () =>
              runResearchAgent({ project, plan: plan! })
            );
            longStore.updateProject(projectId, {
              research,
              progress: 20,
              stageMessage: research.researchModeEnabled
                ? `Compiled ${research.researchedSources.length} web source(s) & ${research.verifiedFacts.length} key facts.`
                : research.knowledgeDisclaimer,
            });
            recordJob(projectId, 'researching', 'completed', research.knowledgeDisclaimer);
            project = longStore.getProjectInternal(projectId) ?? project;
            await interruptibleSleep(projectId, 1000);
          }
        }

        // 3 & 4. Combined Chapter Scriptwriting + Storyboarding (1 Gemini call per chapter)
        chapters = longStore.listChapters(projectId);
        const userAssets = longStore
          .listAssets(projectId)
          .map(({ filePath: _fp, ...pub }) => pub);
        recordJob(
          projectId,
          'scripting',
          'running',
          `Writing scripts & storyboards for ${chapters.length} chapters`
        );
        let previousEnding = '';
        for (let i = 0; i < chapters.length; i++) {
          checkInterruption(projectId);
          const ch = chapters[i];
          const existingScenes = longStore.listScenesByChapter(ch.id);
          const hasScript = ch.scriptStatus === 'completed' && ch.scriptText.trim().length > 20;
          const hasStoryboard = ch.storyboardStatus === 'completed' && existingScenes.length > 0;

          if (hasScript && hasStoryboard) {
            previousEnding = ch.scriptText.slice(-260);
            continue;
          }

          if (hasScript && !hasStoryboard) {
            longStore.updateProject(projectId, {
              status: 'storyboarding',
              currentStage: 'storyboarding',
              progress: 36 + Math.round(((i + 0.5) / chapters.length) * 10),
              stageMessage: `Storyboarding scenes for Chapter ${i + 1}/${chapters.length}: ${ch.title}`,
            });
            longStore.updateChapter(ch.id, { storyboardStatus: 'running' });

            const storyboarded = await runWithRateLimitCooldown(
              projectId,
              `Storyboarding Chapter ${i + 1}/${chapters.length}`,
              () =>
                runChapterStoryboardAgent({
                  project,
                  plan: plan!,
                  chapterIndex: i,
                  chapterTitle: ch.title,
                  scriptText: ch.scriptText,
                  assets: userAssets,
                })
            );

            longStore.replaceChapterScenes(
              projectId,
              ch.id,
              i,
              storyboarded.map((sc, sIdx) => ({
                id: `lsc_${projectId}_c${i}_s${sIdx}_${crypto.randomUUID().slice(0, 5)}`,
                orderIndex: sIdx,
                ...sc,
              }))
            );
            longStore.updateChapter(ch.id, { storyboardStatus: 'completed' });
            previousEnding = ch.scriptText.slice(-260);
            if (i < chapters.length - 1) {
              await interruptibleSleep(projectId, 1200);
            }
            continue;
          }

          longStore.updateProject(projectId, {
            status: 'scripting',
            currentStage: 'scripting',
            progress: 21 + Math.round(((i + 0.5) / chapters.length) * 24),
            stageMessage: `Writing script & scenes for Chapter ${i + 1}/${chapters.length}: ${ch.title}`,
          });
          longStore.updateChapter(ch.id, { scriptStatus: 'running', storyboardStatus: 'running' });

          const combined = await runWithRateLimitCooldown(
            projectId,
            `Scripting Chapter ${i + 1}/${chapters.length}`,
            () =>
              runChapterScriptAndStoryboardAgent({
                project,
                plan: plan!,
                research,
                retentionPlan,
                chapterIndex: i,
                previousChapterEnding: previousEnding,
                assets: userAssets,
              })
          );

          longStore.updateChapter(ch.id, {
            scriptText: combined.scriptText,
            scriptStatus: 'completed',
          });
          longStore.replaceChapterScenes(
            projectId,
            ch.id,
            i,
            combined.scenes.map((sc, sIdx) => ({
              id: `lsc_${projectId}_c${i}_s${sIdx}_${crypto.randomUUID().slice(0, 5)}`,
              orderIndex: sIdx,
              ...sc,
            }))
          );
          longStore.updateChapter(ch.id, { storyboardStatus: 'completed' });
          previousEnding = combined.scriptText.slice(-260);

          if (i < chapters.length - 1) {
            await interruptibleSleep(projectId, 1200);
          }
        }
        recordJob(
          projectId,
          'scripting',
          'completed',
          `All ${chapters.length} chapter scripts & storyboards complete`
        );
        recordJob(projectId, 'storyboarding', 'completed', 'Storyboard complete');

        // 4.5 Pre-Render Intelligent Scene Retention Scoring (0–100 weighted rubric)
        checkInterruption(projectId);
        longStore.updateProject(projectId, {
          status: 'retention_scoring',
          currentStage: 'retention_scoring',
          progress: 46,
          stageMessage: 'Scoring every scene for curiosity, progression, emotion, visuals & pacing...',
        });
        recordJob(projectId, 'retention_scoring', 'running', 'Evaluating pre-render scene retention scores');

        const scenesToScore = longStore.listScenesByProject(projectId);
        const evalResult = evaluateAllScenesRetention(scenesToScore, retentionPlan);
        for (const [sceneId, score] of evalResult.scores.entries()) {
          longStore.updateScene(sceneId, { retentionScore: score });
        }
        longStore.updateProject(projectId, {
          retentionSummary: evalResult.summary,
          stageMessage: `Pre-render retention avg ${evalResult.summary.averageScore}/100 · ${evalResult.summary.weakSceneCount} scene(s) flagged for optional polish.`,
        });
        recordJob(
          projectId,
          'retention_scoring',
          'completed',
          `Avg retention score ${evalResult.summary.averageScore}/100 (${evalResult.summary.weakSceneCount} weak)`
        );

        // 5. Voice Production (TTS)
        const allScenes = longStore.listScenesByProject(projectId);
        const resolvedStyle = plan!.resolvedVisualStyle;
        recordJob(projectId, 'producing_audio', 'running', `Synthesizing voice for ${allScenes.length} scenes`);
        for (let i = 0; i < allScenes.length; i++) {
          checkInterruption(projectId);
          const sc = allScenes[i];
          if (
            sc.audioStatus === 'completed' &&
            sc.audioPath &&
            fs.existsSync(sc.audioPath) &&
            sc.audioDurationSec > 0.2
          ) {
            continue;
          }

          longStore.updateProject(projectId, {
            status: 'producing_audio',
            currentStage: 'producing_audio',
            progress: 47 + Math.round(((i + 0.5) / Math.max(1, allScenes.length)) * 21),
            stageMessage: `Generating narration voice (${project.voiceName}) · Scene ${i + 1}/${
              allScenes.length
            }`,
          });
          longStore.updateScene(sc.id, { audioStatus: 'running', errorMessage: null });

          try {
            const audioRes = await runWithRateLimitCooldown(
              projectId,
              `Voice TTS Scene ${i + 1}/${allScenes.length}`,
              () =>
                generateSceneNarrationAudio({
                  projectId,
                  sceneId: sc.id,
                  text: sc.narrationText,
                  languageCode: project.languageCode,
                  voiceName: project.voiceName,
                  visualStyle: resolvedStyle,
                  voiceEmotion: project.voiceEmotion ?? 'auto',
                })
            );
            longStore.updateScene(sc.id, {
              audioStatus: 'completed',
              audioPath: audioRes.audioPath,
              audioUrl: audioRes.audioUrl,
              audioDurationSec: audioRes.durationSec,
            });
          } catch (err) {
            if (err instanceof PipelineInterruptedError) {
              longStore.updateScene(sc.id, { audioStatus: 'pending' });
              throw err;
            }
            const msg = formatGeminiError(err);
            longStore.updateScene(sc.id, { audioStatus: 'failed', errorMessage: msg });
            throw err;
          }

          if (i < allScenes.length - 1) {
            await interruptibleSleep(projectId, 2500);
          }
        }
        recordJob(projectId, 'producing_audio', 'completed', 'Voice narration generated for all scenes');

        // 6. Visual Production (Sharp/SVG/Charts/Timelines/Quotes + User Assets + Optional ComfyUI)
        const scenesForVisuals = longStore.listScenesByProject(projectId);
        const chapterTitleById = new Map(
          longStore.listChapters(projectId).map((c) => [c.id, c.title])
        );
        recordJob(
          projectId,
          'producing_visuals',
          'running',
          `Creating visual plates for ${scenesForVisuals.length} scenes`
        );
        for (let i = 0; i < scenesForVisuals.length; i++) {
          checkInterruption(projectId);
          const sc = scenesForVisuals[i];
          if (
            sc.visualStatus === 'completed' &&
            sc.visualAssetPath &&
            fs.existsSync(sc.visualAssetPath)
          ) {
            continue;
          }

          longStore.updateProject(projectId, {
            status: 'producing_visuals',
            currentStage: 'producing_visuals',
            progress: 69 + Math.round(((i + 0.5) / Math.max(1, scenesForVisuals.length)) * 13),
            stageMessage: `Generating visual (${sc.visualMethod}) · Scene ${i + 1}/${
              scenesForVisuals.length
            }`,
          });
          longStore.updateScene(sc.id, { visualStatus: 'running', errorMessage: null });

          const visRes = await generateSceneVisualAsset({
            projectId,
            scene: sc,
            chapterTitle: chapterTitleById.get(sc.chapterId) || `Chapter ${sc.chapterIndex + 1}`,
            visualStyle: resolvedStyle,
            languageCode: project.languageCode,
            resolution: project.resolution,
            comfyuiUrl: project.comfyuiUrl,
          });
          longStore.updateScene(sc.id, {
            visualStatus: 'completed',
            visualAssetPath: visRes.visualAssetPath,
            visualAssetUrl: visRes.visualAssetUrl,
          });
        }

        // 6.5 Fetch Caption-Synced Real Photographs & Plan Smooth Transitions Between Every Beat
        const scenesForCaptionImages = longStore.listScenesByProject(projectId);
        const needsCaptionImages = scenesForCaptionImages.some(
          (s) => !(s.visualMethod === 'user-asset' && s.userAssetId) && (!s.visualBeats || s.visualBeats.length === 0)
        );
        if (needsCaptionImages) {
          checkInterruption(projectId);
          recordJob(
            projectId,
            'caption_images',
            'running',
            'Matching real photographs & xfade transitions to subtitle captions'
          );
          const capRes = await generateProjectCaptionVisuals({
            project,
            chapters: longStore.listChapters(projectId),
            scenes: scenesForCaptionImages,
            onProgress: (msg) => {
              longStore.updateProject(projectId, {
                status: 'producing_visuals',
                currentStage: 'producing_visuals',
                progress: 80,
                stageMessage: msg,
              });
            },
          });
          recordJob(
            projectId,
            'caption_images',
            'completed',
            `Matched ${capRes.fetchedImages}/${capRes.totalBeats} real images across ${capRes.updatedScenes} scenes`
          );
        }
        recordJob(projectId, 'producing_visuals', 'completed', 'All scene visuals & caption-synced images generated');

        // 7. Render Individual Scene Clips (Locked to Spoken Audio Duration)
        const scenesForRender = longStore.listScenesByProject(projectId);
        recordJob(
          projectId,
          'rendering_scenes',
          'running',
          `Rendering ${scenesForRender.length} motion clips`
        );
        for (let i = 0; i < scenesForRender.length; i++) {
          checkInterruption(projectId);
          const sc = scenesForRender[i];
          if (
            sc.renderStatus === 'completed' &&
            sc.renderPath &&
            fs.existsSync(sc.renderPath)
          ) {
            continue;
          }

          longStore.updateProject(projectId, {
            status: 'rendering_scenes',
            currentStage: 'rendering_scenes',
            progress: 83 + Math.round(((i + 0.5) / Math.max(1, scenesForRender.length)) * 9),
            stageMessage: `Rendering motion scene ${i + 1}/${scenesForRender.length} (${sc.cameraMotion})`,
          });
          longStore.updateScene(sc.id, { renderStatus: 'running', errorMessage: null });

          const rendered = await renderLongSceneClip({
            projectId,
            scene: sc,
            resolution: project.resolution,
          });
          longStore.updateScene(sc.id, {
            renderStatus: 'completed',
            renderPath: rendered.renderPath,
            renderUrl: rendered.renderUrl,
          });
        }
        recordJob(projectId, 'rendering_scenes', 'completed', 'All scenes rendered');
      }

      // 8. Final Assembly, Mixing, Subtitles, Thumbnail, QC & Packaging
      checkInterruption(projectId);
      const reloadedProject = longStore.getProjectInternal(projectId);
      if (!reloadedProject) throw new PipelineInterruptedError('cancelled');
      project = reloadedProject;
      const finalChapters = longStore.listChapters(projectId);
      const finalScenes = longStore.listScenesByProject(projectId);

      // Ensure any edited scenes whose render was invalidated get rendered before assembly
      for (let i = 0; i < finalScenes.length; i++) {
        checkInterruption(projectId);
        const sc = finalScenes[i];
        if (sc.renderStatus !== 'completed' || !sc.renderPath || !fs.existsSync(sc.renderPath)) {
          longStore.updateProject(projectId, {
            status: 'rendering_scenes',
            currentStage: 'rendering_scenes',
            progress: 90,
            stageMessage: `Rendering updated scene ${i + 1}/${finalScenes.length}...`,
          });
          const rendered = await renderLongSceneClip({
            projectId,
            scene: sc,
            resolution: project.resolution,
          });
          longStore.updateScene(sc.id, {
            renderStatus: 'completed',
            renderPath: rendered.renderPath,
            renderUrl: rendered.renderUrl,
          });
        }
      }

      const refreshedChapters = longStore.listChapters(projectId);
      const refreshedScenes = longStore.listScenesByProject(projectId);

      longStore.updateProject(projectId, {
        status: 'assembling',
        currentStage: 'assembling',
        progress: 93,
        stageMessage: 'Concatenating chapters, ducking music & mastering -14 LUFS audio...',
      });
      recordJob(projectId, 'assembling', 'running', 'Assembling master MP4 & subtitles');

      const assembled = await assembleLongFormProject({
        project,
        chapters: refreshedChapters,
        scenes: refreshedScenes,
        onProgress: (msg) => {
          longStore.updateProject(projectId, { stageMessage: msg });
        },
      });

      for (const [chId, info] of assembled.chapterDurations.entries()) {
        longStore.updateChapter(chId, {
          actualDurationSec: info.durationSec,
          chapterVideoPath: info.videoPath,
          chapterVideoUrl: info.videoUrl,
          assemblyStatus: 'completed',
        });
      }
      recordJob(projectId, 'assembling', 'completed', `Master assembled (${assembled.totalDurationSec}s)`);

      // QC + SEO Packaging + 16:9 YouTube Cover Thumbnail
      longStore.updateProject(projectId, {
        status: 'qc_checking',
        currentStage: 'qc_checking',
        progress: 97,
        stageMessage: 'Running Quality Control checks & generating YouTube export package...',
      });
      recordJob(projectId, 'qc_checking', 'running', 'Validating streams, audio & packaging exports');

      const postChapters = longStore.listChapters(projectId);
      const qcReport = await validateLongFormOutput({
        finalVideoPath: assembled.finalVideoPath,
        chapters: postChapters,
        scenes: refreshedScenes,
        resolution: project.resolution,
      });

      const resolvedStyle =
        project.plan?.resolvedVisualStyle ??
        (project.visualStyle === 'auto' ? 'documentary' : project.visualStyle);

      const seo = project.plan
        ? await runWithRateLimitCooldown(projectId, 'Generating SEO & cover metadata', () =>
            runMetadataPackagingAgent({
              project,
              plan: project.plan!,
              chaptersText: assembled.chaptersText,
            })
          )
        : {
            youtubeTitle: project.title,
            alternativeTitles: [project.title],
            description: `${project.prompt}\n\n${assembled.chaptersText}`,
            tags: ['documentary', resolvedStyle],
            thumbnailText: project.title.split(' ').slice(0, 4).join(' '),
            thumbnailBadge: project.languageCode.startsWith('ar')
              ? 'لا تفوت النهاية'
              : project.languageCode.startsWith('fr')
              ? 'JUSQU’À LA FIN'
              : 'WAIT FOR THIS',
            thumbnailEmojis: ['🔥'],
            thumbnailAlternatives: [],
          };

      const durMin = Math.max(1, Math.round(assembled.totalDurationSec / 60));
      const thumbRes = await generateHighCtrThumbnail({
        projectId,
        title: seo.youtubeTitle,
        hookText: seo.thumbnailText,
        badgeText: seo.thumbnailBadge,
        emojis: seo.thumbnailEmojis,
        visualStyle: resolvedStyle,
        languageCode: project.languageCode,
        durationLabel:
          assembled.totalDurationSec < 90
            ? `${Math.round(assembled.totalDurationSec)} SEC`
            : `${durMin} MIN`,
        aspectRatio: project.aspectRatio,
        resolution: project.resolution,
        scenes: refreshedScenes,
        backgroundVisualPath: refreshedScenes[0]?.visualAssetPath,
        alternatives: seo.thumbnailAlternatives,
        retentionPlan: project.retentionPlan ?? null,
      });

      const scriptExcerpt = postChapters
        .map((ch) => `## ${ch.title}\n${ch.scriptText || ''}`)
        .join('\n\n')
        .slice(0, 5000);
      let commentStrategy: Awaited<ReturnType<typeof generateCommentStrategy>> | null = null;
      try {
        commentStrategy = await runWithRateLimitCooldown(
          projectId,
          'Generating comment engagement strategy',
          () =>
            generateCommentStrategy({
              title: seo.youtubeTitle || project.title,
              description: seo.description,
              transcriptText: scriptExcerpt,
              durationSec: assembled.totalDurationSec,
              categoryName: resolvedStyle,
              format: 'long-form',
              brief: project.prompt,
              recentChannelQuestions: store.getRecentChannelQuestions(projectId, 40),
              useAi: Boolean(process.env.GEMINI_API_KEY?.trim()),
            })
        );
      } catch (err) {
        console.warn('[LongForm] Comment strategy generation failed (video export preserved):', err);
      }

      const pubProject = longStore.getProject(projectId);
      if (!pubProject) throw new PipelineInterruptedError('cancelled');
      const exportPack = await packageLongFormExports({
        project: pubProject,
        chapters: postChapters,
        scenes: refreshedScenes,
        finalVideoPath: assembled.finalVideoPath,
        thumbnailPath: thumbRes.thumbnailPath,
        srtPath: assembled.srtPath,
        vttPath: assembled.vttPath,
        chaptersText: assembled.chaptersText,
        qcReport,
        seo: {
          ...seo,
          thumbnailInsights: thumbRes.insights,
        },
        commentStrategy,
      });

      recordJob(projectId, 'qc_checking', 'completed', 'Quality control & export pack complete');

      longStore.updateProject(projectId, {
        status: 'completed',
        currentStage: 'completed',
        progress: 100,
        stageMessage: `Complete · ${postChapters.length} chapters · ${refreshedScenes.length} scenes · ${(
          assembled.totalDurationSec / 60
        ).toFixed(1)} min`,
        errorMessage: null,
        qcReport,
        exportPack,
        finalVideoPath: assembled.finalVideoPath,
        finalVideoUrl: assembled.finalVideoUrl,
        thumbnailPath: thumbRes.thumbnailPath,
        thumbnailUrl: thumbRes.thumbnailUrl,
        actualDurationSec: assembled.totalDurationSec,
      });
    } catch (err) {
      if (err instanceof PipelineInterruptedError) {
        if (longStore.getProjectInternal(projectId)) {
          longStore.updateProject(projectId, {
            status: err.reason,
            stageMessage:
              err.reason === 'paused'
                ? 'Paused cleanly. Completed scenes and chapters are preserved—click Resume to continue.'
                : 'Cancelled by user.',
          });
        }
        return;
      }
      if (!longStore.getProjectInternal(projectId)) {
        return;
      }
      const msg = formatGeminiError(err);
      longStore.updateProject(projectId, {
        status: 'failed',
        errorMessage: msg,
        stageMessage: `Failed: ${msg}`,
      });
      recordJob(projectId, 'pipeline', 'failed', msg);
    } finally {
      activeRunControls.delete(projectId);
      activeRunPromises.delete(projectId);
    }
  })();

  activeRunPromises.set(projectId, runPromise);
  return runPromise;
}

export async function regenerateSingleScene(params: {
  sceneId: string;
  regenAudio: boolean;
  regenVisual: boolean;
}): Promise<LongFormSceneInternal> {
  const scene = longStore.getScene(params.sceneId);
  if (!scene) {
    throw new Error('Scene not found.');
  }
  const project = longStore.getProjectInternal(scene.projectId);
  if (!project) {
    throw new Error('Parent long-form project not found.');
  }
  const chapter = longStore.getChapter(scene.chapterId);
  const resolvedStyle =
    project.plan?.resolvedVisualStyle ??
    (project.visualStyle === 'auto' ? 'documentary' : project.visualStyle);

  if (params.regenAudio) {
    longStore.updateScene(scene.id, { audioStatus: 'running', errorMessage: null });
    const audioRes = await generateSceneNarrationAudio({
      projectId: project.id,
      sceneId: scene.id,
      text: scene.narrationText,
      languageCode: project.languageCode,
      voiceName: project.voiceName,
      visualStyle: resolvedStyle,
      voiceEmotion: project.voiceEmotion ?? 'auto',
    });
    longStore.updateScene(scene.id, {
      audioStatus: 'completed',
      audioPath: audioRes.audioPath,
      audioUrl: audioRes.audioUrl,
      audioDurationSec: audioRes.durationSec,
    });
  }

  if (params.regenVisual) {
    const freshScene = longStore.getScene(scene.id)!;
    longStore.updateScene(scene.id, { visualStatus: 'running', errorMessage: null });
    const visRes = await generateSceneVisualAsset({
      projectId: project.id,
      scene: freshScene,
      chapterTitle: chapter?.title || `Chapter ${freshScene.chapterIndex + 1}`,
      visualStyle: resolvedStyle,
      languageCode: project.languageCode,
      resolution: project.resolution,
      comfyuiUrl: project.comfyuiUrl,
    });
    longStore.updateScene(scene.id, {
      visualStatus: 'completed',
      visualAssetPath: visRes.visualAssetPath,
      visualAssetUrl: visRes.visualAssetUrl,
    });
  }

  const readyScene = longStore.getScene(scene.id)!;
  longStore.updateScene(scene.id, { renderStatus: 'running' });
  const rendered = await renderLongSceneClip({
    projectId: project.id,
    scene: readyScene,
    resolution: project.resolution,
  });

  const updated = longStore.updateScene(scene.id, {
    renderStatus: 'completed',
    renderPath: rendered.renderPath,
    renderUrl: rendered.renderUrl,
  })!;

  longStore.updateProject(project.id, {
    stageMessage: `Scene ${scene.orderIndex + 1} (Chapter ${
      scene.chapterIndex + 1
    }) regenerated. Click Re-Assemble Final Video to update the master MP4.`,
  });

  return updated;
}

export function deleteLongProjectWorkspace(projectId: string): void {
  const dir = resolveSafePath(LONG_PROJECTS_DIR, projectId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
