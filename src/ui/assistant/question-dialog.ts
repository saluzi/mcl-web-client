/**
 * Modal panel for DSH `ask_user_question` requests.
 *
 * One request can carry several questions; each is single- or multi-select
 * with an optional free-text answer. The panel stays open while the answer is
 * submitted and reports bridge errors inline, so a failed POST can be retried.
 */
import { t } from '../i18n';
import type {
  AssistantQuestion,
  AssistantQuestionAnswer,
  AssistantQuestionRequest,
} from './questions';

export interface AssistantQuestionDialogHandlers {
  onSubmit: (answers: AssistantQuestionAnswer[]) => Promise<void> | void;
  onCancel: () => Promise<void> | void;
}

interface QuestionControls {
  question: AssistantQuestion;
  options: HTMLInputElement[];
  custom: HTMLInputElement | null;
}

export class AssistantQuestionDialog {
  private readonly modal = this.require<HTMLElement>('#assistant-question-modal');
  private readonly body = this.require<HTMLElement>('#assistant-question-body');
  private readonly errorHost = this.require<HTMLElement>('#assistant-question-error');
  private readonly submitButton =
    this.require<HTMLButtonElement>('#assistant-question-submit');
  private readonly cancelButton =
    this.require<HTMLButtonElement>('#assistant-question-cancel');
  private readonly closeButton =
    this.require<HTMLButtonElement>('#assistant-question-close');

  private request: AssistantQuestionRequest | null = null;
  private handlers: AssistantQuestionDialogHandlers | null = null;
  private controls: QuestionControls[] = [];
  private submitting = false;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.submitButton.addEventListener('click', () => void this.submit());
    this.cancelButton.addEventListener('click', () => void this.cancel());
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

  getQuestionCount(): number {
    return this.controls.length;
  }

  /** Current draft answers, in question order (used by tests and debugging). */
  getAnswers(): AssistantQuestionAnswer[] {
    return this.collectAnswers();
  }

  open(request: AssistantQuestionRequest, handlers: AssistantQuestionDialogHandlers): void {
    this.request = request;
    this.handlers = handlers;
    this.submitting = false;
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.submitButton.disabled = false;
    this.cancelButton.disabled = false;
    this.closeButton.disabled = false;
    this.setError(null);
    this.render();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => {
      const first =
        this.body.querySelector<HTMLInputElement>('input[type="radio"], input[type="checkbox"]');
      (first ?? this.submitButton).focus();
    });
  }

  /** Close only when the open request is the one named (server withdrawal). */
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
    this.controls = [];
    this.submitting = false;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  private async submit(): Promise<void> {
    if (!this.request || !this.handlers || this.submitting) return;
    const invalid = this.controls.find((controls) => {
      const selected = controls.options.some((input) => input.checked);
      const custom = controls.custom?.value.trim() ?? '';
      return !selected && !custom;
    });
    if (invalid) {
      this.setError(t('assistantQuestion.selectRequired'));
      this.focusQuestion(invalid);
      return;
    }
    const answers = this.collectAnswers();
    this.setError(null);
    this.setBusy(true);
    try {
      await this.handlers.onSubmit(answers);
      this.setBusy(false);
      this.close();
    } catch (error) {
      this.setBusy(false);
      const message = error instanceof Error ? error.message : String(error);
      this.setError(t('assistantQuestion.failed', { message }));
    }
  }

  private async cancel(): Promise<void> {
    if (!this.request || !this.handlers || this.submitting) return;
    const handlers = this.handlers;
    this.close();
    try {
      await handlers.onCancel();
    } catch {
      // The bridge may already have withdrawn the question.
    }
  }

  private setBusy(busy: boolean): void {
    this.submitting = busy;
    this.submitButton.disabled = busy;
    this.cancelButton.disabled = busy;
    this.closeButton.disabled = busy;
  }

  private setError(message: string | null): void {
    this.errorHost.hidden = !message;
    this.errorHost.textContent = message ?? '';
  }

  private focusQuestion(controls: QuestionControls): void {
    const input = controls.options[0] ?? controls.custom ?? null;
    input?.focus();
  }

  private collectAnswers(): AssistantQuestionAnswer[] {
    return this.controls.map((controls) => {
      const selected = controls.options
        .filter((input) => input.checked)
        .map((input) => input.value);
      const custom = controls.custom?.value.trim() ?? '';
      return {
        id: controls.question.id,
        selected,
        ...(custom ? { custom } : {}),
      };
    });
  }

  private render(): void {
    this.body.replaceChildren();
    this.controls = [];
    const request = this.request;
    if (!request) return;
    for (const [index, question] of request.questions.entries()) {
      this.body.append(this.buildQuestion(question, index));
    }
  }

  private buildQuestion(question: AssistantQuestion, index: number): HTMLElement {
    const section = document.createElement('section');
    section.className = 'assistant-question';
    section.dataset.questionId = question.id;

    if (question.header) {
      const header = document.createElement('div');
      header.className = 'assistant-question-header';
      header.textContent = question.header;
      section.append(header);
    }

    const text = document.createElement('div');
    text.className = 'assistant-question-text';
    text.textContent = question.question;
    section.append(text);

    if (question.detail) {
      const detail = document.createElement('div');
      detail.className = 'assistant-question-detail';
      detail.textContent = question.detail;
      section.append(detail);
    }

    const options: HTMLInputElement[] = [];
    if (question.options && question.options.length > 0) {
      const group = document.createElement('div');
      group.className = 'assistant-question-options';
      group.setAttribute('role', question.multiSelect ? 'group' : 'radiogroup');
      for (const option of question.options) {
        const label = document.createElement('label');
        label.className = 'assistant-question-option';
        const input = document.createElement('input');
        input.type = question.multiSelect ? 'checkbox' : 'radio';
        input.name = `assistant-question-${index}`;
        input.value = option.label;
        input.dataset.questionId = question.id;
        options.push(input);
        const copy = document.createElement('span');
        copy.className = 'assistant-question-option-copy';
        const title = document.createElement('span');
        title.className = 'assistant-question-option-label';
        title.textContent = option.label;
        copy.append(title);
        if (option.description) {
          const description = document.createElement('span');
          description.className = 'assistant-question-option-description';
          description.textContent = option.description;
          copy.append(description);
        }
        label.append(input, copy);
        group.append(label);
      }
      section.append(group);
    }

    if (question.multiSelect) {
      const hint = document.createElement('div');
      hint.className = 'assistant-question-multi-hint';
      hint.textContent = t('assistantQuestion.multiHint');
      section.append(hint);
    }

    const customRow = document.createElement('label');
    customRow.className = 'assistant-question-custom';
    const custom = document.createElement('input');
    custom.type = 'text';
    custom.className = 'assistant-question-custom-input';
    custom.placeholder = t('assistantQuestion.customPlaceholder');
    custom.dataset.questionCustom = question.id;
    custom.maxLength = 2000;
    customRow.append(custom);
    section.append(customRow);

    this.controls.push({ question, options, custom });
    return section;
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