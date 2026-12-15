/**
 * Small floating JSON editor for one arbitrary JSON value.
 *
 * The PM quick-edit panel uses it for parameters whose value is a list or a
 * dictionary: those are too awkward to edit in a single-line key-value control,
 * so a button opens this reusable tool window with `vanilla-jsoneditor`.
 * Unlike the PM settings dialog the root may be any JSON value (array, object,
 * string, number, boolean or null).
 */
import type { Content, JsonEditor } from 'vanilla-jsoneditor';
import 'vanilla-jsoneditor/themes/jse-theme-dark.css';
import { FloatingDialog } from './floating-dialog';
import { applyStaticTranslations, t } from './i18n';

type EditorModule = typeof import('vanilla-jsoneditor');
type EditorMode = import('vanilla-jsoneditor').Mode;

const editorMode = (mode: 'tree' | 'text'): EditorMode =>
  mode as unknown as EditorMode;

let editorModule: Promise<EditorModule> | null = null;

function loadEditorModule(): Promise<EditorModule> {
  editorModule ??= import('vanilla-jsoneditor').catch((error: unknown) => {
    editorModule = null;
    throw error;
  });
  return editorModule;
}

export interface JsonValueDialogRequest {
  /** Dialog title, normally already localised by the caller. */
  title: string;
  /** Path shown above the editor, for example `parameters.options`. */
  path: string;
  value: unknown;
  /** Called with the parsed value when the user confirms. */
  onApply: (value: unknown) => void | Promise<void>;
  /** Draw above an open modal editor (quick tabs inside the JSON dialogs). */
  aboveModals?: boolean;
}

export class JsonValueDialog {
  private readonly modal = this.require<HTMLElement>('#json-value-modal');
  private readonly dialog = this.require<HTMLElement>('#json-value-dialog');
  private readonly floating = new FloatingDialog({
    overlay: this.modal,
    dialog: this.dialog,
    handle: this.require<HTMLElement>('#json-value-dialog .script-head'),
    minWidth: 480,
    minHeight: 320,
  });
  private readonly title = this.require<HTMLElement>('#json-value-title');
  private readonly path = this.require<HTMLElement>('#json-value-path');
  private readonly status = this.require<HTMLElement>('#json-value-status');
  private readonly editorHost = this.require<HTMLElement>('#json-value-editor');
  private readonly confirmButton =
    this.require<HTMLButtonElement>('#json-value-confirm');
  private readonly closeButton = this.require<HTMLButtonElement>('#json-value-close');
  private readonly cancelButton = this.require<HTMLButtonElement>('#json-value-cancel');

  private editor: JsonEditor | null = null;
  private editorReady = false;
  private editorFailed: string | null = null;
  private mountToken = 0;
  private suppressChange = true;
  private value: unknown = null;
  private invalid = false;
  private contentError: string | null = null;
  private applyError: string | null = null;
  private busy = false;
  private request: JsonValueDialogRequest | null = null;

  constructor() {
    this.closeButton.addEventListener('click', () => this.close());
    this.cancelButton.addEventListener('click', () => this.close());
    this.confirmButton.addEventListener('click', () => void this.apply());
    document.addEventListener(
      'keydown',
      (event) => {
        if (!this.isOpen || event.key !== 'Escape' || this.busy) return;
        event.preventDefault();
        event.stopPropagation();
        this.close();
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  /** True once the lazily loaded editor can accept content. */
  isEditorReady(): boolean {
    return this.editorReady;
  }

  /** Current parsed value, or null while the editor content is invalid. */
  getValue(): unknown | null {
    const read = this.readValue();
    return read.error ? null : read.value;
  }

  getError(): string | null {
    return this.applyError ?? this.contentError ?? this.editorFailed;
  }

  open(request: JsonValueDialogRequest): void {
    this.request = request;
    this.value = request.value;
    this.invalid = false;
    this.contentError = null;
    this.applyError = null;
    this.busy = false;
    this.title.textContent = request.title;
    this.path.textContent = request.path;
    this.modal.classList.toggle('is-above-modals', request.aboveModals === true);
    this.modal.classList.add('is-open');
    this.floating.attach();
    this.floating.ensureFullyVisible();
    this.refreshTheme();
    this.updateChrome();
    if (this.editor) {
      this.setEditorContent(request.value);
      this.editor.focus();
      return;
    }
    void this.mountEditor();
  }

  close(): void {
    if (this.busy) return;
    this.hide();
  }

  /** Test/runtime helper: replace the edited value. */
  setValue(value: unknown): void {
    this.value = value;
    this.invalid = false;
    this.contentError = null;
    this.applyError = null;
    this.setEditorContent(value);
    this.updateChrome();
  }

  refreshLanguage(): void {
    applyStaticTranslations(this.dialog);
    this.editor?.updateProps({ ariaLabel: t('pmQuickEdit.editorAria') });
    this.updateChrome();
  }

  refreshTheme(theme?: string): void {
    const resolved =
      theme ??
      (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    this.editorHost.classList.toggle('jse-theme-dark', resolved === 'dark');
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }

  private hide(): void {
    this.modal.classList.remove('is-open');
    this.modal.classList.remove('is-above-modals');
    this.request = null;
    this.busy = false;
    this.applyError = null;
    this.mountToken += 1;
    this.updateChrome();
  }

  private async mountEditor(): Promise<void> {
    const token = ++this.mountToken;
    this.editorFailed = null;
    this.updateChrome();
    try {
      const module = await loadEditorModule();
      if (token !== this.mountToken) return;
      if (!this.editor) {
        this.editor = module.createJSONEditor({
          target: this.editorHost,
          props: {
            content: { json: this.value },
            mode: editorMode('tree'),
            mainMenuBar: true,
            navigationBar: true,
            statusBar: true,
            indentation: 2,
            askToFormat: true,
            ariaLabel: t('pmQuickEdit.editorAria'),
            onChange: (
              content: Content,
              _previous: Content,
              status: { contentErrors: unknown },
            ) => this.onEditorChange(content, status.contentErrors),
            onError: (error: Error) => {
              this.invalid = true;
              this.contentError = error.message;
              this.updateChrome();
            },
          },
        });
      }
      this.editorReady = true;
      this.setEditorContent(this.value);
      this.editor.focus();
    } catch (error) {
      this.editorFailed = error instanceof Error ? error.message : String(error);
      this.editorReady = false;
    } finally {
      if (token === this.mountToken) this.updateChrome();
    }
  }

  private setEditorContent(value: unknown): void {
    if (!this.editor) return;
    this.suppressChange = true;
    this.editor.updateProps({ content: { json: value } as Content });
    this.suppressChange = false;
  }

  private onEditorChange(content: Content, contentErrors: unknown): void {
    if (this.suppressChange) return;
    if (contentErrors) {
      this.invalid = true;
      this.contentError = this.describeContentErrors(contentErrors);
      this.updateChrome();
      return;
    }
    const parsed = this.parseContent(content);
    if (parsed.error) {
      this.invalid = true;
      this.contentError = parsed.error;
    } else {
      this.invalid = false;
      this.contentError = null;
      this.value = parsed.value;
      this.applyError = null;
    }
    this.updateChrome();
  }

  private describeContentErrors(contentErrors: unknown): string {
    if (
      typeof contentErrors === 'object' &&
      contentErrors !== null &&
      'parseError' in contentErrors
    ) {
      const parseError = (contentErrors as { parseError?: unknown }).parseError;
      if (
        typeof parseError === 'object' &&
        parseError !== null &&
        typeof (parseError as { message?: unknown }).message === 'string'
      ) {
        return ((parseError as { message: string }).message ?? '').trim();
      }
    }
    return t('pmQuickEdit.invalidJson');
  }

  /**
   * Read either representation returned by vanilla-jsoneditor. Text-mode
   * content carries `text`; tree-mode content carries `json`, and version 3.13
   * may include both keys after an inline edit.
   */
  private parseContent(content: Content): { value?: unknown; error?: string } {
    const json = 'json' in content ? content.json : undefined;
    if (json !== undefined) return { value: json };
    const text =
      'text' in content && typeof content.text === 'string' ? content.text : null;
    if (text === null) return { error: t('pmQuickEdit.invalidJson') };
    try {
      return { value: JSON.parse(text) as unknown };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  private readValue(): { value?: unknown; error?: string } {
    if (!this.editor) {
      if (this.invalid) return { error: this.contentError ?? t('pmQuickEdit.invalidJson') };
      return { value: this.value };
    }
    return this.parseContent(this.editor.get());
  }

  private async apply(): Promise<void> {
    if (!this.isOpen || !this.request || this.busy) return;
    const read = this.readValue();
    if (read.error) {
      this.invalid = true;
      this.contentError = read.error;
      this.updateChrome();
      return;
    }
    this.busy = true;
    this.applyError = null;
    this.updateChrome();
    const request = this.request;
    try {
      await request.onApply(read.value);
      this.hide();
    } catch (error) {
      this.applyError = error instanceof Error ? error.message : String(error);
    } finally {
      this.busy = false;
      this.updateChrome();
    }
  }

  private updateChrome(): void {
    this.confirmButton.disabled =
      !this.request || !this.editorReady || this.invalid || this.busy;
    if (this.busy) {
      this.status.textContent = t('pmQuickEdit.applying');
      this.status.classList.remove('is-error');
      return;
    }
    if (this.editorFailed) {
      this.status.textContent = t('pmQuickEdit.editorFailed', {
        message: this.editorFailed,
      });
      this.status.classList.add('is-error');
      return;
    }
    if (!this.editorReady) {
      this.status.textContent = t('pmSettings.loadingEditor');
      this.status.classList.remove('is-error');
      return;
    }
    if (this.applyError || this.contentError) {
      this.status.textContent = this.applyError ?? this.contentError ?? '';
      this.status.classList.add('is-error');
      return;
    }
    this.status.textContent = t('pmQuickEdit.jsonValid');
    this.status.classList.remove('is-error');
  }
}