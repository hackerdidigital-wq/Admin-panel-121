import { GoogleGenAI } from '@google/genai';
import type { DetectedFeature, DeterministicIndexResult } from './sourceIndexer.ts';

export type GeminiTaskModel = 'gemini-4-hydrogen' | 'gemini-helium';

export function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export interface GeminiSourceAnalysisOutput {
  executiveSummary: string;
  architectureNotes: string[];
  additionalFeatures: Array<{
    featureKey: string;
    category: DetectedFeature['category'];
    title: string;
    description: string;
    status: DetectedFeature['status'];
    confidence: number;
    filePath: string;
    line: number;
    symbol: string;
    existingApiMatch: string;
    missingApiSpec: string;
  }>;
  recommendedPriorities: string[];
  riskFlags: string[];
}

export interface AssistantActionProposal {
  hasAction: boolean;
  actionType:
    | 'create_announcement'
    | 'create_offer'
    | 'update_feature_flag'
    | 'create_event_record'
    | 'none';
  title: string;
  summary: string;
  targetEndpoint: string;
  httpMethod: string;
  riskLevel: 'low' | 'medium' | 'high';
  payload: Record<string, unknown>;
}

export interface AssistantChatOutput {
  reply: string;
  proposal: AssistantActionProposal;
}

export async function runGeminiSourceReview(params: {
  apiKey: string;
  model?: GeminiTaskModel;
  index: DeterministicIndexResult;
  keyFileSnippets: Array<{ path: string; snippet: string }>;
}): Promise<{ ok: true; data: GeminiSourceAnalysisOutput; model: string; tokensEstimated: number } | { ok: false; status: number; error: string }> {
  const model: GeminiTaskModel = params.model || 'gemini-4-hydrogen';
  const snippetBlock = params.keyFileSnippets
    .slice(0, 12)
    .map((s) => `--- FILE: ${s.path} ---\n${s.snippet.slice(0, 3500)}`)
    .join('\n\n');

  const prompt = [
    'You are an Android/mobile software architect inspecting a sanitized source code project inside Aegis Enterprise Console.',
    'STRICT RULES:',
    '- Only cite files and symbols that appear in the digest or snippets below.',
    '- Never invent features, fake API endpoints, or pretend unverified connections are live.',
    '- Focus on identifying screens, buttons/menus/settings, currencies, levels, VIP/ranks, shop/offers, events/banners, APIs, and remote config readiness.',
    '',
    'DETERMINISTIC PROJECT DIGEST:',
    params.index.compactDigest,
    '',
    'KEY EXTRACTED SOURCE SLICES (SECRETS REDACTED):',
    snippetBlock || '(No extra slices provided.)',
  ].join('\n');

  const tokensEstimated = Math.ceil(prompt.length / 4);
  try {
    const ai = createGeminiClient(params.apiKey);
    const interaction = await ai.interactions.create({
      model,
      input: prompt,
      system_instruction:
        'Return strictly verified JSON matching the requested schema. Cite only real file paths from the input.',
      generation_config: { thinking_level: 'medium' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            executiveSummary: { type: 'string' },
            architectureNotes: { type: 'array', items: { type: 'string' } },
            additionalFeatures: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  featureKey: { type: 'string' },
                  category: { type: 'string' },
                  title: { type: 'string' },
                  description: { type: 'string' },
                  status: { type: 'string' },
                  confidence: { type: 'number' },
                  filePath: { type: 'string' },
                  line: { type: 'number' },
                  symbol: { type: 'string' },
                  existingApiMatch: { type: 'string' },
                  missingApiSpec: { type: 'string' },
                },
                required: ['featureKey', 'category', 'title', 'description', 'status', 'filePath'],
              },
            },
            recommendedPriorities: { type: 'array', items: { type: 'string' } },
            riskFlags: { type: 'array', items: { type: 'string' } },
          },
          required: ['executiveSummary', 'architectureNotes', 'additionalFeatures', 'recommendedPriorities', 'riskFlags'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return { ok: false, status: 502, error: 'Gemini returned an empty analysis response.' };
    }
    const parsed = JSON.parse(rawText) as GeminiSourceAnalysisOutput;
    return { ok: true, data: parsed, model, tokensEstimated };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gemini source analysis failed.';
    return { ok: false, status: 502, error: `Gemini API error: ${msg.slice(0, 240)}` };
  }
}

export async function runGeminiWorkspaceAssistant(params: {
  apiKey: string;
  appContext: {
    appId: number;
    appName: string;
    packageName: string;
    platform: string;
    features: Array<{ featureKey: string; title: string; status: string; existingApiMatch: string }>;
    flags: Array<{ key: string; isEnabled: boolean }>;
    announcementsCount: number;
    offersCount: number;
    recentMessages: Array<{ role: string; message: string }>;
  };
  question: string;
}): Promise<{ ok: true; data: AssistantChatOutput; model: string } | { ok: false; status: number; error: string }> {
  const model: GeminiTaskModel = 'gemini-helium';
  const prompt = [
    `APP WORKSPACE: ${params.appContext.appName} (${params.appContext.packageName || 'no-pkg'}, ${params.appContext.platform})`,
    `VERIFIED FEATURES (${params.appContext.features.length}): ${JSON.stringify(params.appContext.features.slice(0, 30))}`,
    `CURRENT FEATURE FLAGS: ${JSON.stringify(params.appContext.flags.slice(0, 30))}`,
    `ACTIVE ANNOUNCEMENTS: ${params.appContext.announcementsCount} | PRODUCTS/OFFERS: ${params.appContext.offersCount}`,
    `RECENT CONVERSATION: ${JSON.stringify(params.appContext.recentMessages.slice(-6))}`,
    '',
    `ADMIN REQUEST: ${params.question}`,
    '',
    'If the admin asks to CREATE/UPDATE/SCHEDULE a banner, announcement, event, promotional offer, or toggle a feature flag, populate "proposal" with hasAction=true and exact safe JSON payload. Otherwise set hasAction=false and actionType="none". Never invent private keys or unverified endpoints.',
  ].join('\n');

  try {
    const ai = createGeminiClient(params.apiKey);
    const interaction = await ai.interactions.create({
      model,
      input: prompt,
      system_instruction:
        'You are the built-in AI Admin Assistant inside Aegis Enterprise Console. You only have access to this single app workspace. Always propose changes as a preview requiring Admin approval before applying.',
      generation_config: { thinking_level: 'low' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            reply: { type: 'string' },
            proposal: {
              type: 'object',
              properties: {
                hasAction: { type: 'boolean' },
                actionType: {
                  type: 'string',
                  enum: [
                    'create_announcement',
                    'create_offer',
                    'update_feature_flag',
                    'create_event_record',
                    'none',
                  ],
                },
                title: { type: 'string' },
                summary: { type: 'string' },
                targetEndpoint: { type: 'string' },
                httpMethod: { type: 'string' },
                riskLevel: { type: 'string', enum: ['low', 'medium', 'high'] },
                payloadJsonString: { type: 'string' },
              },
              required: ['hasAction', 'actionType', 'title', 'summary', 'targetEndpoint', 'httpMethod', 'riskLevel', 'payloadJsonString'],
            },
          },
          required: ['reply', 'proposal'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return { ok: false, status: 502, error: 'Gemini returned an empty assistant response.' };
    }
    const parsed = JSON.parse(rawText) as {
      reply: string;
      proposal: {
        hasAction: boolean;
        actionType: AssistantActionProposal['actionType'];
        title: string;
        summary: string;
        targetEndpoint: string;
        httpMethod: string;
        riskLevel: 'low' | 'medium' | 'high';
        payloadJsonString: string;
      };
    };

    let payloadObj: Record<string, unknown> = {};
    if (parsed.proposal?.payloadJsonString) {
      try {
        const maybe = JSON.parse(parsed.proposal.payloadJsonString) as unknown;
        if (maybe && typeof maybe === 'object' && !Array.isArray(maybe)) {
          payloadObj = maybe as Record<string, unknown>;
        }
      } catch {
        payloadObj = {};
      }
    }

    return {
      ok: true,
      model,
      data: {
        reply: parsed.reply,
        proposal: {
          hasAction: Boolean(parsed.proposal?.hasAction),
          actionType: parsed.proposal?.actionType || 'none',
          title: parsed.proposal?.title || '',
          summary: parsed.proposal?.summary || '',
          targetEndpoint: parsed.proposal?.targetEndpoint || '',
          httpMethod: parsed.proposal?.httpMethod || 'POST',
          riskLevel: parsed.proposal?.riskLevel || 'low',
          payload: payloadObj,
        },
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gemini assistant error.';
    return { ok: false, status: 502, error: `Gemini API error: ${msg.slice(0, 240)}` };
  }
}

export async function runGeminiOpsAudit(params: {
  apiKey: string;
  prompt: string;
}): Promise<{ ok: true; text: string; model: string } | { ok: false; status: number; error: string }> {
  try {
    const ai = createGeminiClient(params.apiKey);
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: params.prompt,
      generation_config: { thinking_level: 'high' },
      store: false,
    });
    const text = interaction.output_text?.trim() || 'No response returned.';
    return { ok: true, text, model: 'gemini-4-hydrogen' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gemini API call failed.';
    return { ok: false, status: 502, error: `Gemini API error: ${msg.slice(0, 180)}` };
  }
}
