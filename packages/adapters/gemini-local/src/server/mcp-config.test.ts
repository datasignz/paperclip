import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterRuntimeMcpServer } from "@paperclipai/adapter-utils";
import {
  buildPaperclipGeminiMcpSettings,
  writePaperclipGeminiMcpSettings,
} from "./mcp-config.js";

const tempDirs: string[] = [];

function server(overrides: Partial<AdapterRuntimeMcpServer> = {}): AdapterRuntimeMcpServer {
  return {
    name: "NeuralNext Media Engine",
    url: "https://media.example.test/mcp",
    token: "test-secret-token",
    connectionId: "12345678-1234-4234-8234-123456789abc",
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("Paperclip-managed Gemini MCP settings", () => {
  it("writes only runtime-provided HTTP servers and allowlists those names", () => {
    const settings = buildPaperclipGeminiMcpSettings([server()]);

    expect(settings).toEqual({
      mcp: { allowed: ["paperclip-neuralnext-media-engine-12345678"] },
      mcpServers: {
        "paperclip-neuralnext-media-engine-12345678": {
          type: "http",
          url: "https://media.example.test/mcp",
          headers: { Authorization: "Bearer test-secret-token" },
        },
      },
    });
  });

  it("creates unique safe names when connections collide", () => {
    const settings = buildPaperclipGeminiMcpSettings([
      server(),
      server({ name: "NeuralNext Media Engine", connectionId: "12345678-ffff-4fff-8fff-ffffffffffff" }),
    ]);

    expect(settings.mcp).toEqual({
      allowed: [
        "paperclip-neuralnext-media-engine-12345678",
        "paperclip-neuralnext-media-engine-12345678-2",
      ],
    });
  });

  it("stores settings in a run-scoped file with owner-only permissions", async () => {
    const artifact = await writePaperclipGeminiMcpSettings([server()]);
    tempDirs.push(artifact.directory);

    const parsed = JSON.parse(await fs.readFile(artifact.filePath, "utf8"));
    const stat = await fs.stat(artifact.filePath);

    expect(parsed.mcpServers["paperclip-neuralnext-media-engine-12345678"].headers.Authorization)
      .toBe("Bearer test-secret-token");
    expect(stat.mode & 0o777).toBe(0o600);
  });

  it("fails closed when a runtime server has no token", () => {
    expect(() => buildPaperclipGeminiMcpSettings([server({ token: " " })]))
      .toThrow("Paperclip-managed Gemini MCP server configuration is incomplete.");
  });
});
