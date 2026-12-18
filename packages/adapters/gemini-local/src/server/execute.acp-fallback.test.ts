import fs from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  processHooks,
  ensureAdapterExecutionTargetCommandResolvable,
  ensureAdapterExecutionTargetRuntimeCommandInstalled,
  executeGeminiAcp,
  readPaperclipRuntimeSkillEntries,
  resolveAdapterExecutionTargetCommandForLogs,
  runAdapterExecutionTargetProcess,
} = vi.hoisted(() => {
  const processHooks: {
    beforeProcess: null | ((args: unknown[]) => Promise<void>);
  } = { beforeProcess: null };
  return {
    processHooks,
    ensureAdapterExecutionTargetCommandResolvable: vi.fn(async () => undefined),
    ensureAdapterExecutionTargetRuntimeCommandInstalled: vi.fn(async () => undefined),
    executeGeminiAcp: vi.fn(async () => {
      throw new Error('Transform failed with 1 error: execute.ts:818:0: ERROR: Unexpected "<<"');
    }),
    readPaperclipRuntimeSkillEntries: vi.fn(async () => []),
    resolveAdapterExecutionTargetCommandForLogs: vi.fn(async () => "gemini"),
    runAdapterExecutionTargetProcess: vi.fn(async (...args: unknown[]) => {
      await processHooks.beforeProcess?.(args);
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        stdout: [
          JSON.stringify({ type: "init", session_id: "gemini-session-1" }),
          JSON.stringify({ type: "message", role: "assistant", content: "hello" }),
          JSON.stringify({
            type: "result",
            status: "success",
            stats: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 },
          }),
        ].join("\n"),
        stderr: "",
        pid: 123,
        startedAt: new Date().toISOString(),
      };
    }),
  };
});

vi.mock("./acp.js", () => ({
  createGeminiAcpExecutor: () => executeGeminiAcp,
  formatGeminiAcpFallbackMessage: (reason: string) =>
    `[paperclip] Gemini ACP default unavailable; falling back to Gemini CLI. ${reason} Set engine=acp to require ACP or engine=cli to silence this fallback.\n`,
  resolveGeminiExecutionEngineForRun: async (ctx: { config: Record<string, unknown> }) =>
    ctx.config.engine === "acp"
      ? { engine: "acp", explicit: true }
      : ctx.config.engine === "cli"
        ? { engine: "cli", explicit: true }
        : { engine: "acp", explicit: false },
}));

vi.mock("@paperclipai/adapter-utils/execution-target", async () => {
  const actual = await vi.importActual<typeof import("@paperclipai/adapter-utils/execution-target")>(
    "@paperclipai/adapter-utils/execution-target",
  );
  return {
    ...actual,
    ensureAdapterExecutionTargetCommandResolvable,
    ensureAdapterExecutionTargetRuntimeCommandInstalled,
    resolveAdapterExecutionTargetCommandForLogs,
    runAdapterExecutionTargetProcess,
  };
});

vi.mock("@paperclipai/adapter-utils/server-utils", async () => {
  const actual = await vi.importActual<typeof import("@paperclipai/adapter-utils/server-utils")>(
    "@paperclipai/adapter-utils/server-utils",
  );
  return {
    ...actual,
    readPaperclipRuntimeSkillEntries,
  };
});

import { execute } from "./execute.js";

function buildContext(config: Record<string, unknown> = {}) {
  return {
    runId: "run-1",
    agent: {
      id: "agent-1",
      companyId: "company-1",
      name: "Gemini Coder",
      adapterType: "gemini_local",
      adapterConfig: {},
    },
    runtime: {
      sessionId: null,
      sessionParams: null,
      sessionDisplayId: null,
      taskKey: null,
    },
    config: {
      env: { GEMINI_API_KEY: "test-key" },
      ...config,
    },
    context: {},
    onLog: vi.fn(async () => {}),
  };
}

describe("gemini_local ACP startup fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    processHooks.beforeProcess = null;
  });

  it("falls back to Gemini CLI when auto-selected ACP fails before execution starts", async () => {
    const ctx = buildContext();

    const result = await execute(ctx as never);

    expect(result.exitCode).toBe(0);
    expect(result.summary).toBe("hello");
    expect(executeGeminiAcp).toHaveBeenCalledTimes(1);
    expect(runAdapterExecutionTargetProcess).toHaveBeenCalledTimes(1);
    expect(ctx.onLog).toHaveBeenCalledWith(
      "stderr",
      expect.stringContaining("Gemini ACP startup failed"),
    );
    expect(ctx.onLog).toHaveBeenCalledWith(
      "stderr",
      expect.stringContaining('Unexpected "<<"'),
    );
  });

  it("keeps explicit ACP strict when startup fails", async () => {
    const ctx = buildContext({ engine: "acp" });

    await expect(execute(ctx as never)).rejects.toThrow('Unexpected "<<"');

    expect(runAdapterExecutionTargetProcess).not.toHaveBeenCalled();
  });

  it("passes Paperclip MCP connections to the direct Gemini CLI run", async () => {
    let settingsPath: string | null = null;
    processHooks.beforeProcess = async (args) => {
      const options = args[4] as { env: Record<string, string> };
      settingsPath = options.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
      expect(settingsPath).toBeTruthy();
      const settings = JSON.parse(await fs.readFile(settingsPath!, "utf8"));
      expect(settings.mcp.allowed).toEqual(["paperclip-neuralnext-engage-media-aaaaaaaa"]);
      expect(settings.mcpServers["paperclip-neuralnext-engage-media-aaaaaaaa"]).toEqual({
        type: "http",
        url: "https://media.example.test/mcp",
        headers: { Authorization: "Bearer scoped-test-token" },
      });
    };
    const ctx = buildContext({ engine: "cli" });
    Object.assign(ctx, {
      runtimeMcp: {
        getServers: () => [{
          name: "NeuralNext Engage Media",
          url: "https://media.example.test/mcp",
          token: "scoped-test-token",
          connectionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        }],
      },
    });

    const result = await execute(ctx as never);

    expect(result.exitCode).toBe(0);
    expect(settingsPath).toBeTruthy();
    await expect(fs.access(settingsPath!)).rejects.toThrow();
  });
});
