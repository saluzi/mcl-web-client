/**
 * Browser half of the CAD MCP endpoint.
 *
 * The MCP server runs inside the Vite (or preview) process. It cannot touch
 * the scene directly, so it pushes commands over SSE and waits for the result.
 * This module owns that channel only; it has no knowledge of PM scripts
 * beyond the callback it is given.
 */

/** Result shared by the reference, OCCT-script and SMLib-script tools. */
export interface McpNodeResult {
  nodeId: string;
  name: string;
  bodyCount: number;
  /** Reference CAD format; absent for script nodes. */
  format?: string;
}

/**
 * `run_pm_script` additionally returns the verbatim PM service response,
 * including BREP files and optional snapshot domain objects.
 */
export interface McpPmScriptResult extends McpNodeResult {
  pmResult: Record<string, unknown>;
}

export interface McpRunOptions {
  /** Hide every other script node after the new PM node is created. */
  highlight?: boolean;
}

export interface McpBridgeOptions {
  runPmScript: (script: string, options?: McpRunOptions) => Promise<McpPmScriptResult>;
  loadReferenceFile: (name: string, content: string) => Promise<McpNodeResult>;
  runOcctScript: (name: string, script: string) => Promise<McpNodeResult>;
  runSmlibScript: (name: string, script: string) => Promise<McpNodeResult>;
  onLog?: (message: string, level?: 'debug' | 'info' | 'warn' | 'error') => void;
}

interface McpCommand {
  id: string;
  tool: string;
  script?: unknown;
  highlight?: unknown;
  name?: unknown;
  content?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class McpBridge {
  private source: EventSource | null = null;
  private connected = false;
  private disposed = false;
  private queue: Promise<void> = Promise.resolve();
  private commandCount = 0;

  constructor(private readonly options: McpBridgeOptions) {}

  /** Open (or reopen) the SSE channel. EventSource retries on its own. */
  connect(): void {
    if (this.source || this.disposed) return;
    const source = new EventSource('/api/mcp/events');
    this.source = source;
    source.addEventListener('open', () => {
      if (this.connected) return;
      this.connected = true;
      this.options.onLog?.('MCP bridge connected', 'info');
    });
    source.addEventListener('ready', () => {
      if (this.connected) return;
      this.connected = true;
      this.options.onLog?.('MCP bridge connected', 'info');
    });
    source.addEventListener('error', () => {
      if (!this.connected) return;
      this.connected = false;
      this.options.onLog?.('MCP bridge disconnected; retrying', 'warn');
    });
    source.addEventListener('command', (event) => {
      const data = (event as MessageEvent).data;
      if (typeof data !== 'string') return;
      this.enqueue(data);
    });
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** MCP endpoint an agent should use, relative to the application origin. */
  getEndpoint(): string {
    return new URL('/mcp', window.location.href).toString();
  }

  getCommandCount(): number {
    return this.commandCount;
  }

  dispose(): void {
    this.disposed = true;
    this.source?.close();
    this.source = null;
    this.connected = false;
  }

  private enqueue(raw: string): void {
    // Commands are serialized: PM evaluation mutates the scene and the app
    // blocks overlapping mutations anyway.
    this.queue = this.queue
      .then(() => this.handleCommand(raw))
      .catch((error) => {
        this.options.onLog?.(
          `MCP command handler failed: ${error instanceof Error ? error.message : String(error)}`,
          'error',
        );
      });
  }

  private async handleCommand(raw: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.options.onLog?.('Ignored an MCP command with invalid JSON', 'warn');
      return;
    }
    if (!isRecord(message) || typeof message.id !== 'string' || typeof message.tool !== 'string') {
      this.options.onLog?.('Ignored an MCP command without id/tool', 'warn');
      return;
    }
    const command = message as unknown as McpCommand;
    try {
      let result: McpPmScriptResult | McpNodeResult;
      if (command.tool === 'run_pm_script') {
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('run_pm_script requires a non-empty "script" string.');
        }
        result = await this.options.runPmScript(command.script, {
          highlight: command.highlight === true,
        });
      } else if (command.tool === 'load_ref_cad_file') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('load_ref_cad_file requires a non-empty "name" string.');
        }
        if (typeof command.content !== 'string' || command.content.trim().length === 0) {
          throw new Error('load_ref_cad_file requires non-empty "content".');
        }
        result = await this.options.loadReferenceFile(command.name, command.content);
      } else if (command.tool === 'run_occt_script') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('run_occt_script requires a non-empty "name" string.');
        }
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('run_occt_script requires a non-empty "script" string.');
        }
        result = await this.options.runOcctScript(command.name, command.script);
      } else if (command.tool === 'run_smlib_script') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('run_smlib_script requires a non-empty "name" string.');
        }
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('run_smlib_script requires a non-empty "script" string.');
        }
        result = await this.options.runSmlibScript(command.name, command.script);
      } else {
        throw new Error(`Unsupported MCP tool "${command.tool}".`);
      }
      this.commandCount += 1;
      await this.postResult({ id: command.id, ok: true, result });
    } catch (error) {
      await this.postResult({
        id: command.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async postResult(payload: Record<string, unknown>): Promise<void> {
    try {
      const response = await fetch('/api/mcp/result', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        this.options.onLog?.(`MCP result was rejected (HTTP ${response.status})`, 'warn');
      }
    } catch (error) {
      this.options.onLog?.(
        `MCP result could not be delivered: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'warn',
      );
    }
  }
}