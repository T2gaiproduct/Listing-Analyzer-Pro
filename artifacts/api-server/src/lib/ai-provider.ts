import { GoogleGenAI } from "@google/genai";
import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import { db, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { getOpenAIClient } from "./openai-client";
import { getGeminiClient } from "./gemini-client";

/** Faster/cheaper OpenAI chat model for listing audits (skill/custom routes still win). */
const LISTING_AUDIT_FAST_OPENAI_MODEL = "gpt-4.1-mini";
import { getClaudeClient, getClaudeChatModel } from "./claude-client";
import { getReplitClient } from "./replit-client";
import { resolveImageBuiltinProvider } from "./ai-image-provider-fallback.js";
import { notifyAdminsOpenAiBillingFromError } from "./openai-balance-notify.js";
import type { AiUseCase } from "./ai-use-cases.js";
import {
  clearCustomAiProviderCache,
  getCustomOpenAIClient,
  resolveAiBackend,
} from "./ai-custom-providers.js";
import { resolveSkillChatBackend } from "./admin-skill-chat-models.js";
import type { AIProvider } from "./ai-provider-types.js";

export type { AIProvider } from "./ai-provider-types.js";

let cachedProvider: AIProvider | null = null;
let cachedImageModels: Record<string, string> | null = null;

export async function getActiveProvider(): Promise<AIProvider> {
  if (cachedProvider) {
    return cachedProvider;
  }

  const [setting] = await db
    .select()
    .from(settingsTable)
    .where(eq(settingsTable.key, "ai_provider"));

  const provider = (setting?.value ?? "openai") as AIProvider;
  cachedProvider = provider;
  return provider;
}

/** OpenAI shut these down; map to the current Image API default replacement. */
const SHUTDOWN_OPENAI_IMAGE_MODELS: Record<string, string> = {
  "gpt-image-1": "gpt-image-2.6-sunburst",
  "gpt-image-1-mini": "gpt-image-2.6-sunburst",
  "gpt-image-1.5": "gpt-image-2.6-sunburst",
  "gpt-image-1.5-2025-12-16": "gpt-image-2.6-sunburst",
  "chatgpt-image-latest": "gpt-image-2.6-sunburst",
};

export const DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-2.6-sunburst";

/** Remap retired OpenAI image model ids so saved admin settings keep working. */
export function resolveCurrentImageModel(model: string): string {
  const trimmed = model.trim();
  return SHUTDOWN_OPENAI_IMAGE_MODELS[trimmed] ?? trimmed;
}

export async function getImageModel(provider: AIProvider): Promise<string> {
  if (cachedImageModels && cachedImageModels[provider]) {
    return cachedImageModels[provider];
  }

  const [setting] = await db
    .select()
    .from(settingsTable)
    .where(eq(settingsTable.key, `${provider}_image_model`));

  const defaults: Record<AIProvider, string> = {
    openai: DEFAULT_OPENAI_IMAGE_MODEL,
    gemini: "gemini-2.5-flash-image",
    claude: DEFAULT_OPENAI_IMAGE_MODEL,
    replit: DEFAULT_OPENAI_IMAGE_MODEL,
  };

  const raw = setting?.value ?? defaults[provider];
  const model = provider === "gemini" ? raw : resolveCurrentImageModel(raw);
  if (!cachedImageModels) cachedImageModels = {};
  cachedImageModels[provider] = model;
  return model;
}

export function clearProviderCache(): void {
  cachedProvider = null;
  cachedImageModels = null;
  clearCustomAiProviderCache();
}

function isGptImageModel(model: string): boolean {
  return model.startsWith("gpt-image") || model.startsWith("chatgpt-image");
}

function isDalleModel(model: string): boolean {
  return model.startsWith("dall-e");
}

type ImageSize = "1024x1024" | "1792x1024" | "1024x1792" | "512x512" | "256x256";

export type ImageGenerateOptions = {
  /** OpenAI gpt-image: high | standard (medium). DALL·E: hd | standard. */
  quality?: "high" | "standard";
  /**
   * Force gpt-image edit/generate size. Use `auto` when the input canvas aspect
   * must be preserved (e.g. A+ Premium side-extension outpaint).
   */
  gptImageSize?: "1024x1024" | "1536x1024" | "1024x1536" | "auto";
};

function mapGptImageQuality(quality?: ImageGenerateOptions["quality"]): "high" | "medium" | undefined {
  if (quality === "high") return "high";
  if (quality === "standard") return "medium";
  return undefined;
}

function mapDalleQuality(quality?: ImageGenerateOptions["quality"]): "hd" | "standard" | undefined {
  if (quality === "high") return "hd";
  if (quality === "standard") return "standard";
  return undefined;
}

function mapSizeForGptImage(size: ImageSize): "1024x1024" | "1536x1024" | "1024x1536" | "auto" {
  if (size === "1792x1024") return "1536x1024";
  if (size === "1024x1792") return "1024x1536";
  if (size === "1024x1024") return "1024x1024";
  return "auto";
}

export async function getAIClient(): Promise<OpenAI | GoogleGenAI | Anthropic> {
  const provider = await getActiveProvider();
  if (provider === "gemini") {
    return getGeminiClient();
  }
  if (provider === "claude") {
    return getClaudeClient();
  }
  if (provider === "replit") {
    return getReplitClient();
  }
  return getOpenAIClient();
}

export interface ChatCompletionResult {
  content: string;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
}

export async function generateChatCompletion(
  messages: Array<{ role: "system" | "user"; content: string }>,
  options: {
    maxTokens?: number;
    temperature?: number;
    useCase?: AiUseCase;
    /** ai_skills.ai_model route override (empty uses AI Settings routing). */
    skillChatRoute?: string;
  } = {},
): Promise<ChatCompletionResult> {
  const backend =
    (options.skillChatRoute
      ? (await resolveSkillChatBackend(options.skillChatRoute)) ?? (await resolveAiBackend(options.useCase))
      : await resolveAiBackend(options.useCase));

  if (backend.mode === "custom") {
    const client = await getCustomOpenAIClient(backend.profile, backend.apiKey);
    const response = await client.chat.completions.create({
      model: backend.profile.chatModel,
      max_completion_tokens: options.maxTokens ?? 2048,
      temperature: options.temperature ?? 0.7,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    });
    const content = response.choices[0]?.message?.content ?? "";
    return {
      content,
      usage: {
        promptTokens: response.usage?.prompt_tokens,
        completionTokens: response.usage?.completion_tokens,
        totalTokens: response.usage?.total_tokens,
      },
    };
  }

  const provider = backend.provider;

  if (provider === "gemini") {
    const client = await getGeminiClient();
    const model = "gemini-2.5-flash";

    const systemInstruction = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n");
    const userContent = messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n\n");

    const response = await client.models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: userContent }] }],
      config: {
        systemInstruction: systemInstruction || undefined,
        maxOutputTokens: options.maxTokens ?? 2048,
        temperature: options.temperature ?? 0.7,
      },
    });

    const text = response.text ?? "";
    return {
      content: text,
      usage: {
        promptTokens: response.usageMetadata?.promptTokenCount,
        completionTokens: response.usageMetadata?.candidatesTokenCount,
        totalTokens: response.usageMetadata?.totalTokenCount,
      },
    };
  }

  if (provider === "claude") {
    const client = await getClaudeClient();
    const model = await getClaudeChatModel();
    const systemInstruction = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const userContent = messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n\n");

    const response = await client.messages.create({
      model,
      max_tokens: options.maxTokens ?? 2048,
      ...(systemInstruction ? { system: systemInstruction } : {}),
      messages: [{ role: "user", content: userContent }],
    });

    const textBlock = response.content.find((b) => b.type === "text");
    const text = textBlock && textBlock.type === "text" ? textBlock.text : "";
    return {
      content: text,
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        totalTokens: response.usage.input_tokens + response.usage.output_tokens,
      },
    };
  }

  // Replit path — uses Replit AI Integrations proxy (OpenAI-compatible)
  const client = provider === "replit" ? getReplitClient() : await getOpenAIClient();
  // Listing audits are latency/cost sensitive — prefer a faster OpenAI chat model unless a
  // skill route / custom provider already overrode the backend above.
  const openaiChatModel =
    options.useCase === "listing_audit" ? LISTING_AUDIT_FAST_OPENAI_MODEL : "gpt-5.4";
  try {
    const response = await client.chat.completions.create({
      model: openaiChatModel,
      max_completion_tokens: options.maxTokens ?? 2048,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    });

    const content = response.choices[0]?.message?.content ?? "";
    return {
      content,
      usage: {
        promptTokens: response.usage?.prompt_tokens,
        completionTokens: response.usage?.completion_tokens,
        totalTokens: response.usage?.total_tokens,
      },
    };
  } catch (err) {
    if (provider === "openai") {
      void notifyAdminsOpenAiBillingFromError("content", err);
    }
    throw err;
  }
}

export interface ImageGenerationResult {
  buffer: Buffer;
  mimeType: string;
}

export async function generateImage(
  prompt: string,
  size: ImageSize = "1024x1024",
  options?: ImageGenerateOptions & { useCase?: AiUseCase },
): Promise<Buffer> {
  const backend = await resolveAiBackend(options?.useCase);
  if (backend.mode === "custom" && backend.profile.imageModel) {
    const client = await getCustomOpenAIClient(backend.profile, backend.apiKey);
    const model = resolveCurrentImageModel(backend.profile.imageModel);
    try {
      if (isGptImageModel(model) || isDalleModel(model)) {
        const quality = isGptImageModel(model)
          ? mapGptImageQuality(options?.quality)
          : mapDalleQuality(options?.quality);
        const response = await client.images.generate({
          model,
          prompt,
          size: isGptImageModel(model) ? mapSizeForGptImage(size) : size,
          ...(quality ? { quality } : {}),
        });
        const b64 = response.data?.[0]?.b64_json;
        if (!b64) throw new Error("No image data returned from custom provider.");
        return Buffer.from(b64, "base64");
      }
    } catch (err) {
      throw err;
    }
  }

  let provider = backend.mode === "builtin" ? backend.provider : await getActiveProvider();
  provider = await resolveImageBuiltinProvider(provider);
  const model = await getImageModel(provider);

  try {
  if (provider === "gemini") {
    const client = await getGeminiClient();
    const response = await client.models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        responseModalities: ["IMAGE"],
      },
    });

    const parts = response.candidates?.[0]?.content?.parts ?? [];
    const imagePart = parts.find((p) => p.inlineData);
    if (imagePart?.inlineData?.data) {
      return Buffer.from(imagePart.inlineData.data, "base64");
    }
    throw new Error("No image data returned from Gemini");
  }

  // Replit or OpenAI path
  const client = provider === "replit" ? getReplitClient() : await getOpenAIClient();
  if (isGptImageModel(model)) {
    const gptQuality = mapGptImageQuality(options?.quality);
    const response = await client.images.generate({
      model,
      prompt,
      size: mapSizeForGptImage(size),
      ...(gptQuality ? { quality: gptQuality } : {}),
    });
    const base64 = response.data?.[0]?.b64_json ?? "";
    if (!base64) throw new Error("No image data returned from AI");
    return Buffer.from(base64, "base64");
  }

  const dalleQuality = isDalleModel(model) ? mapDalleQuality(options?.quality) : undefined;
  const response = await client.images.generate({
    model,
    prompt,
    size: size === "1792x1024" || size === "1024x1792" || size === "1024x1024" ? size : "1024x1024",
    ...(dalleQuality ? { quality: dalleQuality } : {}),
    ...(isDalleModel(model) ? { response_format: "b64_json" as const } : {}),
  });

  const base64 = response.data?.[0]?.b64_json ?? "";
  if (!base64) throw new Error("No image data returned from AI");
  return Buffer.from(base64, "base64");
  } catch (err) {
    if (provider === "openai") {
      void notifyAdminsOpenAiBillingFromError("image", err);
    }
    throw err;
  }
}

export async function generateImageWithReference(
  prompt: string,
  imageFilePath: string,
  size: ImageSize = "1024x1024",
  options?: ImageGenerateOptions,
): Promise<Buffer> {
  const fs = await import("node:fs");
  let provider = await getActiveProvider();
  provider = await resolveImageBuiltinProvider(provider);
  const model = await getImageModel(provider);

  try {
  const buffer = fs.readFileSync(imageFilePath);
  const ext = imageFilePath.toLowerCase().split(".").pop() ?? "png";
  const mimeType = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/png";

  if (provider === "gemini") {
    const client = await getGeminiClient();
    const response = await client.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { data: buffer.toString("base64"), mimeType } },
            { text: prompt },
          ],
        },
      ],
      config: {
        responseModalities: ["IMAGE"],
      },
    });

    const parts = response.candidates?.[0]?.content?.parts ?? [];
    const imagePart = parts.find((p) => p.inlineData);
    if (imagePart?.inlineData?.data) {
      return Buffer.from(imagePart.inlineData.data, "base64");
    }
    throw new Error("No image data returned from Gemini image edit");
  }

  // Replit or OpenAI path
  const client = provider === "replit" ? getReplitClient() : await getOpenAIClient();
  const editParams: {
    model: string;
    image: File[];
    prompt: string;
    size?: "1024x1024" | "1536x1024" | "1024x1536" | "auto";
  } = {
    model,
    image: [new File([buffer], require("node:path").basename(imageFilePath), { type: mimeType })],
    prompt,
  };
  if (isGptImageModel(model)) {
    editParams.size = options?.gptImageSize ?? mapSizeForGptImage(size);
    const gptQuality = mapGptImageQuality(options?.quality);
    if (gptQuality) {
      (editParams as { quality?: "high" | "medium" }).quality = gptQuality;
    }
  }
  const response = await client.images.edit(editParams);

  const base64 = response.data?.[0]?.b64_json ?? "";
  if (!base64) throw new Error("No image data returned from AI image edit");
  return Buffer.from(base64, "base64");
  } catch (err) {
    if (provider === "openai") {
      void notifyAdminsOpenAiBillingFromError("image", err);
    }
    throw err;
  }
}

export async function editImages(
  imageFiles: string[],
  prompt: string,
  outputPath?: string,
): Promise<Buffer> {
  const fs = await import("node:fs");
  const path = await import("node:path");
  let provider = await getActiveProvider();
  provider = await resolveImageBuiltinProvider(provider);
  const model = await getImageModel(provider);

  try {
  const images = await Promise.all(
    imageFiles.map((file) => {
      const buffer = fs.readFileSync(file);
      const ext = file.toLowerCase().split(".").pop() ?? "png";
      const mimeType = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/png";
      return { buffer, mimeType, filename: path.basename(file) };
    }),
  );

  if (provider === "gemini") {
    const client = await getGeminiClient();
    type GeminiPart = { inlineData?: { data: string; mimeType: string }; text?: string };
    const parts: GeminiPart[] = images.map((img) => ({
      inlineData: { data: img.buffer.toString("base64"), mimeType: img.mimeType },
    }));
    parts.push({ text: prompt });

    const response = await client.models.generateContent({
      model,
      contents: [{ role: "user", parts }],
      config: {
        responseModalities: ["IMAGE"],
      },
    });

    const respParts = response.candidates?.[0]?.content?.parts ?? [];
    const imagePart = respParts.find((p) => p.inlineData);
    if (imagePart?.inlineData?.data) {
      const imageBytes = Buffer.from(imagePart.inlineData.data, "base64");
      if (outputPath) {
        fs.writeFileSync(outputPath, imageBytes);
      }
      return imageBytes;
    }
    throw new Error("No image data returned from Gemini image edit");
  }

  // Replit or OpenAI path
  const client = provider === "replit" ? getReplitClient() : await getOpenAIClient();
  const response = await client.images.edit({
    model,
    image: images.map(
      (img) => new File([img.buffer], img.filename, { type: img.mimeType }),
    ),
    prompt,
  });

  const base64 = response.data?.[0]?.b64_json ?? "";
  const imageBytes = Buffer.from(base64, "base64");
  if (outputPath) {
    fs.writeFileSync(outputPath, imageBytes);
  }
  return imageBytes;
  } catch (err) {
    if (provider === "openai") {
      void notifyAdminsOpenAiBillingFromError("image", err);
    }
    throw err;
  }
}
