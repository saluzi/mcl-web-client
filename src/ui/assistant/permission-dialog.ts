/**
 * Modal panel for Claude Code tool permission requests.
 *
 * Shows the tool name, formatted input, working directory and risk hint from
 * the bridge's PermissionHub, and lets the user allow once, allow for this
 * session (for safe actions) or deny. The bridge enforces allow_session for
 * high-risk calls and rejects timed-out/aborted requests automatically.
 */
import { t, type MessageKey } from '../i18n';
import type {
  AssistantPermissionDecision,
  AssistantPermissionRequest,
} from './permissions';

export interface AssistantPermissionDialogHandlers {
  onDecision: (decision: AssistantPermissionDecision) => Promise<void> | void;
  onCancel: () => Promise<void> | void;
}

export class AssistantPermissionDialog {
  private readonly modal = this.require<HTMLElement>('#assistant-permission-modal');
  private readonly title = this.require<HTMLElement>('#assistant-permission-title');
  private readonly tool = this.require<HTMLElement>('#assistant-permission-tool');
  private readonly description = this.require<HTMLElement>('#assistant-permission-description');
  private readonly risk = this.require<HTMLElement>('#assistant-permission-risk');
  private readonly cwd = this.require<HTMLElement>('#assistant-permission-cwd');
  private readonly input = this.require<HTMLElement>('#assistant-permission-input');
  private readonly errorHost = this.require<HTMLElement>('#assistant-permission-error');
  private readonly allowButton = this.require<HTMLButtonElement>('#assistant-permission-allow');
  private readonly allowSessionButton = this.require<HTMLButtonElement>(
    '#assistant-permission-allow-session',
  );
  private readonly denyButton = this.require<HTMLButtonElement>('#assistant-permission-deny');
  private readonly closeButton = this.require<HTMLButtonElement>('#assistant-permission-close');

  private request: AssistantPermissionRequest | null = null;
  private handlers: AssistantPermissionDialogHandlers | null = null;
  private submitting = false;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.allowButton.addEventListener('click', () => void this.submit('allow'));
    this.allowSessionButton.addEventListener('click', () =>
      void this.submit('allow_session'),
    );
    this.denyButton.addEventListener('click', () => void this.submit('deny'));
    this.closeButton.addEventListener('click', () => void this.cancel());
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) void this.cancel();
    });
    document.addEventListener('keydown', this.onKeyDown);
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  get isSubmitting(): boolean {
    return this.submitting;
  }

  getRequestId(): string | null {
    return this.request?.requestId ?? null;
  }

  getToolName(): string | null {
    return this.request?.toolName ?? null;
  }

  open(
    request: AssistantPermissionRequest,
    handlers: AssistantPermissionDialogHandlers,
  ): void {
    this.request = request;
    this.handlers = handlers;
    this.submitting = false;
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.setError(null);
    this.render();
    this.modal.classList.add('is-open');
    const requestId = request.requestId;
    const focusTarget = request.defaultToNo ? this.denyButton : this.allowButton;
    const focus = (): void => {
      if (this.isOpen && this.request?.requestId === requestId) {
        focusTarget.focus();
      }
    };
    window.requestAnimationFrame(() => {
      focus();
      // The modal visibility transition finishes after ~200 ms; retry so the
      // safe default (deny for defaultToNo) actually receives focus.
      window.setTimeout(focus, 230);
    });
  }

  closeIfRequest(requestId: string): boolean {
    if (this.request?.requestId !== requestId) return false;
    this.close();
    return true;
  }

  close(): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.request = null;
    this.handlers = null;
    this.submitting = false;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  private render(): void {
    const request = this.request;
    if (!request) return;
    const name = request.displayName || request.toolName;
    this.title.textContent = request.title || t('assistantPermission.title');
    this.tool.textContent = name;
    this.tool.title = request.toolName;
    this.description.textContent = request.description || request.decisionReason || '';
    this.description.hidden = !(request.description || request.decisionReason);
    this.risk.textContent = t(`assistantPermission.risk.${request.risk}`);
    this.risk.dataset.risk = request.risk;
    const reasonKey = `assistantPermission.reason.${request.riskReason}` as MessageKey;
    const reason = t(reasonKey);
    this.risk.title = reason === reasonKey ? request.riskReason : reason;
    this.cwd.textContent = request.cwd || t('assistantPermission.unknownCwd');
    let inputText = '';
    try {
      inputText = JSON.stringify(request.input ?? {}, null, 2);
    } catch {
      inputText = String(request.input);
    }
    this.input.textContent = inputText || '{}';
    this.allowSessionButton.hidden = !request.allowSessionAllowed;
    this.allowSessionButton.disabled = !request.allowSessionAllowed;
    this.allowButton.disabled = false;
    this.denyButton.disabled = false;
    this.closeButton.disabled = false;
  }

  private async submit(decision: AssistantPermissionDecision): Promise<void> {
    if (!this.request || !this.handlers || this.submitting) return;
    if (decision === 'allow_session' && !this.request.allowSessionAllowed) return;
    const handlers = this.handlers;
    this.setError(null);
    this.setBusy(true);
    try {
      await handlers.onDecision(decision);
      this.setBusy(false);
      this.close();
    } catch (error) {
      this.setBusy(false);
      const message = error instanceof Error ? error.message : String(error);
      this.setError(t('assistantPermission.failed', { message }));
    }
  }

  private async cancel(): Promise<void> {
    if (!this.request || !this.handlers || this.submitting) return;
    const handlers = this.handlers;
    this.close();
    try {
      await handlers.onCancel();
    } catch {
      // The bridge may already have withdrawn/timed out the request.
    }
  }

  private setBusy(busy: boolean): void {
    this.submitting = busy;
    this.allowButton.disabled = busy;
    this.allowSessionButton.disabled =
      busy || !(this.request?.allowSessionAllowed ?? false);
    this.denyButton.disabled = busy;
    this.closeButton.disabled = busy;
  }

  private setError(message: string | null): void {
    this.errorHost.hidden = !message;
    this.errorHost.textContent = message ?? '';
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      void this.cancel();
    }
  };

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}