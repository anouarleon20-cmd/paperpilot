export interface Config {
  port: number;
  host: string;
  dbPath: string;
  filesDir: string;
  anthropicKey: string | undefined;
  model: string;
  secureCookies: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 4400),
    host: env.HOST ?? "127.0.0.1",
    dbPath: env.PAPERPILOT_DB ?? "data/paperpilot.db",
    filesDir: env.PAPERPILOT_FILES ?? "data/files",
    anthropicKey: env.ANTHROPIC_API_KEY || undefined,
    model: env.PAPERPILOT_MODEL || "claude-opus-5-5",
    secureCookies: env.COOKIE_SECURE === "1",
  };
}
