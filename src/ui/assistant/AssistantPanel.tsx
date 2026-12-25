/**
 * The assistant tab of the right dock.
 *
 * It is a plain assistant-ui thread fed by the bridge in
 * `server/assistant_bridge.mjs` through the legacy Vercel data-stream
 * protocol. The bridge translates DSH notifications into data-stream chunks,
 * so nothing here knows about DSH itself:
 *
 * - assistant text  -> data-stream text deltas      -> Markdown
 * - DSH reasoning   -> data-stream reasoning deltas -> collapsible card
 * - tool calls      -> data-stream tool events      -> tool cards
 * - DSH sub-agents  -> `dsh_subagent` tool parts nested through `parentId`
 *                      -> recursive `<AgentCard>`s
 */
import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from '@assistant-ui/react';
import type {
  Attachment,
  FileMessagePartProps,
  ImageMessagePartProps,
  PartState,
  ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { useDataStreamRuntime } from '@assistant-ui/react-data-stream';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from 'react';
import remarkGfm from 'remark-gfm';
import type { Components } from 'react-markdown';

import { onLanguageChange, t, type MessageKey } from '../i18n';
import { icon } from '../icons';
import {
  createWorkspaceAttachmentAdapter,
  createWorkspaceReferenceFile,
} from './attachments';
import {
  extractWorkspaceArtifacts,
  workspacePathFromHref,
} from './artifacts';
import {
  fetchAssistantHealth,
  fetchAssistantModels,
  fetchWorkspaceFileBlob,
} from './client';
import { createAssistantHistory } from './history';
import {
  assistantAuthHeaders,
  assistantChatUrl,
  getAssistantSettings,
  setAssistantModel,
  startNewAssistantSession,
  subscribeAssistantSettings,
  type AssistantSettings,
} from './settings';
import {
  emptyAssistantState,
  resolveAssistantRoute,
  type AssistantCatalog,
  type AssistantConnectionStatus,
  type AssistantPanelOptions,
  type AssistantRoute,
  type AssistantRuntimeState,
  type WorkspaceReferenceSelection,
} from './types';

// ---------------------------------------------------------------------------
// Language store: re-render open React trees when the UI language changes.
// ---------------------------------------------------------------------------

let languageVersion = 0;
const languageListeners = new Set<() => void>();

function subscribeLanguage(listener: () => void): () => void {
  languageListeners.add(listener);
  return () => languageListeners.delete(listener);
}

function readLanguageVersion(): number {
  return languageVersion;
}

function notifyAssistantLanguage(): void {
  languageVersion += 1;
  for (const listener of languageListeners) listener();
}

let languageHookInstalled = false;
function installLanguageHook(): void {
  if (languageHookInstalled) return;
  languageHookInstalled = true;
  onLanguageChange(() => notifyAssistantLanguage());
}

export function notifyAssistantLanguageChange(): void {
  installLanguageHook();
  notifyAssistantLanguage();
}

function useLanguageVersion(): number {
  installLanguageHook();
  return useSyncExternalStore(subscribeLanguage, readLanguageVersion, readLanguageVersion);
}

/** Translate and re-render when the language changes. */
function useLabel(): typeof t {
  useLanguageVersion();
  return t;
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

function Icon({ name }: { name: string }) {
  return (
    <span
      className="assistant-icon"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: icon(name) }}
    />
  );
}

interface AssistantUiContextValue {
  showReasoning: boolean;
  openSettings: () => void;
  startNewSession: () => void;
}

const AssistantUiContext = createContext<AssistantUiContextValue>({
  showReasoning: true,
  openSettings: () => {},
  startNewSession: () => {},
});

interface AgentGroupInfo {
  type: `group-${string}`;
  status: { type: string } & Record<string, unknown>;
  counts: {
    readonly running: number;
    readonly complete: number;
    readonly incomplete: number;
    readonly requiresAction: number;
  };
  indices: readonly number[];
  timing?: { readonly startedAt: number; readonly completedAt?: number };
}

const AGENT_GROUP_PREFIX = 'group-agent:';

function agentKeys(parentId: string | undefined): (`group-${string}`)[] | null {
  if (!parentId || !parentId.startsWith('agent:')) return null;
  const segments = parentId
    .slice('agent:'.length)
    .split('/')
    .filter(Boolean);
  if (segments.length === 0) return null;
  const keys: (`group-${string}`)[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const path = segments.slice(0, index + 1).join('/');
    keys.push(`${AGENT_GROUP_PREFIX}${encodeURIComponent(path)}`);
  }
  return keys;
}

function groupAgentPath(key: string): string {
  const encoded = key.startsWith(AGENT_GROUP_PREFIX)
    ? key.slice(AGENT_GROUP_PREFIX.length)
    : key;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function groupByPart(part: PartState): (`group-${string}`)[] | null {
  // `parentId` lives on text/tool parts but not on the data-part variant of
  // the public union, so read it structurally.
  return agentKeys((part as { parentId?: string }).parentId);
}

function formatDuration(startedAt: number, completedAt?: number): string {
  const end = completedAt ?? Date.now();
  const seconds = Math.max(0, end - startedAt) / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function truncate(value: string, limit = 12000): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}\n… (${value.length - limit} more characters)`;
}

function toolSummary(part: ToolCallMessagePartProps): string {
  const { args } = part;
  if (args && typeof args === 'object') {
    const record = args as Record<string, unknown>;
    for (const key of ['command', 'cmd', 'path', 'file_path', 'filename', 'query', 'url']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) {
        return value.length > 120 ? `${value.slice(0, 117)}…` : value;
      }
    }
    const firstString = Object.values(record).find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    );
    if (firstString) {
      return firstString.length > 120 ? `${firstString.slice(0, 117)}…` : firstString;
    }
  }
  if (typeof part.argsText === 'string' && part.argsText.trim()) {
    return part.argsText.trim().slice(0, 120);
  }
  return '';
}

function toolState(part: ToolCallMessagePartProps): 'running' | 'done' | 'failed' {
  if (part.status?.type === 'running') return 'running';
  if (part.isError || part.status?.type === 'incomplete') return 'failed';
  return 'done';
}

/** Open Markdown links in a new tab without navigating the CAD app away. */
const markdownContainerProps = {
  onClick: (event: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor || !anchor.href) return;
    event.preventDefault();
    window.open(anchor.href, '_blank', 'noopener,noreferrer');
  },
};

// ---------------------------------------------------------------------------
// Message parts
// ---------------------------------------------------------------------------

function UserTextPart() {
  const text = useAuiState((state) => (state.part.type === 'text' ? state.part.text : ''));
  return <div className="assistant-user-text">{text}</div>;
}

function AssistantTextPart() {
  const text = useAuiState((state) => (state.part.type === 'text' ? state.part.text : ''));
  return (
    <>
      <MarkdownTextPrimitive
        className="assistant-markdown"
        remarkPlugins={[remarkGfm]}
        containerProps={markdownContainerProps}
        components={markdownArtifactComponents}
      />
      <WorkspaceArtifacts text={text} />
    </>
  );
}

function ReasoningPart() {
  const tr = useLabel();
  const { showReasoning } = useContext(AssistantUiContext);
  const part = useAuiState((state) => (state.part.type === 'reasoning' ? state.part : null));
  const running = part?.status.type === 'running';
  const [open, setOpen] = useState(running);

  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);

  if (!showReasoning || !part || !part.text.trim()) return null;

  return (
    <div
      className={`assistant-reasoning${open ? ' is-open' : ''}`}
      data-assistant="reasoning"
    >
      <button
        type="button"
        className="assistant-reasoning-head"
        aria-expanded={open}
        title={tr('assistant.reasoningToggle')}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="spark" />
        <span className="assistant-reasoning-title">{tr('assistant.reasoning')}</span>
        {running ? (
          <span className="assistant-typing assistant-typing-sm" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        ) : null}
        <span className="assistant-chevron" aria-hidden="true" />
      </button>
      {open ? (
        <div className="assistant-reasoning-body">
          <MarkdownTextPrimitive
            className="assistant-markdown assistant-markdown-reasoning"
            remarkPlugins={[remarkGfm]}
            smooth={false}
            containerProps={markdownContainerProps}
            components={markdownArtifactComponents}
          />
        </div>
      ) : null}
    </div>
  );
}

function ToolCallCard({ part }: { part: ToolCallMessagePartProps }) {
  const tr = useLabel();
  const [open, setOpen] = useState(false);
  const state = toolState(part);
  const summary = toolSummary(part);
  const resultFull = part.result === undefined ? '' : formatValue(part.result);
  const resultText = truncate(resultFull);
  const argsText = part.argsText?.trim() || (part.args ? formatValue(part.args) : '');

  return (
    <div
      className={`assistant-tool is-${state}`}
      data-assistant="tool"
      data-tool={part.toolName}
    >
      <button
        type="button"
        className="assistant-tool-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="assistant-tool-glyph">
          <Icon name={state === 'failed' ? 'alert' : state === 'running' ? 'gear' : 'check'} />
        </span>
        <span className="assistant-tool-name">{part.toolName}</span>
        {summary ? <span className="assistant-tool-summary">{summary}</span> : null}
        <span className={`assistant-tool-state is-${state}`}>
          {state === 'running'
            ? tr('assistant.toolRunning')
            : state === 'failed'
              ? tr('assistant.toolFailed')
              : tr('assistant.toolDone')}
        </span>
        <span className="assistant-chevron" aria-hidden="true" />
      </button>
      {open ? (
        <div className="assistant-tool-body">
          {argsText ? (
            <div className="assistant-tool-section">
              <span className="assistant-tool-label">{tr('assistant.toolArgs')}</span>
              <pre className="assistant-tool-pre">{truncate(argsText)}</pre>
            </div>
          ) : null}
          {resultText ? (
            <div className="assistant-tool-section">
              <span className="assistant-tool-label">{tr('assistant.toolResult')}</span>
              <pre className="assistant-tool-pre">{resultText}</pre>
              <WorkspaceArtifacts text={resultFull} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ToolPart({ part }: { part: ToolCallMessagePartProps }) {
  // The bridge represents every DSH sub-agent as a synthetic tool call; the
  // surrounding agent group renders that information in its own header.
  if (part.toolName === 'dsh_subagent') return null;
  return <ToolCallCard part={part} />;
}

function AgentCard({ group, children }: { group: AgentGroupInfo; children: ReactNode }) {
  const tr = useLabel();
  const [open, setOpen] = useState(true);
  const path = groupAgentPath(group.type);
  const segments = path.split('/');
  const label = segments.at(-1) ?? path;
  const depth = Math.max(0, segments.length - 1);

  const agentPart = useAuiState((state) => {
    for (const index of group.indices) {
      const candidate = state.message.parts[index];
      if (candidate?.type === 'tool-call' && candidate.toolName === 'dsh_subagent') {
        return candidate;
      }
    }
    return null;
  });

  const running = group.status.type === 'running' || group.counts.running > 0;
  const failed =
    group.status.type === 'incomplete' ||
    (agentPart?.type === 'tool-call' && agentPart.isError === true);
  const state = running ? 'running' : failed ? 'failed' : 'done';

  return (
    <div
      className={`assistant-agent is-${state}`}
      data-assistant="agent"
      data-agent-path={path}
      data-depth={depth}
      style={{ '--agent-depth': depth } as CSSProperties}
    >
      <button
        type="button"
        className="assistant-agent-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="assistant-agent-glyph">
          <Icon name={state === 'failed' ? 'alert' : 'spark'} />
        </span>
        <span className="assistant-agent-title">
          <span className="assistant-agent-kind">{tr('assistant.agent')}</span>
          <span className="assistant-agent-name" title={label}>
            {label}
          </span>
        </span>
        <span className={`assistant-agent-state is-${state}`}>
          {state === 'running'
            ? tr('assistant.agentRunning')
            : state === 'failed'
              ? tr('assistant.agentFailed')
              : tr('assistant.agentDone')}
          {group.timing?.startedAt
            ? ` · ${formatDuration(group.timing.startedAt, group.timing.completedAt)}`
            : ''}
        </span>
        <span className="assistant-chevron" aria-hidden="true" />
      </button>
      {open ? (
        <div className="assistant-agent-body">
          {agentPart?.type === 'tool-call' && agentPart.result !== undefined ? (
            <div className="assistant-agent-result">
              <span className="assistant-tool-label">{tr('assistant.agentDetail')}</span>
              <pre className="assistant-tool-pre">
                {truncate(formatValue(agentPart.result), 4000)}
              </pre>
              <WorkspaceArtifacts text={formatValue(agentPart.result)} />
            </div>
          ) : null}
          {children}
        </div>
      ) : null}
    </div>
  );
}

function ThinkingIndicator({ label }: { label?: string }) {
  const tr = useLabel();
  return (
    <div className="assistant-thinking" role="status" aria-label={tr('assistant.thinkingAria')}>
      <span className="assistant-typing" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span>{label ?? tr('assistant.thinking')}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Attachment previews
// ---------------------------------------------------------------------------

/**
 * Uploaded files live in the bridge workspace, so a preview is fetched through
 * the authenticated file endpoint and shown as an object URL. The cache keeps
 * a message preview alive across re-renders (language/theme swaps) without
 * downloading the same image again.
 */
const workspacePreviewCache = new Map<string, string>();

function isDirectPreviewUrl(value: string): boolean {
  return /^(data:|blob:|https?:)/i.test(value);
}

function useWorkspacePreview(value: string | null): {
  url: string | null;
  error: string | null;
} {
  const direct = value && isDirectPreviewUrl(value) ? value : null;
  const path = value && !direct ? value : null;
  const [state, setState] = useState<{ url: string | null; error: string | null }>(() => ({
    url: direct ?? (path ? workspacePreviewCache.get(path) ?? null : null),
    error: null,
  }));

  useEffect(() => {
    if (!path) {
      setState({ url: direct, error: null });
      return;
    }
    const cached = workspacePreviewCache.get(path);
    if (cached) {
      setState({ url: cached, error: null });
      return;
    }
    let active = true;
    const controller = new AbortController();
    setState({ url: null, error: null });
    fetchWorkspaceFileBlob(getAssistantSettings(), path, controller.signal)
      .then((blob) => {
        if (!active) return;
        const objectUrl = URL.createObjectURL(blob);
        workspacePreviewCache.set(path, objectUrl);
        setState({ url: objectUrl, error: null });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState({
          url: null,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [path, direct]);

  return state;
}

async function downloadWorkspaceFile(path: string, name: string): Promise<void> {
  const blob = await fetchWorkspaceFileBlob(getAssistantSettings(), path);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noreferrer';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function AssistantArtifactFile({ path, name }: { path: string; name: string }) {
  const tr = useLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const download = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await downloadWorkspaceFile(path, name);
    } catch (downloadError) {
      setError(
        downloadError instanceof Error
          ? downloadError.message
          : String(downloadError),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className="assistant-artifact-file"
      data-assistant="artifact-file"
      data-path={path}
      title={path}
      aria-label={`${tr('assistant.artifactDownload')}: ${name}`}
      onClick={() => void download()}
    >
      <span className="assistant-artifact-file-icon">
        <Icon name="file" />
      </span>
      <span className="assistant-artifact-file-copy">
        <span className="assistant-artifact-file-name">{name}</span>
        <small className="assistant-artifact-file-detail">
          {error ?? tr('assistant.artifactDownload')}
        </small>
      </span>
      <span className="assistant-artifact-file-action">
        <Icon name={busy ? 'gear' : 'download'} />
      </span>
    </button>
  );
}

function WorkspaceArtifacts({ text }: { text: string }) {
  const artifacts = useMemo(() => extractWorkspaceArtifacts(text), [text]);
  if (artifacts.length === 0) return null;
  return (
    <div className="assistant-artifacts" data-assistant="artifacts">
      {artifacts.map((artifact) =>
        artifact.kind === 'image' ? (
          <AttachmentImagePreview
            key={artifact.path}
            path={artifact.path}
            filename={artifact.name}
          />
        ) : (
          <AssistantArtifactFile
            key={artifact.path}
            path={artifact.path}
            name={artifact.name}
          />
        ),
      )}
    </div>
  );
}

type MarkdownImageProps = ComponentProps<'img'> & { node?: unknown };
type MarkdownLinkProps = ComponentProps<'a'> & { node?: unknown };

function WorkspaceMarkdownImage({ src, alt, node, ...props }: MarkdownImageProps) {
  void node;
  const path = workspacePathFromHref(typeof src === 'string' ? src : null);
  if (path) {
    return (
      <AttachmentImagePreview
        path={path}
        filename={alt || path.split('/').pop() || path}
        inline
      />
    );
  }
  return <img src={src} alt={alt} {...props} />;
}

function WorkspaceMarkdownLink({ href, children, node, ...props }: MarkdownLinkProps) {
  void node;
  const path = workspacePathFromHref(href);
  if (path) {
    return <AssistantArtifactFile path={path} name={path.split('/').pop() ?? path} />;
  }
  return (
    <a href={href} {...props}>
      {children}
    </a>
  );
}

const markdownArtifactComponents: Components = {
  img: WorkspaceMarkdownImage,
  a: WorkspaceMarkdownLink,
};

function AttachmentFileChip({
  name,
  detail,
  url,
  inline = false,
}: {
  name: string;
  detail?: string | null;
  url?: string | null;
  inline?: boolean;
}) {
  const Wrapper = inline ? 'span' : 'div';
  return (
    <Wrapper className="assistant-attachment-file" data-assistant="file-preview">
      {url ? (
        <img className="assistant-attachment-thumb" src={url} alt="" />
      ) : (
        <span className="assistant-attachment-file-icon">
          <Icon name="file" />
        </span>
      )}
      <span className="assistant-attachment-file-copy">
        <span className="assistant-attachment-file-name" title={name}>
          {name}
        </span>
        {detail ? (
          <small className="assistant-attachment-file-detail">{detail}</small>
        ) : null}
      </span>
    </Wrapper>
  );
}

function AttachmentImagePreview({
  path,
  filename,
  inline = false,
}: {
  path: string;
  filename: string;
  inline?: boolean;
}) {
  const { url, error } = useWorkspacePreview(path);
  if (!url) {
    return <AttachmentFileChip name={filename} detail={error} inline={inline} />;
  }
  const Wrapper = inline ? 'span' : 'figure';
  const Caption = inline ? 'span' : 'figcaption';
  return (
    <Wrapper
      className={`assistant-attachment-image${inline ? ' is-inline' : ''}`}
      data-assistant="image-preview"
    >
      <img src={url} alt={filename} loading="lazy" />
      <Caption>{filename}</Caption>
    </Wrapper>
  );
}

function UserImagePart({ image, filename }: ImageMessagePartProps) {
  const tr = useLabel();
  const name = filename || image.split('/').pop() || tr('assistant.attachment');
  return <AttachmentImagePreview path={image} filename={name} />;
}

function UserFilePart({ data, filename, mimeType }: FileMessagePartProps) {
  const tr = useLabel();
  const name = filename || data.split('/').pop() || tr('assistant.attachment');
  if (mimeType?.startsWith('image/')) {
    return <AttachmentImagePreview path={data} filename={name} />;
  }
  return <AttachmentFileChip name={name} detail={mimeType || null} />;
}

/**
 * assistant-ui keeps sent attachments on `message.attachments` and stores the
 * adapter-produced content parts there, so the conversation renders them
 * through the attachment primitive rather than the text part renderer.
 */
function UserAttachmentPreview({ attachment }: { attachment: Attachment }) {
  const tr = useLabel();
  const content = 'content' in attachment ? attachment.content : undefined;
  const part = content?.find(
    (entry) => entry.type === 'image' || entry.type === 'file',
  );
  const name =
    (part && 'filename' in part && part.filename) ||
    attachment.name ||
    tr('assistant.attachment');
  const mimeType =
    part?.type === 'file' ? part.mimeType : attachment.contentType ?? '';
  // While the message is still in transit the adapter has not run yet; show
  // the local file so the preview appears immediately.
  const pendingFile = !part && 'file' in attachment ? attachment.file : undefined;
  const localUrl = useLocalFileUrl(
    attachment.type === 'image' ? pendingFile : undefined,
  );

  if (localUrl) {
    return (
      <figure className="assistant-attachment-image" data-assistant="image-preview">
        <img src={localUrl} alt={name} />
        <figcaption>{name}</figcaption>
      </figure>
    );
  }
  if (part?.type === 'image') {
    return <AttachmentImagePreview path={part.image} filename={name} />;
  }
  if (part?.type === 'file') {
    if (part.mimeType?.startsWith('image/')) {
      return <AttachmentImagePreview path={part.data} filename={name} />;
    }
    return <AttachmentFileChip name={name} detail={part.mimeType || null} />;
  }
  return <AttachmentFileChip name={name} detail={mimeType || null} />;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

function UserMessage() {
  const tr = useLabel();
  return (
    <MessagePrimitive.Root
      className="assistant-msg assistant-msg-user"
      data-role="user"
      aria-label={tr('assistant.userAria')}
    >
      <div className="assistant-bubble assistant-bubble-user">
        <MessagePrimitive.Attachments>
          {({ attachment }) => <UserAttachmentPreview attachment={attachment} />}
        </MessagePrimitive.Attachments>
        <MessagePrimitive.Parts
          components={{
            Text: UserTextPart,
            Image: UserImagePart,
            File: UserFilePart,
          }}
        />
      </div>
      <div className="assistant-message-actions">
        <ActionBarPrimitive.Root className="assistant-action-row" autohide="not-last">
          <ActionBarPrimitive.Copy
            className="assistant-icon-btn"
            title={tr('assistant.copy')}
            aria-label={tr('assistant.copy')}
          >
            <Icon name="copy" />
          </ActionBarPrimitive.Copy>
        </ActionBarPrimitive.Root>
      </div>
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  const tr = useLabel();
  return (
    <MessagePrimitive.Root
      className="assistant-msg assistant-msg-assistant"
      data-role="assistant"
      aria-label={tr('assistant.messageAria')}
    >
      <div className="assistant-msg-body">
        <MessagePrimitive.GroupedParts groupBy={groupByPart} indicator="no-text">
          {({ part, children }) => {
            switch (part.type) {
              case 'text':
                return <AssistantTextPart />;
              case 'reasoning':
                return <ReasoningPart />;
              case 'tool-call':
                return <ToolPart part={part} />;
              case 'indicator':
                return <ThinkingIndicator />;
              default:
                if (typeof part.type === 'string' && part.type.startsWith('group-')) {
                  return (
                    <AgentCard group={part as unknown as AgentGroupInfo}>{children}</AgentCard>
                  );
                }
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
      </div>
      <div className="assistant-message-actions">
        <ActionBarPrimitive.Root
          className="assistant-action-row"
          autohide="not-last"
          hideWhenRunning
        >
          <ActionBarPrimitive.Copy
            className="assistant-icon-btn"
            title={tr('assistant.copy')}
            aria-label={tr('assistant.copy')}
          >
            <Icon name="copy" />
          </ActionBarPrimitive.Copy>
          <ActionBarPrimitive.Reload
            className="assistant-icon-btn"
            title={tr('assistant.reload')}
            aria-label={tr('assistant.reload')}
          >
            <Icon name="refresh" />
          </ActionBarPrimitive.Reload>
        </ActionBarPrimitive.Root>
      </div>
      <MessagePrimitive.Error>
        <ErrorPrimitive.Root className="assistant-inline-error">
          <ErrorPrimitive.Message className="assistant-inline-error-text" />
        </ErrorPrimitive.Root>
      </MessagePrimitive.Error>
    </MessagePrimitive.Root>
  );
}

// ---------------------------------------------------------------------------
// Composer, header and empty state
// ---------------------------------------------------------------------------

interface ComposerAttachmentView {
  id: string;
  name: string;
  type: string;
  file?: File;
  status?: { type?: string } & Record<string, unknown>;
}

function useLocalFileUrl(file: File | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url;
}

function ComposerAttachmentChip({
  attachment,
  onRemove,
  removeLabel,
}: {
  attachment: ComposerAttachmentView;
  onRemove: () => void;
  removeLabel: string;
}) {
  const thumbUrl = useLocalFileUrl(
    attachment.type === 'image' && attachment.file && attachment.file.size > 0
      ? attachment.file
      : undefined,
  );
  const uploading = attachment.status?.type === 'running';
  return (
    <div
      className={`assistant-attachment-chip${uploading ? ' is-busy' : ''}`}
      data-attachment-id={attachment.id}
    >
      {thumbUrl ? (
        <img className="assistant-attachment-thumb" src={thumbUrl} alt="" />
      ) : (
        <span className="assistant-attachment-file-icon">
          <Icon name="file" />
        </span>
      )}
      <span className="assistant-attachment-chip-copy">
        <span className="assistant-attachment-chip-name" title={attachment.name}>
          {attachment.name}
        </span>
        {uploading ? (
          <small className="assistant-attachment-chip-status">…</small>
        ) : null}
      </span>
      <button
        type="button"
        className="assistant-attachment-remove"
        title={removeLabel}
        aria-label={removeLabel}
        onClick={() => void onRemove()}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}

function ComposerAttachments() {
  const tr = useLabel();
  const aui = useAui();
  const attachments = useAuiState((state) => state.composer.attachments);
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  return (
    <div className="assistant-composer-attachments" data-assistant="attachments">
      {attachments.map((attachment) => (
        <ComposerAttachmentChip
          key={attachment.id}
          attachment={attachment as ComposerAttachmentView}
          removeLabel={tr('assistant.removeAttachment')}
          onRemove={() => aui.composer.attachment({ id: attachment.id }).remove()}
        />
      ))}
    </div>
  );
}

function Composer({
  disabled,
  onModelReference,
  onWorkspaceReference,
}: {
  disabled: boolean;
  onModelReference?: () => Promise<File[]>;
  onWorkspaceReference?: () => Promise<WorkspaceReferenceSelection[]>;
}) {
  const tr = useLabel();
  const aui = useAui();
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [workspaceReferenceBusy, setWorkspaceReferenceBusy] = useState(false);
  const [referenceError, setReferenceError] = useState<string | null>(null);

  const addModelReference = async (): Promise<void> => {
    if (!onModelReference || referenceBusy) return;
    setReferenceError(null);
    setReferenceBusy(true);
    try {
      const files = await onModelReference();
      for (const file of files) await aui.composer.addAttachment(file);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setReferenceError(tr('assistant.modelReferenceFailed', { message }));
    } finally {
      setReferenceBusy(false);
    }
  };

  const addWorkspaceReference = async (): Promise<void> => {
    if (!onWorkspaceReference || workspaceReferenceBusy) return;
    setReferenceError(null);
    setWorkspaceReferenceBusy(true);
    try {
      const references = await onWorkspaceReference();
      for (const reference of references) {
        await aui.composer.addAttachment(createWorkspaceReferenceFile(reference));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setReferenceError(tr('assistant.workspaceReferenceFailed', { message }));
    } finally {
      setWorkspaceReferenceBusy(false);
    }
  };

  return (
    <ComposerPrimitive.Root className="assistant-composer" data-assistant="composer">
      <div className="assistant-composer-box">
        <ComposerAttachments />
        <ComposerPrimitive.Input
          className="assistant-composer-input"
          placeholder={tr('assistant.composerPlaceholder')}
          aria-label={tr('assistant.composerAria')}
          rows={2}
          maxRows={8}
          submitMode="enter"
          disabled={disabled}
          data-assistant="composer-input"
        />
        <div className="assistant-composer-bar">
          <ComposerPrimitive.AddAttachment
            className="assistant-icon-btn assistant-attach"
            title={tr('assistant.attach')}
            aria-label={tr('assistant.attach')}
            multiple
            disabled={disabled}
            data-assistant="attach"
          >
            <Icon name="upload" />
          </ComposerPrimitive.AddAttachment>
          {onModelReference ? (
            <button
              type="button"
              className="assistant-icon-btn assistant-model-reference"
              title={tr('assistant.modelReferenceTip')}
              aria-label={tr('assistant.modelReference')}
              disabled={disabled || referenceBusy}
              data-assistant="model-reference"
              onClick={() => void addModelReference()}
            >
              <Icon name="modelRef" />
            </button>
          ) : null}
          {onWorkspaceReference ? (
            <button
              type="button"
              className="assistant-icon-btn assistant-workspace-reference"
              title={tr('assistant.workspaceReferenceTip')}
              aria-label={tr('assistant.workspaceReference')}
              disabled={disabled || workspaceReferenceBusy}
              data-assistant="workspace-reference"
              onClick={() => void addWorkspaceReference()}
            >
              <Icon name="folderOpen" />
            </button>
          ) : null}
          {referenceError ? (
            <span className="assistant-composer-error" role="alert">
              {referenceError}
            </span>
          ) : (
            <span className="assistant-composer-hint">{tr('assistant.composerHint')}</span>
          )}
          {isRunning ? (
            <ComposerPrimitive.Cancel
              className="assistant-send is-stop"
              title={tr('assistant.stop')}
              aria-label={tr('assistant.stop')}
              data-assistant="cancel"
            >
              <Icon name="stop" />
            </ComposerPrimitive.Cancel>
          ) : (
            <ComposerPrimitive.Send
              className="assistant-send"
              title={tr('assistant.send')}
              aria-label={tr('assistant.send')}
              disabled={disabled}
              data-assistant="send"
            >
              <Icon name="send" />
            </ComposerPrimitive.Send>
          )}
        </div>
      </div>
    </ComposerPrimitive.Root>
  );
}

function EmptyState() {
  const tr = useLabel();
  const aui = useAui();

  const sendSuggestion = (text: string): void => {
    aui.composer.setText(text);
    aui.composer.send();
  };

  const suggestions: MessageKey[] = [
    'assistant.suggestion1',
    'assistant.suggestion2',
    'assistant.suggestion3',
    'assistant.suggestion4',
  ];

  return (
    <div className="assistant-empty" data-assistant="empty">
      <span className="assistant-empty-mark">
        <Icon name="spark" />
      </span>
      <h2 className="assistant-empty-title">{tr('assistant.emptyTitle')}</h2>
      <p className="assistant-empty-body">{tr('assistant.emptyBody')}</p>
      <div className="assistant-suggestions">
        {suggestions.map((key) => (
          <button
            key={key}
            type="button"
            className="assistant-suggestion"
            data-assistant="suggestion"
            onClick={() => sendSuggestion(tr(key))}
          >
            {tr(key)}
          </button>
        ))}
      </div>
    </div>
  );
}

interface HeaderProps {
  connection: AssistantConnectionStatus;
  detail: string;
  model: string | null;
  provider: string | null;
  mock: boolean;
  route: AssistantRoute | null;
  catalog: AssistantCatalog | null;
  onSelectModel: (provider: string, model: string) => void;
  onReconnect: () => void;
}

/** Encode a route as a `<select>` value without relying on id characters. */
function routeOptionValue(provider: string, model: string): string {
  return `${encodeURIComponent(provider)}/${encodeURIComponent(model)}`;
}

function decodeRouteOptionValue(value: string): AssistantRoute | null {
  const slash = value.indexOf('/');
  if (slash < 0) return null;
  try {
    return {
      provider: decodeURIComponent(value.slice(0, slash)),
      model: decodeURIComponent(value.slice(slash + 1)),
    };
  } catch {
    return null;
  }
}

function AssistantHeader({
  connection,
  detail,
  model,
  provider,
  mock,
  route,
  catalog,
  onSelectModel,
  onReconnect,
}: HeaderProps) {
  const tr = useLabel();
  const { openSettings, startNewSession } = useContext(AssistantUiContext);
  const aui = useAui();
  const isRunning = useAuiState((state) => state.thread.isRunning);

  const statusLabel =
    connection === 'online'
      ? tr('assistant.online')
      : connection === 'offline'
        ? tr('assistant.offline')
        : tr('assistant.checking');

  const modelCount =
    catalog?.providers.reduce((total, entry) => total + entry.models.length, 0) ?? 0;
  const showModelSelect = connection === 'online' && Boolean(catalog) && modelCount > 1;
  const selectedValue = route ? routeOptionValue(route.provider, route.model) : '';
  // A model id that DSH accepts but does not list (the official route passes
  // new ids through) still has to appear, otherwise the select would jump.
  const knownSelection =
    route &&
    catalog?.providers.some(
      (entry) =>
        entry.id === route.provider &&
        entry.models.some((item) => item.id === route.model),
    );
  const providerKnown = Boolean(
    route && catalog?.providers.some((entry) => entry.id === route.provider),
  );

  const startNewChat = (): void => {
    try {
      aui.thread.cancelRun();
    } catch {
      // Nothing was running.
    }
    startNewSession();
  };

  return (
    <header className="assistant-header">
      <div className="assistant-brand">
        <span className="assistant-mark">
          <Icon name="spark" />
        </span>
        <div className="assistant-brand-text">
          <span className="assistant-brand-title">{tr('assistant.title')}</span>
          <span
            className="assistant-brand-sub"
            data-assistant="status"
            data-connection={connection}
            title={detail || undefined}
            aria-live="polite"
          >
            <span className={`assistant-status-dot is-${connection}`} aria-hidden="true" />
            <span className="assistant-status-label">{statusLabel}</span>
            {connection === 'online' && model && !showModelSelect ? (
              <span className="assistant-status-model">
                {mock ? `${model} · ${tr('assistant.mock')}` : model}
                {provider && !mock ? ` · ${provider}` : ''}
              </span>
            ) : null}
          </span>
        </div>
      </div>
      <div className="assistant-header-actions">
        {showModelSelect ? (
          <label
            className="assistant-model"
            title={
              (catalog?.error ? `${tr('assistant.modelCatalogError', { message: catalog.error })} · ` : '') +
              (isRunning ? tr('assistant.modelRunning') : tr('assistant.modelSelectTip'))
            }
          >
            <span className="assistant-model-label">{tr('assistant.model')}</span>
            <select
              className="assistant-model-select"
              data-assistant="model-select"
              aria-label={tr('assistant.modelSelectAria')}
              value={selectedValue}
              disabled={isRunning}
              onChange={(event) => {
                const next = decodeRouteOptionValue(event.target.value);
                if (next) onSelectModel(next.provider, next.model);
              }}
            >
              {route && !knownSelection && !providerKnown ? (
                <option value={selectedValue}>{route.model}</option>
              ) : null}
              {catalog?.providers.map((entry) => (
                <optgroup key={entry.id} label={entry.label}>
                  {entry.models.map((item) => (
                    <option
                      key={`${entry.id}:${item.id}`}
                      value={routeOptionValue(entry.id, item.id)}
                    >
                      {item.label === item.id ? item.id : `${item.label} (${item.id})`}
                    </option>
                  ))}
                  {route && !knownSelection && entry.id === route.provider ? (
                    <option value={selectedValue}>{route.model}</option>
                  ) : null}
                </optgroup>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          className="assistant-icon-btn"
          data-assistant="new-chat"
          title={tr('assistant.newChatTip')}
          aria-label={tr('assistant.newChat')}
          onClick={startNewChat}
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          className="assistant-icon-btn"
          data-assistant="reconnect"
          title={tr('assistant.retry')}
          aria-label={tr('assistant.retry')}
          onClick={onReconnect}
        >
          <Icon name="refresh" />
        </button>
        <button
          type="button"
          className="assistant-icon-btn"
          data-assistant="settings"
          title={tr('assistant.settings')}
          aria-label={tr('assistant.openSettings')}
          onClick={openSettings}
        >
          <Icon name="gear" />
        </button>
      </div>
    </header>
  );
}

function OfflineNotice({ detail, onReconnect }: { detail: string; onReconnect: () => void }) {
  const tr = useLabel();
  const { openSettings } = useContext(AssistantUiContext);
  return (
    <div className="assistant-notice is-warning" role="alert" data-assistant="offline">
      <div className="assistant-notice-icon">
        <Icon name="alert" />
      </div>
      <div className="assistant-notice-copy">
        <strong>{tr('assistant.offlineTitle')}</strong>
        <p>{tr('assistant.offlineBody')}</p>
        {detail ? <code className="assistant-notice-detail">{detail}</code> : null}
      </div>
      <div className="assistant-notice-actions">
        <button type="button" className="assistant-btn" onClick={onReconnect}>
          {tr('assistant.retry')}
        </button>
        <button type="button" className="assistant-btn ghost" onClick={openSettings}>
          {tr('assistant.openSettings')}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

function ThreadStateReporter({
  onThreadState,
}: {
  onThreadState: (state: Partial<AssistantRuntimeState>) => void;
}) {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const messages = useAuiState((state) => state.thread.messages);

  useEffect(() => {
    let userCount = 0;
    let assistantCount = 0;
    let toolCount = 0;
    let agentCount = 0;
    let lastAssistantText = '';

    for (const message of messages) {
      if (message.role === 'user') userCount += 1;
      if (message.role === 'assistant') assistantCount += 1;
      for (const part of message.parts) {
        if (part.type === 'tool-call') {
          if (part.toolName === 'dsh_subagent') agentCount += 1;
          else toolCount += 1;
        }
        if (message.role === 'assistant' && part.type === 'text') {
          lastAssistantText = part.text;
        }
      }
    }

    onThreadState({
      isRunning,
      messageCount: messages.length,
      userMessageCount: userCount,
      assistantMessageCount: assistantCount,
      toolCallCount: toolCount,
      agentCount,
      lastAssistantText: lastAssistantText.slice(0, 4000),
    });
  }, [messages, isRunning, onThreadState]);

  return null;
}

interface ShellProps {
  settings: AssistantSettings;
  connection: AssistantConnectionStatus;
  connectionDetail: string;
  health: { model: string | null; provider: string | null; mock: boolean };
  route: AssistantRoute | null;
  catalog: AssistantCatalog | null;
  streamError: string | null;
  onSelectModel: (provider: string, model: string) => void;
  onReconnect: () => void;
  onStreamError: (message: string | null) => void;
  onThreadState: (state: Partial<AssistantRuntimeState>) => void;
  onModelReference?: () => Promise<File[]>;
  onWorkspaceReference?: () => Promise<WorkspaceReferenceSelection[]>;
}

function AssistantShell({
  settings,
  connection,
  connectionDetail,
  health,
  route,
  catalog,
  streamError,
  onSelectModel,
  onReconnect,
  onStreamError,
  onThreadState,
  onModelReference,
  onWorkspaceReference,
}: ShellProps) {
  const tr = useLabel();
  const isEmpty = useAuiState((state) => state.thread.messages.length === 0);
  const offline = connection === 'offline';

  return (
    <div className="assistant-shell">
      <AssistantHeader
        connection={connection}
        detail={connectionDetail}
        model={health.model}
        provider={health.provider}
        mock={health.mock}
        route={route}
        catalog={catalog}
        onSelectModel={onSelectModel}
        onReconnect={onReconnect}
      />
      {offline ? <OfflineNotice detail={connectionDetail} onReconnect={onReconnect} /> : null}
      {streamError && !offline ? (
        <div className="assistant-notice is-error" role="alert" data-assistant="stream-error">
          <div className="assistant-notice-icon">
            <Icon name="alert" />
          </div>
          <div className="assistant-notice-copy">
            <strong>{tr('assistant.errorTitle')}</strong>
            <code className="assistant-notice-detail">{streamError}</code>
          </div>
          <div className="assistant-notice-actions">
            <button
              type="button"
              className="assistant-btn ghost"
              onClick={() => onStreamError(null)}
            >
              {tr('assistant.toolDone')}
            </button>
          </div>
        </div>
      ) : null}
      <ThreadPrimitive.Root className="assistant-thread">
        <ThreadPrimitive.Viewport className="assistant-viewport" autoScroll>
          {isEmpty ? <EmptyState /> : null}
          <ThreadPrimitive.Messages
            components={{
              UserMessage,
              AssistantMessage,
            }}
          />
        </ThreadPrimitive.Viewport>
        <Composer
          disabled={offline || !settings.enabled}
          onModelReference={onModelReference}
          onWorkspaceReference={onWorkspaceReference}
        />
      </ThreadPrimitive.Root>
      <ThreadStateReporter onThreadState={onThreadState} />
    </div>
  );
}

interface HostProps extends ShellProps {
  options: AssistantPanelOptions;
}

function AssistantRuntimeHost({
  settings,
  options,
  connection,
  connectionDetail,
  health,
  route,
  catalog,
  streamError,
  onSelectModel,
  onReconnect,
  onStreamError,
  onThreadState,
}: HostProps) {
  const history = useMemo(
    () => createAssistantHistory(settings.sessionId),
    [settings.sessionId],
  );

  // The adapter reads the current bridge URL and token when the message is
  // actually sent, so one instance survives settings changes.
  const attachments = useMemo(() => createWorkspaceAttachmentAdapter(), []);

  // The local runtime keeps the adapter it was created with, so request-time
  // values (especially the extra instructions, which do not rotate the
  // runtime key) must be read through a ref instead of a captured object.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const runtimeOptions = useMemo(
    () => ({
      api: assistantChatUrl(settings),
      protocol: 'data-stream' as const,
      headers: async () => {
        const current = settingsRef.current;
        return {
          ...assistantAuthHeaders(current),
          'X-MCL-Assistant-Session': current.sessionId,
        };
      },
      body: async () => ({
        sessionId: settingsRef.current.sessionId,
        instructions: settingsRef.current.instructions,
        ...(settingsRef.current.backend
          ? { backend: settingsRef.current.backend }
          : {}),
        ...(settingsRef.current.workspace
          ? { workspace: settingsRef.current.workspace }
          : {}),
        ...(route ? { provider: route.provider, model: route.model } : {}),
      }),
      adapters: { history, attachments },
      maxStreamLineLength: 64 * 1024 * 1024,
      onError: (error: Error) => {
        onStreamError(error.message || String(error));
        options.onEvent?.({ type: 'error', message: error.message || String(error) });
      },
      onFinish: () => {
        onStreamError(null);
      },
    }),
    [settings, route, history, attachments, onStreamError, options],
  );

  const runtime = useDataStreamRuntime(runtimeOptions);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <AssistantShell
        settings={settings}
        connection={connection}
        connectionDetail={connectionDetail}
        health={health}
        route={route}
        catalog={catalog}
        streamError={streamError}
        onSelectModel={onSelectModel}
        onReconnect={onReconnect}
        onStreamError={onStreamError}
        onThreadState={onThreadState}
        onModelReference={options.selectModelReferences}
        onWorkspaceReference={options.selectWorkspaceReferences}
      />
    </AssistantRuntimeProvider>
  );
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

function DisabledState({ openSettings }: { openSettings: () => void }) {
  const tr = useLabel();
  return (
    <div className="assistant-disabled" data-assistant="disabled">
      <span className="assistant-empty-mark">
        <Icon name="spark" />
      </span>
      <h2 className="assistant-empty-title">{tr('assistant.disabledTitle')}</h2>
      <p className="assistant-empty-body">{tr('assistant.disabledBody')}</p>
      <button type="button" className="assistant-btn" onClick={openSettings}>
        {tr('assistant.openSettings')}
      </button>
    </div>
  );
}

export interface AssistantPanelRootProps {
  options: AssistantPanelOptions;
  /** Opens the left-dock assistant settings tab. */
  openSettings: () => void;
}

export function AssistantPanelRoot({ options, openSettings }: AssistantPanelRootProps) {
  const [settings, setSettings] = useState<AssistantSettings>(() => getAssistantSettings());
  const [, setLanguageTick] = useState(0);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [threadState, setThreadState] = useState<Partial<AssistantRuntimeState>>({});
  const [connection, setConnection] = useState<AssistantConnectionStatus>('checking');
  const [connectionDetail, setConnectionDetail] = useState('');
  const [health, setHealth] = useState<{
    model: string | null;
    provider: string | null;
    mock: boolean;
  }>({ model: null, provider: null, mock: false });
  const [catalog, setCatalog] = useState<AssistantCatalog | null>(null);

  useEffect(() => subscribeAssistantSettings(() => setSettings(getAssistantSettings())), []);

  // The provider routes come from the selected backend through the bridge
  // (DSH profile routes or the Claude model catalog). Changing the backend
  // refetches the catalog with that backend query.
  useEffect(() => {
    if (!settings.enabled) {
      setCatalog(null);
      return;
    }
    const controller = new AbortController();
    fetchAssistantModels(settings, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setCatalog(result);
      })
      .catch(() => {
        // The connection badge already reports an unreachable bridge; without
        // a catalog the request simply uses the backend's configured default.
        if (!controller.signal.aborted) setCatalog(null);
      });
    return () => controller.abort();
  }, [
    settings.enabled,
    settings.serviceUrl,
    settings.token,
    settings.backend,
    reconnectNonce,
  ]);

  const route = useMemo(
    () => resolveAssistantRoute(settings, catalog),
    [settings, catalog],
  );

  useEffect(() => {
    installLanguageHook();
    return onLanguageChange(() => setLanguageTick((value) => value + 1));
  }, []);

  useEffect(() => {
    if (!settings.enabled) {
      setConnection('idle');
      return;
    }
    const controller = new AbortController();
    setConnection('checking');
    setConnectionDetail('');
    fetchAssistantHealth(settings, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setConnection('online');
        setConnectionDetail(
          [result.service, result.version, result.mock ? 'mock' : result.model]
            .filter(Boolean)
            .join(' · '),
        );
        setHealth({ model: result.model, provider: result.provider, mock: result.mock });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setConnection('offline');
        setConnectionDetail(error instanceof Error ? error.message : String(error));
        setHealth({ model: null, provider: null, mock: false });
      });
    return () => controller.abort();
  }, [settings, reconnectNonce]);

  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const startNewSession = useMemo(
    () => () => {
      const next = startNewAssistantSession();
      optionsRef.current.onNewSession?.(getAssistantSettings());
      optionsRef.current.onEvent?.({ type: 'session', sessionId: next });
    },
    [],
  );

  const contextValue = useMemo<AssistantUiContextValue>(
    () => ({
      showReasoning: settings.showReasoning,
      openSettings: () => openSettingsRef.current(),
      startNewSession,
    }),
    [settings.showReasoning, startNewSession],
  );

  const composedState = useMemo<AssistantRuntimeState>(
    () => ({
      ...emptyAssistantState(settings, true, connection),
      ...threadState,
      connection,
      model: route?.model ?? health.model,
      provider: route?.provider ?? health.provider,
      mock: health.mock,
      error: streamError,
    }),
    [settings, connection, health, route, streamError, threadState],
  );

  useEffect(() => {
    optionsRef.current.onStateChange?.(composedState);
  }, [composedState]);

  useEffect(() => {
    optionsRef.current.onEvent?.({
      type: 'status',
      connection,
      detail: connectionDetail,
      model: health.model,
      provider: health.provider,
      mock: health.mock,
    });
  }, [connection, connectionDetail, health]);

  const handleStreamError = useMemo(
    () => (message: string | null) => {
      setStreamError(message);
      if (message && /failed to fetch|networkerror|load failed/i.test(message)) {
        setConnection('offline');
        setConnectionDetail(message);
      }
    },
    [],
  );

  const handleThreadState = useMemo(
    () => (next: Partial<AssistantRuntimeState>) => {
      setThreadState((current) => ({ ...current, ...next }));
    },
    [],
  );

  const reconnect = (): void => setReconnectNonce((value) => value + 1);

  const selectModel = useMemo(
    () => (provider: string, model: string) => {
      setAssistantModel(provider, model);
    },
    [],
  );

  // The local runtime caches its adapter, so a different provider/model or
  // backend needs a fresh runtime. The history adapter keeps the visible
  // transcript.
  const runtimeKey = `${settings.sessionId}|${settings.serviceUrl}|${settings.token}|${settings.backend}|${route?.provider ?? ''}|${route?.model ?? ''}`;

  if (!settings.enabled) {
    return (
      <AssistantUiContext.Provider value={contextValue}>
        <div className="assistant-root" data-assistant="root" data-state="disabled">
          <DisabledState openSettings={() => openSettingsRef.current()} />
        </div>
      </AssistantUiContext.Provider>
    );
  }

  return (
    <AssistantUiContext.Provider value={contextValue}>
      <div className="assistant-root" data-assistant="root" data-state={connection}>
        <AssistantRuntimeHost
          key={runtimeKey}
          settings={settings}
          options={options}
          connection={connection}
          connectionDetail={connectionDetail}
          health={health}
          route={route}
          catalog={catalog}
          streamError={streamError}
          onSelectModel={selectModel}
          onReconnect={reconnect}
          onStreamError={handleStreamError}
          onThreadState={handleThreadState}
        />
      </div>
    </AssistantUiContext.Provider>
  );
}