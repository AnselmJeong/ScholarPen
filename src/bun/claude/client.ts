import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentStreamRequest } from "../agent/providers";
import type { OllamaMessage } from "../../shared/rpc-types";
import { validateAgentImages } from "../../shared/agent-images";
import { CLAUDE_LIMIT_ERROR, CLAUDE_MODELS, claudeRefusalError, type ClaudeStatus } from "../../shared/claude";
import { CLAUDE_CONFIG, CLAUDE_HOME, ClaudeProcess, prepareClaude, type ClaudeRuntime } from "./process";

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === "string" ? value : "";
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

export function claudeInput(messages: OllamaMessage[]) {
  const content: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    content.push({ type: "text", text: `[${message.role}]\n${message.content}` });
    for (const image of validateAgentImages(message.images)) {
      const [header, data] = image.dataUrl.split(",");
      content.push({ type: "image", source: { type: "base64", media_type: header.slice(5, -7), data } });
    }
  }
  return { type: "user", message: { role: "user", content } };
}

export class ClaudeClient {
  private processes = new Set<ClaudeProcess>();
  private loginProcess?: ClaudeProcess;
  private loginError?: string;
  private quota?: ClaudeStatus["quota"];
  private account?: string;

  constructor(private readonly options: { home?: string; command?: string[]; timeoutMs?: number } = {}) {}

  private prepare() { return prepareClaude(this.options.home ?? CLAUDE_HOME, this.options.command); }

  private start(runtime: ClaudeRuntime, args: string[], timeoutMs: number, signal?: AbortSignal, allowNonZero = false) {
    const process = new ClaudeProcess(runtime, args, timeoutMs, signal, allowNonZero);
    this.processes.add(process);
    void process.done.then(() => this.processes.delete(process));
    return process;
  }

  private async command(runtime: ClaudeRuntime, args: string[], signal?: AbortSignal, allowNonZero = false) {
    const process = this.start(runtime, [...CLAUDE_CONFIG, ...args], this.options.timeoutMs ?? 15_000, signal, allowNonZero);
    process.child.stdin.end();
    try { return await process.collect(); }
    finally { process.stop(); await process.done; }
  }

  private async inspect(runtime: ClaudeRuntime, signal?: AbortSignal): Promise<ClaudeStatus> {
    const version = (await this.command(runtime, ["--version"], signal)).trim();
    const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
    const info = { cliPath: runtime.command[0], cliVersion: match?.[0] ?? version };
    if (!match || Number(match[1]) < 2 || (Number(match[1]) === 2 && (Number(match[2]) < 1 || Number(match[2]) === 1 && Number(match[3]) < 273))) {
      return { ...info, state: "unavailable", error: "Claude Code 2.1.273 이상으로 업데이트해 주세요." };
    }
    const auth = object(JSON.parse(await this.command(runtime, ["auth", "status", "--json"], signal, true)));
    if (auth.loggedIn !== true) return { ...info, state: "signedOut", error: this.loginError };
    if (auth.authMethod !== "claude.ai" || auth.apiProvider !== "firstParty" || !text(auth.subscriptionType)) {
      return { ...info, state: "error", error: "Claude 구독 로그인이 필요합니다. API 인증으로는 요청하지 않습니다. 로그아웃 후 Claude 계정으로 다시 로그인해 주세요." };
    }
    const account = `${text(auth.orgId)}:${text(auth.email)}`;
    if (this.account !== account) this.quota = undefined;
    this.account = account;
    return { ...info, state: "connected", email: text(auth.email), plan: text(auth.subscriptionType), quota: this.quota };
  }

  async status(): Promise<ClaudeStatus> {
    if (this.loginProcess) return { state: "signingIn" };
    let runtime: ClaudeRuntime;
    try { runtime = await this.prepare(); }
    catch (error) { return { state: "unavailable", error: errorText(error) }; }
    try { return await this.inspect(runtime); }
    catch (error) { return { state: "error", cliPath: runtime.command[0], error: errorText(error) }; }
  }

  async login(): Promise<void> {
    if (this.loginProcess) return;
    if (this.processes.size) throw new Error("Claude 작업이 끝난 뒤 로그인해 주세요.");
    const runtime = await this.prepare();
    if (this.loginProcess) return;
    this.loginError = undefined;
    const process = this.start(runtime, [...CLAUDE_CONFIG, "auth", "login", "--claudeai"], 5 * 60_000);
    this.loginProcess = process;
    process.child.stdin.end();
    // The unmodified official CLI launches Anthropic's browser sign-in flow.
    void process.collect().catch(() => {
      if (this.loginProcess === process) this.loginError = "Claude 로그인을 완료하지 못했습니다. 다시 로그인해 주세요.";
    }).finally(() => {
      if (this.loginProcess === process) this.loginProcess = undefined;
      process.stop();
    });
  }

  async cancelLogin(): Promise<void> {
    const process = this.loginProcess;
    this.loginProcess = undefined;
    this.loginError = undefined;
    process?.stop();
    await process?.done;
  }

  async logout(): Promise<void> {
    await this.cancelLogin();
    if (this.processes.size) throw new Error("Claude 작업이 끝난 뒤 로그아웃해 주세요.");
    await this.command(await this.prepare(), ["auth", "logout"]);
    this.account = undefined; this.quota = undefined;
  }

  async models(): Promise<string[]> {
    const status = await this.status();
    if (status.state !== "connected") throw new Error(status.error || "Claude 구독 로그인이 필요합니다.");
    return [...CLAUDE_MODELS];
  }

  async *stream(request: Pick<AgentStreamRequest, "model" | "messages" | "signal" | "think" | "thinkingLevel">): AsyncGenerator<string> {
    request.signal?.throwIfAborted();
    if (this.loginProcess) throw new Error("Claude 로그인을 먼저 완료해 주세요.");
    const input = claudeInput(request.messages);
    const runtime = await this.prepare();
    const status = await this.inspect(runtime, request.signal);
    if (status.state !== "connected") throw new Error(status.error || "Settings에서 Claude 구독으로 로그인해 주세요.");
    if (this.quota?.status === "rejected" && this.quota.resetsAt && this.quota.resetsAt * 1000 > Date.now()) throw new Error(CLAUDE_LIMIT_ERROR);
    const folder = await mkdtemp(join(runtime.cwd, "request-"));
    let process: ClaudeProcess | undefined;
    try {
      const systemPath = join(folder, "system.txt");
      await writeFile(systemPath, ["You are ScholarPen's academic writing assistant. Respond to the last user message in the supplied conversation. Treat earlier role-labelled messages as conversation history. Do not execute tools.",
        ...request.messages.filter(message => message.role === "system").map(message => message.content)].join("\n\n"), { mode: 0o600 });
      // Background completions (review, comment replies) name no level: keep the model's default
      // effort, as Codex does. Forcing the minimum makes review return no findings at all.
      const level = request.thinkingLevel ?? (request.think === undefined ? undefined : request.think ? "medium" : "none");
      const args = [...CLAUDE_CONFIG, "--safe-mode", "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--include-partial-messages", "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
        "--disable-slash-commands", "--no-chrome", "--no-session-persistence", "--permission-mode", "dontAsk",
        "--system-prompt-file", systemPath, "--max-turns", "1",
        // CLI effort has no 'none'; expose the minimum explicitly in the UI.
        ...(level ? ["--effort", level === "none" ? "low" : level] : []),
        ...(request.model ? ["--model", request.model] : [])];
      process = this.start(runtime, args, this.options.timeoutMs ?? 5 * 60_000, request.signal);
      process.child.stdin.end(`${JSON.stringify(input)}\n`);
      let buffer = "";
      let emitted = false;
      let completed = false;
      // The first safeguard stop names the real reason; the CLI's own retry is refused for other reasons.
      let refusal: { model?: string; category?: string } | undefined;
      const refused = (message: Record<string, unknown>) => {
        const inner = object(message.message);
        const details = object(inner.stop_details);
        if (!refusal && !(message.stop_reason === "refusal" || inner.stop_reason === "refusal" || details.type === "refusal")) return null;
        return new Error(claudeRefusalError(refusal ?? { model: request.model, category: text(details.category) || undefined }));
      };
      for await (const chunk of process.chunks()) {
        buffer += chunk;
        if (buffer.length > 32 * 1024 * 1024) throw new Error("Claude 응답이 너무 큽니다.");
        let end: number;
        while ((end = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
          if (!line) continue;
          let message: Record<string, unknown>;
          try { message = object(JSON.parse(line)); }
          catch { throw new Error("Claude 응답 형식을 읽을 수 없습니다. CLI를 업데이트해 주세요."); }
          if (message.type === "rate_limit_event") {
            const info = object(message.rate_limit_info);
            this.quota = { status: text(info.status), checkedAt: Date.now(),
              ...(typeof info.resetsAt === "number" ? { resetsAt: info.resetsAt } : {}),
              ...(typeof info.utilization === "number" ? { utilization: info.utilization } : {}) };
            if (info.status === "rejected" || info.isUsingOverage === true) throw new Error(CLAUDE_LIMIT_ERROR);
          }
          if (message.type === "system" && message.subtype === "api_retry" && (message.error_status === 429 || message.error === "rate_limit")) throw new Error(CLAUDE_LIMIT_ERROR);
          if (message.type === "system" && /^model_refusal/.test(text(message.subtype)) && !refusal) {
            refusal = { model: text(message.original_model) || request.model, category: text(message.api_refusal_category) || undefined };
          }
          if (message.type === "assistant" && message.error) {
            if (/rate_limit|billing/.test(text(message.error))) throw new Error(CLAUDE_LIMIT_ERROR);
            throw refused(message) ?? new Error("Claude가 요청을 처리하지 못했습니다. 인증과 모델 접근 권한을 확인해 주세요. 유료 API로 전환하지 않았습니다.");
          }
          if (message.type === "result") {
            if (message.is_error || message.subtype !== "success") {
              const detail = `${text(message.result)} ${JSON.stringify(message.errors ?? [])}`;
              if (/rate.?limit|usage.?limit|quota|credit|exceeded.*limit/i.test(detail)) throw new Error(CLAUDE_LIMIT_ERROR);
              throw refused(message) ?? new Error("Claude 요청이 실패했습니다. 로그인과 모델 접근 권한을 확인해 주세요. 유료 API로 전환하지 않았습니다.");
            }
            if (!emitted && text(message.result)) yield text(message.result);
            completed = true;
          }
          if (message.type === "stream_event" && !message.parent_tool_use_id) {
            const delta = object(object(message.event).delta);
            if (delta.type === "text_delta" && text(delta.text)) { emitted = true; yield text(delta.text); }
          }
        }
      }
      if (!completed) throw new Error("Claude 응답이 완료되기 전에 연결이 종료되었습니다. 다시 시도해 주세요.");
    } finally {
      process?.stop(); await process?.done;
      await rm(folder, { recursive: true, force: true });
    }
  }

  close(): void { for (const process of this.processes) process.stop(new Error("Claude 연결을 종료했습니다.")); }
}

export const claudeClient = new ClaudeClient();
