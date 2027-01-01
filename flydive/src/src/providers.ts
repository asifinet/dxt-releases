/**
 * flyDive widget — provider catalogue.
 *
 * Mirrors dxtcli's config/providers.json (id, name, defaultBaseUrl).
 * Keep ids in sync with the engine config so selections round-trip.
 * Models are representative defaults; the engine can fetch the live list
 * from each provider's /models endpoint at runtime.
 */

import type { Provider } from "./components/SettingsDialog";

export const WIDGET_PROVIDERS: Provider[] = [
  // ── Local runtimes ───────────────────────────────────────────────��────
  { id: "ollama", label: "Ollama", baseUrl: "http://localhost:11434", models: ["llama3.2", "qwen2.5", "mistral", "phi4"] },
  { id: "lmstudio", label: "LM Studio", baseUrl: "http://192.168.100.8:1234/v1", models: ["local-model"] },
  { id: "vllm", label: "VLLM", baseUrl: "http://localhost:8000", models: ["local-model"] },
  { id: "llamacpp", label: "llama.cpp", baseUrl: "http://127.0.0.1:8080", models: ["local-model"] },
  { id: "omniroute", label: "OmniRoute", baseUrl: "http://localhost:20128/v1", models: ["local-model"] },
  { id: "macmini", label: "MacMini Gemma", baseUrl: "http://192.168.100.10:1234", models: ["gemma3"] },

  // ── Major cloud providers ─────────────────────────────────────────────
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", models: ["gpt-4o", "gpt-4o-mini", "o3", "gpt-3.5-turbo"] },
  { id: "google", label: "Google AI (Gemini)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", models: ["gemini-2.0-flash", "gemini-2.0-flash-lite", "gemini-1.5-pro"] },
  { id: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com/v1", models: ["claude-sonnet-4-5", "claude-3.5-sonnet", "claude-3.5-haiku"] },
  { id: "groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1", models: ["llama-3.3-70b-versatile", "mixtral-8x7b-32768", "gemma2-9b-it"] },
  { id: "mistral", label: "Mistral AI", baseUrl: "https://api.mistral.ai/v1", models: ["mistral-large-latest", "mistral-small-latest", "open-mixtral-8x22b"] },
  { id: "xai", label: "xAI (Grok)", baseUrl: "https://api.x.ai/v1", models: ["grok-3", "grok-2-latest"] },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", models: ["deepseek-chat", "deepseek-reasoner"] },
  { id: "cohere", label: "Cohere", baseUrl: "https://api.cohere.com/v2", models: ["command-r-plus", "command-r"] },
  { id: "perplexity", label: "Perplexity AI", baseUrl: "https://api.perplexity.ai", models: ["llama-3.1-sonar-large-128k-online", "sonar-pro"] },
  { id: "azure", label: "Azure OpenAI", baseUrl: "https://{resource}.openai.azure.com", models: ["gpt-4o", "gpt-35-turbo"] },
  { id: "awsbedrock", label: "AWS Bedrock", baseUrl: "", models: ["anthropic.claude-3-5-sonnet", "amazon.nova-pro"] },
  { id: "github", label: "GitHub Models", baseUrl: "https://models.inference.ai.azure.com", models: ["gpt-4o", "Meta-Llama-3.3-70B-Instruct"] },
  { id: "cloudflare", label: "Cloudflare Worker AI", baseUrl: "", models: ["@cf/meta/llama-3.3-70b-instruct", "@cf/mistralai/mistral-small-3.1-24b-instruct"] },

  // ── Routers & aggregators ─────────────────────────────────────────────
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", models: ["anthropic/claude-3.5-sonnet", "openai/gpt-4o", "meta-llama/llama-3.3-70b"] },
  { id: "tokenrouter", label: "TokenRouter", baseUrl: "https://api.tokenrouter.com/v1", models: ["auto"] },
  { id: "meganova", label: "MegaNova", baseUrl: "https://inference.meganova.ai/v1", models: ["auto"] },
  { id: "kilocode", label: "KiloCode", baseUrl: "https://api.kilocode.dev/v1", models: ["auto"] },
  { id: "opencode", label: "OpenCode", baseUrl: "https://opencode.ai/zen/v1", models: ["auto"] },
  { id: "lmsys", label: "LMSYS", baseUrl: "", models: ["auto"] },
  { id: "thinkingmachines", label: "Thinking Machines Lab", baseUrl: "https://tinker.thinkingmachines.dev/services/tinker-prod/oai/api/v1", models: ["tinker"] },
  { id: "dxtaifree", label: "DXTAI Free Models Provider", baseUrl: "", models: ["auto"] },

  // ── Inference clouds ──────────────────────────────────────────────────
  { id: "togetherai", label: "Together AI", baseUrl: "https://api.together.xyz/v1", models: ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "mistralai/Mixtral-8x22B"] },
  { id: "fireworks", label: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1", models: ["accounts/fireworks/models/llama-v3p3-70b-instruct"] },
  { id: "nvidia", label: "Nvidia NIM", baseUrl: "https://integrate.api.nvidia.com/v1", models: ["meta/llama-3.1-70b-instruct", "nvidia/llama-3.1-nemotron-70b"] },
  { id: "sambanova", label: "SambaNova", baseUrl: "https://api.sambanova.ai/v1", models: ["Meta-Llama-3.3-70B-Instruct", "DeepSeek-R1"] },
  { id: "cerebras", label: "Cerebras", baseUrl: "https://api.cerebras.ai/v1", models: ["llama3.1-8b", "llama3.3-70b"] },
  { id: "deepinfra", label: "DeepInfra", baseUrl: "https://api.deepinfra.com/v1/openai", models: ["meta-llama/Meta-Llama-3.1-70B-Instruct"] },
  { id: "nebius", label: "Nebius", baseUrl: "https://api.studio.nebius.com/v1", models: ["meta-llama/Llama-3.3-70B"] },
  { id: "novita", label: "Novita", baseUrl: "https://api.novita.ai/v3/openai", models: ["deepseek-v3"] },
  { id: "nscale", label: "NScale", baseUrl: "https://inference.api.nscale.com/v1", models: ["llama3.3-70b"] },
  { id: "featherless", label: "Featherless.ai", baseUrl: "https://api.featherless.ai/v1", models: ["meta-llama/Llama-3.3-70B-Instruct"] },
  { id: "inferencenet", label: "Inference.net", baseUrl: "https://api.inference.net/v1", models: ["auto"] },
  { id: "hyperbolic", label: "Hyperbolic", baseUrl: "https://api.hyperbolic.xyz/v1", models: ["meta-llama/Llama-3.3-70B"] },
  { id: "parasail", label: "Parasail", baseUrl: "https://api.parasail.io/v1", models: ["auto"] },
  { id: "mancer", label: "Mancer", baseUrl: "https://neuro.mancer.tech/v1", models: ["auto"] },
  { id: "redpill", label: "Redpill.ai", baseUrl: "https://api.redpill.ai/v1", models: ["auto"] },
  { id: "nineteen", label: "Nineteen.ai", baseUrl: "https://api.nineteen.ai/v1", models: ["auto"] },
  { id: "targon", label: "Targon", baseUrl: "https://api.targon.com/v1", models: ["auto"] },
  { id: "tensorblock", label: "TensorBlock", baseUrl: "https://api.tensorblock.co/v1", models: ["auto"] },
  { id: "maritaca", label: "Maritaca", baseUrl: "https://api.maritaca.ai/v1", models: ["sabia-3"] },

  // ── China / Asia providers ────────────────────────────────────────────
  { id: "alibaba", label: "Alibaba (Qwen)", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", models: ["qwen-max", "qwen-plus", "qwen-turbo"] },
  { id: "moonshot", label: "Moonshot (Kimi)", baseUrl: "https://api.moonshot.cn/v1", models: ["moonshot-v1-8k", "moonshot-v1-32k"] },
  { id: "hunyuan", label: "Hunyuan (Tencent)", baseUrl: "https://api.hunyuan.cloud.tencent.com/v1", models: ["hunyuan-pro", "hunyuan-standard"] },
  { id: "baichuan", label: "Baichuan", baseUrl: "https://api.baichuan-ai.com/v1", models: ["Baichuan4"] },
  { id: "stepfun", label: "Stepfun", baseUrl: "https://api.stepfun.com/v1", models: ["step-2-16k"] },
  { id: "yi", label: "01.ai (Yi)", baseUrl: "https://api.lingyiwanwu.com/v1", models: ["yi-lightning", "yi-large"] },
  { id: "siliconflow", label: "SiliconFlow", baseUrl: "https://api.siliconflow.com/v1", models: ["Qwen/Qwen2.5-72B-Instruct", "deepseek-ai/DeepSeek-V3"] },
  { id: "zhipu", label: "Zhipu (GLM)", baseUrl: "https://open.bigmodel.cn/api/paas/v4", models: ["glm-4", "glm-4-air"] },

  // ── Other ─────────────────────────────────────────────────────────────
  { id: "b.ai", label: "B.ai", baseUrl: "https://api.b.ai/v1", models: ["auto"] },
];