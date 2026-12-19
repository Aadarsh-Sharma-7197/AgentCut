import { GoogleGenAI } from "@google/genai";
import type { AgentStepDecision } from "@agentcut/shared";
import type { AgentPlanProvider, AgentExecutionContext } from "../agent-context.js";
import type { AgentToolRegistry } from "../agent-tools.js";
import { type GeminiConfig } from "../../../config/gemini.config.js";
import {
  GEMINI_DECISION_JSON_SCHEMA,
  MAX_GEMINI_RESPONSE_BYTES,
  validateGeminiDecision
} from "./gemini-schema.js";
import { buildGeminiPrompt, redactSensitiveText } from "./gemini-prompt.js";
import {
  AgentValidationError,
  AgentSecurityError,
  AgentTimeoutError,
  AgentCancellationError
} from "../agent-errors.js";

export interface GeminiClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: unknown;
      config?: Record<string, unknown>;
    }): Promise<{ text?: string | null }>;
  };
}

export class GeminiPlanProvider implements AgentPlanProvider {
  private readonly client: GeminiClientLike;
  private activeModel: string;

  constructor(
    private readonly config: GeminiConfig,
    private readonly toolRegistry: AgentToolRegistry,
    client?: GeminiClientLike
  ) {
    this.client = (client ?? new GoogleGenAI({ apiKey: config.apiKey, apiVersion: "v1beta" })) as unknown as GeminiClientLike;
    this.activeModel = config.model;
  }

  public async generateStep(context: AgentExecutionContext): Promise<AgentStepDecision> {
    context.checkCancellation();
    if (context.toolCallCount === 0 && this.toolRegistry.hasTool("get_timeline") &&
        /\b(?:repeat(?:ed|s)?|duplicat(?:e|ed|es))\b/i.test(context.prompt)) {
      return {type:"tool_call", toolName:"get_timeline", params:{}};
    }

    const { systemInstruction, userContent } = buildGeminiPrompt(
      context,
      this.toolRegistry
    );

    const fallback = process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-2.5-flash";
    const budget = Math.max(1, Math.min(this.config.timeoutMs, context.startedAt + context.limits.timeoutMs - Date.now()));
    const deadline = Date.now() + budget;
    const generate = async (model: string, attemptMs: number) => {
      const controller = new AbortController();
      const cancel = () => controller.abort(new AgentCancellationError());
      context.signal.addEventListener("abort", cancel, {once:true});
      if (context.signal.aborted) cancel();
      const timer = setTimeout(() => controller.abort(new AgentTimeoutError(attemptMs)), attemptMs);
      try {
        const stopped = new Promise<never>((_,reject) => {
          if (controller.signal.aborted) reject(controller.signal.reason);
          else controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {once:true});
        });
        const frames = context.visualFrames ?? [];
        const contents =
          frames.length > 0
            ? [
                {
                  role: "user",
                  parts: [
                    { text: userContent },
                    ...frames.map((frame) => ({
                      inlineData: {
                        mimeType: frame.mimeType,
                        data: frame.dataBase64
                      }
                    }))
                  ]
                }
              ]
            : userContent;
        return await Promise.race([stopped, this.client.models.generateContent({
          model, contents,
          config:{systemInstruction, abortSignal:controller.signal, responseMimeType:"application/json",
            responseJsonSchema:GEMINI_DECISION_JSON_SCHEMA, maxOutputTokens:this.config.maxOutputTokens,
            temperature:this.config.temperature,
            ...(model === "gemini-2.5-flash" ? {thinkingConfig:{thinkingBudget:0}} : {})}
        })]);
      } finally {
        clearTimeout(timer);
        context.signal.removeEventListener("abort",cancel);
      }
    };
    try {
      const primary = this.activeModel;
      const response = await generate(primary, primary === fallback ? budget : Math.max(1, Math.floor(budget / 2))).catch(err => {
        context.checkCancellation();
        if (primary === fallback || (!(err instanceof AgentTimeoutError) && Number(err?.status) !== 503)) throw err;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new AgentTimeoutError(budget);
        this.activeModel = fallback;
        return generate(fallback, remaining);
      });
      context.checkCancellation();

      const rawText = response.text;
      if (!rawText || typeof rawText !== "string") {
        throw new AgentValidationError("Gemini returned an empty response.");
      }

      const byteLength = Buffer.byteLength(rawText, "utf8");
      if (byteLength > MAX_GEMINI_RESPONSE_BYTES) {
        throw new AgentValidationError(
          `Gemini response exceeded maximum response byte limit of ${MAX_GEMINI_RESPONSE_BYTES} bytes (received ${byteLength} bytes).`
        );
      }

      if (rawText.trim().length === 0) {
        throw new AgentValidationError("Gemini returned an empty response.");
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText.trim());
      } catch (parseErr) {
        const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
        throw new AgentValidationError(
          `Malformed JSON returned by Gemini: ${redactSensitiveText(parseMsg)}`
        );
      }

      return validateGeminiDecision(parsedJson, this.toolRegistry, context);
    } catch (err) {
      if (err instanceof AgentCancellationError || context.signal.aborted) {
        throw new AgentCancellationError();
      }

      if (err instanceof AgentTimeoutError) {
        return {type:"fail",error:"The editing model did not respond before its deadline. Please retry the command."};
      }

      if (err instanceof AgentValidationError || err instanceof AgentSecurityError) {
        return {
          type: "fail",
          error: redactSensitiveText(err.message)
        };
      }

      const rawMsg = err instanceof Error ? err.message : String(err);
      const sanitized = redactSensitiveText(rawMsg);

      // Check for rate limits / quotas (429, RESOURCE_EXHAUSTED)
      if (
        sanitized.includes("429") ||
        sanitized.toLowerCase().includes("quota") ||
        sanitized.toLowerCase().includes("rate limit") ||
        sanitized.includes("RESOURCE_EXHAUSTED")
      ) {
        return {
          type: "fail",
          error: "Gemini provider rate limit exceeded. Please retry later."
        };
      }

      // Check for network errors or provider unavailable
      if (
        sanitized.includes("ECONNREFUSED") ||
        sanitized.includes("ETIMEDOUT") ||
        sanitized.includes("ENOTFOUND") ||
        sanitized.includes("503") ||
        sanitized.includes("UNAVAILABLE")
      ) {
        return {
          type: "fail",
          error: "The editing model is temporarily unavailable. Retry the command in a moment."
        };
      }

      console.error("[GeminiPlanProvider] Provider invocation error:", sanitized);
      return {
        type: "fail",
        error: `Gemini provider error: ${sanitized}`
      };
    }
  }
}
