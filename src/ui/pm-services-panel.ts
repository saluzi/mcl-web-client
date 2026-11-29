/**
 * Left-dock editor for the PM service registry.
 *
 * The panel owns add/edit/delete/default interactions and calls the registry
 * directly. `onChanged` lets App invalidate the definitions cache, re-route
 * existing PM nodes after a URL edit and refresh the aggregate picker.
 */
import {
  addPmService,
  getDefaultPmService,
  getPmServiceLabel,
  getPmServices,
  removePmService,
  setDefaultPmService,
  updatePmService,
  type PmService,
  type PmServiceChange,
} from '../cad/pm-services';
import { t } from './i18n';

export interface PmServicesPanelHooks {
  onChanged: (change: PmServiceChange) => void;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith('PM service already exists')) {
    return t('pmServices.duplicate');
  }
  if (
    message.includes('Invalid service address') ||
    message.includes('Unsupported protocol') ||
    message.includes('service address is empty')
  ) {
    return t('pmServices.invalidUrl');
  }
  return t('pmServices.error', { message });
}

export class PmServicesPanel {
  private readonly nameInput = this.require<HTMLInputElement>('#pm-service-name');
  private readonly urlInput = this.require<HTMLInputElement>('#pm-service-url-new');
  private readonly addButton =
    this.require<HTMLButtonElement>('#btn-add-pm-service');
  private readonly addHint = this.require<HTMLElement>('#pm-service-add-hint');
  private readonly listHost = this.require<HTMLElement>('#pm-service-list');
  private readonly countHost = this.require<HTMLElement>('#pm-services-count');
  private readonly defaultHint =
    this.require<HTMLElement>('#pm-services-default-hint');

  private editingUrl: string | null = null;
  private editName = '';
  private editUrl = '';
  private pendingDeleteUrl: string | null = null;
  private error: string | null = null;
  private status: string | null = null;

  constructor(private readonly hooks: PmServicesPanelHooks) {
    this.addButton.addEventListener('click', () => this.add());
    this.urlInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.add();
      }
    });
    this.listHost.addEventListener('click', (event) => this.onClick(event));
    this.listHost.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.render();
  }

  getServices(): PmService[] {
    return getPmServices();
  }

  getEditingUrl(): string | null {
    return this.editingUrl;
  }

  getPendingDeleteUrl(): string | null {
    return this.pendingDeleteUrl;
  }

  getError(): string | null {
    return this.error;
  }

  refresh(): void {
    this.render();
  }

  refreshLanguage(): void {
    this.render();
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }

  private add(): void {
    this.error = null;
    this.status = null;
    try {
      const service = addPmService({
        name: this.nameInput.value,
        url: this.urlInput.value,
      });
      this.nameInput.value = '';
      this.urlInput.value = '';
      this.status = t('pmServices.added', {
        name: getPmServiceLabel(service),
      });
      this.render();
      this.hooks.onChanged({ type: 'add', url: service.url });
      this.urlInput.focus();
    } catch (error) {
      this.error = errorMessage(error);
      this.render();
    }
  }

  private startEdit(url: string): void {
    const service = getPmServices().find((candidate) => candidate.url === url);
    this.editingUrl = url;
    this.editName = service?.name ?? '';
    this.editUrl = service?.url ?? url;
    this.pendingDeleteUrl = null;
    this.error = null;
    this.status = null;
    this.render();
    const input = this.listHost.querySelector<HTMLInputElement>(
      '[data-pm-service-edit-url]',
    );
    input?.focus();
    input?.select();
  }

  private saveEdit(previousUrl: string): void {
    const card = this.listHost.querySelector<HTMLElement>(
      `[data-pm-service-url="${CSS.escape(previousUrl)}"]`,
    );
    const name =
      card?.querySelector<HTMLInputElement>('[data-pm-service-edit-name]')?.value ?? '';
    const url =
      card?.querySelector<HTMLInputElement>('[data-pm-service-edit-url]')?.value ?? '';
    this.editName = name;
    this.editUrl = url;
    this.error = null;
    this.status = null;
    try {
      const service = updatePmService(previousUrl, { name, url });
      this.editingUrl = null;
      this.editName = '';
      this.editUrl = '';
      this.status = t('pmServices.updated', {
        name: getPmServiceLabel(service),
      });
      this.render();
      this.hooks.onChanged({
        type: 'update',
        url: service.url,
        previousUrl,
      });
    } catch (error) {
      this.error = errorMessage(error);
      this.render();
    }
  }

  private confirmDelete(url: string): void {
    this.error = null;
    this.status = null;
    try {
      const service = getPmServices().find((candidate) => candidate.url === url);
      removePmService(url);
      this.pendingDeleteUrl = null;
      this.status = t('pmServices.removed', {
        name: service ? getPmServiceLabel(service) : url,
      });
      this.render();
      this.hooks.onChanged({ type: 'remove', url });
    } catch (error) {
      this.error = errorMessage(error);
      this.render();
    }
  }

  private onClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const action = target.closest<HTMLElement>('[data-pm-service-action]');
    if (!action) return;
    const card = action.closest<HTMLElement>('[data-pm-service-url]');
    const url = card?.dataset.pmServiceUrl;
    if (!url) return;
    switch (action.dataset.pmServiceAction) {
      case 'edit':
        this.startEdit(url);
        break;
      case 'save':
        this.saveEdit(url);
        break;
      case 'cancel':
        this.editingUrl = null;
        this.editName = '';
        this.editUrl = '';
        this.error = null;
        this.status = null;
        this.render();
        break;
      case 'delete':
        this.editingUrl = null;
        this.pendingDeleteUrl = url;
        this.error = null;
        this.status = null;
        this.render();
        break;
      case 'delete-cancel':
        this.pendingDeleteUrl = null;
        this.render();
        break;
      case 'delete-confirm':
        this.confirmDelete(url);
        break;
      case 'default':
        try {
          setDefaultPmService(url);
          this.status = t('pmServices.defaultSet');
          this.render();
          this.hooks.onChanged({ type: 'default', url });
        } catch (error) {
          this.error = errorMessage(error);
          this.render();
        }
        break;
      default:
        break;
    }
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Enter') return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (!input.matches('[data-pm-service-edit-name], [data-pm-service-edit-url]')) return;
    event.preventDefault();
    const url = input
      .closest<HTMLElement>('[data-pm-service-url]')
      ?.dataset.pmServiceUrl;
    if (url) this.saveEdit(url);
  }

  private render(): void {
    this.nameInput.placeholder = t('pmServices.namePlaceholder');
    this.urlInput.placeholder = t('pmServices.urlPlaceholder');
    const services = getPmServices();
    const active = getDefaultPmService();
    this.countHost.textContent = String(services.length);
    this.defaultHint.textContent = active
      ? t('pmServices.defaultHint', {
          name: getPmServiceLabel(active),
          url: active.url,
        })
      : t('pmServices.noDefault');
    this.addHint.textContent = this.error ?? this.status ?? '';

    if (services.length === 0) {
      this.listHost.innerHTML = `<div class="pm-service-empty">
        <span class="pm-service-empty-title">${escapeHtml(t('pmServices.empty'))}</span>
        <span class="pm-service-empty-hint">${escapeHtml(t('pmServices.emptyHint'))}</span>
      </div>`;
      return;
    }

    this.listHost.innerHTML = services
      .map((service) => this.serviceMarkup(service, active?.url === service.url))
      .join('');
  }

  private serviceMarkup(service: PmService, isDefault: boolean): string {
    if (this.editingUrl === service.url) {
      return `<div class="pm-service-card is-editing" data-pm-service-url="${escapeHtml(
        service.url,
      )}">
        <div class="pm-service-edit">
          <input class="settings-input" data-pm-service-edit-name type="text"
            value="${escapeHtml(this.editName)}"
            placeholder="${escapeHtml(t('pmServices.namePlaceholder'))}"
            aria-label="${escapeHtml(t('pmServices.name'))}" />
          <input class="settings-input" data-pm-service-edit-url type="text" inputmode="url"
            value="${escapeHtml(this.editUrl)}"
            placeholder="${escapeHtml(t('pmServices.urlPlaceholder'))}"
            aria-label="${escapeHtml(t('pmServices.url'))}" />
          <div class="pm-service-actions">
            <button class="panel-action primary" type="button" data-pm-service-action="save">
              ${escapeHtml(t('pmServices.save'))}
            </button>
            <button class="panel-action" type="button" data-pm-service-action="cancel">
              ${escapeHtml(t('pmServices.cancel'))}
            </button>
          </div>
        </div>
      </div>`;
    }

    const deleting = this.pendingDeleteUrl === service.url;
    return `<div class="pm-service-card${isDefault ? ' is-default' : ''}${
      deleting ? ' is-deleting' : ''
    }" data-pm-service-url="${escapeHtml(service.url)}">
      <div class="pm-service-main">
        <span class="pm-service-name">${escapeHtml(
          service.name.trim() || t('pmServices.unnamed'),
        )}</span>
        <span class="pm-service-url">${escapeHtml(service.url)}</span>
      </div>
      ${
        deleting
          ? `<div class="pm-service-delete">
              <span>${escapeHtml(t('pmServices.confirmDelete'))}</span>
              <button class="panel-action danger" type="button" data-pm-service-action="delete-confirm">
                ${escapeHtml(t('pmServices.delete'))}
              </button>
              <button class="panel-action" type="button" data-pm-service-action="delete-cancel">
                ${escapeHtml(t('pmServices.cancel'))}
              </button>
            </div>`
          : `<div class="pm-service-actions">
              ${
                isDefault
                  ? `<span class="pm-service-default-chip">${escapeHtml(
                      t('pmServices.default'),
                    )}</span>`
                  : `<button class="panel-action" type="button" data-pm-service-action="default">
                      ${escapeHtml(t('pmServices.setDefault'))}
                    </button>`
              }
              <button class="panel-action" type="button" data-pm-service-action="edit">
                ${escapeHtml(t('pmServices.edit'))}
              </button>
              <button class="panel-action danger" type="button" data-pm-service-action="delete">
                ${escapeHtml(t('pmServices.delete'))}
              </button>
            </div>`
      }
    </div>`;
  }
}