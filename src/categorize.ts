import Anthropic from "@anthropic-ai/sdk";
import type { LinkMeta } from "./metadata";

export interface Category {
  id: number;
  name: string;
  description: string;
}

export interface Categorization {
  category: string;
  title: string;
  summary: string;
  tags: string[];
}

const SYSTEM = `You file saved social-media posts and links into a personal library.
Given a link's metadata and the user's optional note, choose the single best category
from the list provided. Use the category descriptions as your guide. If nothing fits
reasonably, choose "Other".

Also return:
- title: a short, clear title (max ~80 chars). Keep the original title if it is already good.
- summary: one sentence on what the post is about or why it's useful.
- tags: 1-4 short lowercase tags (e.g. "prompting", "agentforce", "leg day", "vegetarian", "toddlers").

Metadata may be sparse (e.g. only a URL). Do your best from the URL, author and note.`;

export async function categorize(
  apiKey: string,
  model: string,
  baseURL: string | undefined,
  categories: Category[],
  url: string,
  meta: LinkMeta,
  note: string | null,
): Promise<Categorization> {
  const client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
  const names = categories.map((c) => c.name);

  const details = [
    `URL: ${url}`,
    `Platform: ${meta.platform}`,
    meta.author && `Author: ${meta.author}`,
    meta.title && `Title: ${meta.title}`,
    meta.description && `Description: ${meta.description.slice(0, 2000)}`,
    note && `User's note: ${note}`,
  ]
    .filter(Boolean)
    .join("\n");

  const categoryList = categories.map((c) => `- ${c.name}: ${c.description}`).join("\n");

  const response = await client.beta.messages.create({
    model,
    max_tokens: 4000,
    // Opus 5.5 always thinks; low effort keeps this quick and cheap for a simple classification.
    output_config: {
      effort: "low",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            category: { type: "string", enum: names },
            title: { type: "string" },
            summary: { type: "string" },
            tags: { type: "array", items: { type: "string" } },
          },
          required: ["category", "title", "summary", "tags"],
          additionalProperties: false,
        },
      },
    },
    // If a safety classifier declines, the API retries on a suitable fallback model in the same call.
    // (Haiku has no server-side fallback, so only send it for Opus/Sonnet/Fable.)
    ...(model.includes("haiku")
      ? {}
      : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: `Categories:\n${categoryList}\n\nSaved link:\n${details}`,
      },
    ],
  });

  if (response.stop_reason === "refusal") throw new Error("Claude declined to categorize this link");
  if (response.stop_reason === "max_tokens") throw new Error("Categorization was cut off");

  const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const parsed = JSON.parse(text) as Categorization;
  if (!names.includes(parsed.category)) parsed.category = "Other";
  parsed.tags = (parsed.tags ?? []).slice(0, 4).map((t) => t.toLowerCase().trim()).filter(Boolean);
  return parsed;
}
