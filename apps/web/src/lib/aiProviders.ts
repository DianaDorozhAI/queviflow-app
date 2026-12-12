import type { AiProvider } from "./api";

export const aiProviders: Record<AiProvider, { label: string; defaultModel: string }> = {
  openai: { label: "OpenAI API", defaultModel: "gpt-4.1-mini" },
  anthropic: { label: "Claude API", defaultModel: "claude-sonnet-4-6" },
  ollama: { label: "Ollama", defaultModel: "" },
  codex: { label: "Codex", defaultModel: "default" },
};
