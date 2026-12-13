
import type { CustomProvider } from "../ipc";
import { HOUSE_PROVIDER } from "./models";

/** The list row that adds a provider by hand; it is not one itself. */
export const CUSTOM_ADD_ID = "custom";

/** One way to connect. `key` methods sort last; `env` methods are not choices. */
export type ConnectMethodType = "oauth" | "key" | "env" | "external";

export interface ConnectMethod {
  id: string;
  type: ConnectMethodType;
  /** What the button or row says. */
  label: string;
  /** One line under it, saying what will happen. */
  hint?: string;
  /** `key` methods: the shape of the secret, shown inside the empty field. */
  placeholder?: string;
  /** `env` methods: the variable the runtime reads instead of a stored key. */
  env?: string;
  /** `oauth` methods: the page a browser opens, when there is no server flow. */
  start?: string;
}

export interface ConnectProviderDef {
  /** What the app shows and what the IPC calls carry. */
  id: string;
  name: string;
  /** The company that publishes the models, for the row's mark. */
  company: string;
  /** The provider id the engine routes on. */
  engine: string;
  /** One line under the name in the connect list. */
  blurb: string;
  /** Where a key is made. Opened by the button beside the field. */
  console: string;
  /** Every way this provider can be connected, sign-in first, key last. */
  methods: ConnectMethod[];
  /** Shown in the short list above the search box. */
  popular?: boolean;
  /** A provider the user added by hand: its entry, as the engine keeps it. */
  custom?: CustomProvider;
}

/**
 * The short list above the search box, in the order the connect screen shows
 * it: the house first, then the three companies most people already pay, then
 * the aggregators. Anything not named here is still in the full list, found by
 * the search box.
 */
export const POPULAR_CONNECT_IDS: string[] = [
  HOUSE_PROVIDER,
  "anthropic",
  "openai",
  "gemini",
  "openrouter",
  "deepseek"
];

/** A pasted key: the method every provider has, whatever else it offers. */
function keyMethod(placeholder: string): ConnectMethod {
  return {
    id: "api-key",
    type: "key",
    label: "API key",
    hint: "Paste a key from your own account.",
    placeholder
  };
}

function keyProvider(def: {
  id: string;
  name: string;
  company: string;
  blurb: string;
  console: string;
  env: string;
  placeholder: string;
}): ConnectProviderDef {
  return {
    id: def.id,
    name: def.name,
    company: def.company,
    engine: def.id,
    blurb: def.blurb,
    console: def.console,
    methods: [
      {
        id: "env",
        type: "env",
        label: def.env,
        hint: "Read from the environment; nothing is stored.",
        env: def.env
      },
      keyMethod(def.placeholder)
    ]
  };
}

/**
 * Every provider the connect screen can offer. Ordered the way the list reads
 * with no search typed: the house, the three big companies, then the rest.
 */
export const CONNECT_PROVIDERS: ConnectProviderDef[] = [
  {
    id: HOUSE_PROVIDER,
    name: "HORMACHUELOS",
    company: "HORMACHUELOS",
    engine: HOUSE_PROVIDER,
    blurb: "The house account - what the app already runs on.",
    console: "https://hormachuelos.com",
    popular: true,
    methods: [
      {
        id: "device",
        type: "oauth",
        label: "Sign in with your HORMACHUELOS account",
        hint: "Opens the browser and approves this PC, the same way /login does.",
        start: "https://hormachuelos.com/authorize.html"
      },
      {
        id: "env",
        type: "env",
        label: "Already signed in",
        hint: "The app signs in with the account this PC approved.",
        env: "HORMACHUELOS_API_KEY"
      },
      keyMethod("hrm_...")
    ]
  },
  {
    id: "anthropic",
    name: "Anthropic",
    company: "Anthropic",
    engine: "anthropic",
    blurb: "Claude models, billed to your Anthropic account.",
    console: "https://console.anthropic.com/settings/keys",
    popular: true,
    methods: [
      {
        id: "env",
        type: "env",
        label: "ANTHROPIC_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "ANTHROPIC_API_KEY"
      },
      keyMethod("sk-ant-...")
    ]
  },
  {
    id: "openai",
    name: "OpenAI",
    company: "OpenAI",
    engine: "openai",
    blurb: "GPT models, billed to your OpenAI account.",
    console: "https://platform.openai.com/api-keys",
    popular: true,
    methods: [
      {
        id: "env",
        type: "env",
        label: "OPENAI_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "OPENAI_API_KEY"
      },
      keyMethod("sk-proj-...")
    ]
  },
  {
    // The id is the engine's (`llm::provider_label`), so a saved key is the one
    // a run for that provider would look up. The name is what a person reads.
    id: "gemini",
    name: "Google",
    company: "Google",
    engine: "gemini",
    blurb: "Gemini models through Google's own API.",
    console: "https://aistudio.google.com/apikey",
    popular: true,
    methods: [
      {
        id: "env",
        type: "env",
        label: "GEMINI_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "GEMINI_API_KEY"
      },
      keyMethod("AIza...")
    ]
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    company: "OpenRouter",
    engine: "openrouter",
    blurb: "One key for most makers' models.",
    console: "https://openrouter.ai/keys",
    popular: true,
    methods: [
      {
        id: "env",
        type: "env",
        label: "OPENROUTER_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "OPENROUTER_API_KEY"
      },
      keyMethod("sk-or-...")
    ]
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    company: "DeepSeek",
    engine: "deepseek",
    blurb: "DeepSeek models, billed to your own account.",
    console: "https://platform.deepseek.com/api_keys",
    popular: true,
    methods: [
      {
        id: "env",
        type: "env",
        label: "DEEPSEEK_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "DEEPSEEK_API_KEY"
      },
      keyMethod("sk-...")
    ]
  },
  {
    id: "ollama",
    name: "Ollama",
    company: "Ollama",
    engine: "ollama",
    blurb: "Ollama's cloud lineup, on your own key.",
    console: "https://ollama.com/settings/keys",
    methods: [
      {
        id: "env",
        type: "env",
        label: "OLLAMA_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "OLLAMA_API_KEY"
      },
      keyMethod("ollama key")
    ]
  },
  {
    id: "commandcode",
    name: "Command Code",
    company: "Command Code",
    engine: "commandcode",
    blurb: "Command Code's model lineup, on your own key.",
    console: "https://commandcode.ai",
    methods: [
      {
        id: "env",
        type: "env",
        label: "COMMAND_CODE_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "COMMAND_CODE_API_KEY"
      },
      keyMethod("Command Code key")
    ]
  },
  {
    id: "opencode",
    name: "OpenCode Zen",
    company: "OpenCode",
    engine: "opencode",
    blurb: "OpenCode's Zen models, billed to your own account.",
    console: "https://opencode.ai/auth",
    methods: [
      {
        id: "env",
        type: "env",
        label: "OPENCODE_API_KEY",
        hint: "Read from the environment; nothing is stored.",
        env: "OPENCODE_API_KEY"
      },
      keyMethod("sk-...")
    ]
  },
  // Plans and gateways with a key page of their own. The two subscription
  // plans have ids of their own so a key pasted for a plan never meets the
  // app's own use of those gateways (`llm::gateway_id`).
  keyProvider({
    id: "opencodego",
    name: "OpenCode Go",
    company: "OpenCode",
    blurb: "OpenCode's Go plan, on your own key.",
    console: "https://opencode.ai/console",
    env: "OPENCODE_GO_API_KEY",
    placeholder: "sk-..."
  }),
  keyProvider({
    id: "opendesigncloud",
    name: "OpenDesign",
    company: "OpenDesign",
    blurb: "OpenDesign's Cloud API on your Go, Plus, Pro or Max plan.",
    console: "https://open-design.ai/help/cloud-api/",
    env: "OPENDESIGN_API_KEY",
    placeholder: "sk-amr-..."
  }),
  keyProvider({
    id: "groq",
    name: "Groq",
    company: "Groq",
    blurb: "Fast open models on Groq, billed to your own account.",
    console: "https://console.groq.com/keys",
    env: "GROQ_API_KEY",
    placeholder: "gsk_..."
  }),
  keyProvider({
    id: "together",
    name: "Together AI",
    company: "Together AI",
    blurb: "Open models on Together AI, billed to your own account.",
    console: "https://api.together.xyz/settings/api-keys",
    env: "TOGETHER_API_KEY",
    placeholder: "Together key"
  }),
  keyProvider({
    id: "fireworks",
    name: "Fireworks AI",
    company: "Fireworks AI",
    blurb: "Open models on Fireworks AI, billed to your own account.",
    console: "https://app.fireworks.ai/settings/users/api-keys",
    env: "FIREWORKS_API_KEY",
    placeholder: "fw_..."
  }),
  keyProvider({
    id: "mistral",
    name: "Mistral AI",
    company: "Mistral",
    blurb: "Mistral's own models, billed to your own account.",
    console: "https://console.mistral.ai/api-keys",
    env: "MISTRAL_API_KEY",
    placeholder: "Mistral key"
  }),
  keyProvider({
    id: "xai",
    name: "xAI",
    company: "xAI",
    blurb: "Grok models, billed to your own xAI account.",
    console: "https://console.x.ai",
    env: "XAI_API_KEY",
    placeholder: "xai-..."
  }),
  keyProvider({
    id: "cerebras",
    name: "Cerebras",
    company: "Cerebras",
    blurb: "Open models at Cerebras speed, billed to your own account.",
    console: "https://cloud.cerebras.ai",
    env: "CEREBRAS_API_KEY",
    placeholder: "csk-..."
  }),
  keyProvider({
    id: "moonshot",
    name: "Moonshot AI",
    company: "Moonshot AI",
    blurb: "Kimi models, billed to your own Moonshot account.",
    console: "https://platform.moonshot.ai/console/api-keys",
    env: "MOONSHOT_API_KEY",
    placeholder: "sk-..."
  }),
  keyProvider({
    id: "zai",
    name: "Z.ai",
    company: "Zhipu AI",
    blurb: "GLM models through Z.ai's own API.",
    console: "https://z.ai/manage-apikey/apikey-list",
    env: "ZAI_API_KEY",
    placeholder: "Z.ai key"
  }),
  keyProvider({
    id: "minimax",
    name: "MiniMax",
    company: "MiniMax",
    blurb: "MiniMax's own models, billed to your own account.",
    console: "https://platform.minimax.io/console/keys",
    env: "MINIMAX_API_KEY",
    placeholder: "MiniMax key"
  }),
  keyProvider({
    id: "qwen",
    name: "Alibaba Cloud",
    company: "Alibaba",
    blurb: "Qwen models through Alibaba Cloud Model Studio.",
    console: "https://www.alibabacloud.com/help/en/model-studio/get-api-key",
    env: "DASHSCOPE_API_KEY",
    placeholder: "sk-..."
  }),
  keyProvider({
    id: "siliconflow",
    name: "SiliconFlow",
    company: "SiliconFlow",
    blurb: "Open models on SiliconFlow, billed to your own account.",
    console: "https://cloud.siliconflow.com/account/ak",
    env: "SILICONFLOW_API_KEY",
    placeholder: "sk-..."
  }),
  keyProvider({
    id: "nvidia",
    name: "NVIDIA NIM",
    company: "Nvidia",
    blurb: "Open models on NVIDIA's hosted API, on your own key.",
    console: "https://build.nvidia.com/settings/api-keys",
    env: "NVIDIA_API_KEY",
    placeholder: "nvapi-..."
  }),
  keyProvider({
    id: "huggingface",
    name: "Hugging Face",
    company: "Hugging Face",
    blurb: "Models from many makers through Hugging Face, on your own token.",
    console: "https://huggingface.co/settings/tokens",
    env: "HF_TOKEN",
    placeholder: "hf_..."
  }),
  {
    // Not a provider itself: the row that adds one the list does not have.
    id: CUSTOM_ADD_ID,
    name: "Custom provider",
    company: "",
    engine: CUSTOM_ADD_ID,
    blurb: "Any server that speaks the OpenAI chat shape, under a name you choose.",
    console: "",
    methods: [
      {
        id: "custom",
        type: "key",
        label: "Add a custom provider",
        hint: "Name it, give its address, and a key if it needs one."
      }
    ]
  }
];

/** The rows the user added by hand, from `custom_providers`. */
let customRows: ConnectProviderDef[] = [];

/** Replace the hand-added rows whole, from the engine's list. */
export function setCustomConnectProviders(list: CustomProvider[]) {
  customRows = list.map((entry) => ({
    id: entry.id,
    name: entry.name,
    company: "",
    engine: entry.id,
    blurb: entry.baseUrl,
    console: "",
    methods: [
      {
        id: "edit",
        type: "key",
        label: "Change its address, key or models",
        hint: "The same form it was added with."
      }
    ],
    custom: entry
  }));
}

/** True for a provider the user added by hand (`config::is_custom_provider`). */
export function isCustomProviderId(id: string | null | undefined): boolean {
  return !!id && id.startsWith("custom-");
}

/** The row for one id, or undefined for an id nothing offers. */
export function connectProvider(id: string): ConnectProviderDef | undefined {
  return (
    CONNECT_PROVIDERS.find((provider) => provider.id === id) ??
    customRows.find((provider) => provider.id === id)
  );
}

/**
 * The methods a provider actually offers as choices: the environment one is a
 * note, not a button, so it is left out. Sign-ins stay first and keys last.
 */
export function connectMethods(provider: ConnectProviderDef): ConnectMethod[] {
  return provider.methods
    .filter((method) => method.type !== "env")
    .sort((a, b) => Number(a.type === "key") - Number(b.type === "key"));
}

/** The method that says "this is already set up here", when one exists. */
export function envMethod(provider: ConnectProviderDef): ConnectMethod | undefined {
  return provider.methods.find((method) => method.type === "env");
}

/**
 * The providers in the order the screen lists them: the popular few first, in
 * their own order, then everything else by name.
 */
export function orderedConnectProviders(): ConnectProviderDef[] {
  const popular = POPULAR_CONNECT_IDS.map((id) => connectProvider(id)).filter(
    (provider): provider is ConnectProviderDef => provider !== undefined
  );
  const rest = CONNECT_PROVIDERS.filter((provider) => !provider.popular).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  // The user's own additions sit right under the popular few.
  return [...popular, ...customRows, ...rest];
}

/** The name to paint for a provider id, for a status line. */
export function connectName(id: string): string {
  return connectProvider(id)?.name ?? id;
}
