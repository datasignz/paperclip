import fs from "node:fs/promises";
import path from "node:path";
import type { AdapterRuntimeMcpServer } from "@paperclipai/adapter-utils";

export interface GeminiMcpSettingsArtifact {
  directory: string;
  filePath: string;
}

export interface PaperclipGeminiMcpSettings {
  mcp: { allowed: string[] };
  mcpServers: Record<
    string,
    {
      type: "http";
      url: string;
      headers: { Authorization: string };
    }
  >;
}

function normalizeServerName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "server";
}

function buildGeminiServerNames(servers: AdapterRuntimeMcpServer[]): string[] {
  const usedNames = new Set<string>();
  return servers.map((server, index) => {
    const connectionSuffix =
      server.connectionId.replace(/[^a-z0-9]/gi, "").slice(0, 8) || String(index + 1);
    const baseName = `paperclip-${normalizeServerName(server.name)}-${connectionSuffix}`;
    let name = baseName;
    let suffix = 2;
    while (usedNames.has(name)) {
      name = `${baseName}-${suffix}`;
      suffix += 1;
    }
    usedNames.add(name);
    return name;
  });
}

export function buildPaperclipGeminiMcpSettings(
  servers: AdapterRuntimeMcpServer[],
): PaperclipGeminiMcpSettings {
  if (servers.length === 0) {
    throw new Error("At least one Paperclip-managed MCP server is required.");
  }

  for (const server of servers) {
    if (!server.url.trim() || !server.token.trim()) {
      throw new Error("Paperclip-managed Gemini MCP server configuration is incomplete.");
    }
  }

  const names = buildGeminiServerNames(servers);
  const mcpServers: PaperclipGeminiMcpSettings["mcpServers"] = {};
  servers.forEach((server, index) => {
    mcpServers[names[index]] = {
      type: "http",
      url: server.url,
      headers: { Authorization: `Bearer ${server.token}` },
    };
  });

  return {
    mcp: { allowed: names },
    mcpServers,
  };
}

export async function writePaperclipGeminiMcpSettings(
  servers: AdapterRuntimeMcpServer[],
  baseDirectory: string,
): Promise<GeminiMcpSettingsArtifact> {
  const settings = buildPaperclipGeminiMcpSettings(servers);
  const directory = await fs.mkdtemp(path.join(baseDirectory, ".paperclip-gemini-mcp-"));
  const filePath = path.join(directory, "settings.json");
  try {
    await fs.chmod(directory, 0o700);
    await fs.writeFile(filePath, JSON.stringify(settings), { encoding: "utf8", mode: 0o600 });
    await fs.chmod(filePath, 0o600);
    return { directory, filePath };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
