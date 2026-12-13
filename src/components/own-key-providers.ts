/**
 * The providers only a user's own key ever runs: the app sells no name under
 * them, so a pick on one is the user's own connection even before the connected
 * list has been read (`llm::own_only_provider`, `config::is_direct_provider`).
 *
 * No imports, so models.ts and the connect screen can both read it. A test
 * (connect-registry.test.mjs) keeps this list, the connect screen's rows, the
 * engine's table and the CLI's rows in step.
 */
export const OWN_KEY_ONLY_PROVIDERS: string[] = [
  "opencodego",
  "opendesigncloud",
  "groq",
  "together",
  "fireworks",
  "mistral",
  "xai",
  "cerebras",
  "moonshot",
  "zai",
  "minimax",
  "qwen",
  "siliconflow",
  "nvidia",
  "huggingface"
];
