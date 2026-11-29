/**
 * Lazy entry point for the assistant panel.
 *
 * `App` dynamically imports this module the first time the assistant tab is
 * opened (or the assistant settings page asks for it), so React,
 * assistant-ui and the Markdown renderer never reach the initial bundle.
 */
import { createRoot, type Root } from 'react-dom/client';

import { AssistantPanelRoot, notifyAssistantLanguageChange } from './AssistantPanel';
import { getAssistantSettings } from './settings';
import {
  emptyAssistantState,
  type AssistantPanelHandle,
  type AssistantPanelOptions,
  type AssistantRuntimeState,
} from './types';
import './assistant.css';

export function mountAssistantPanel(
  host: HTMLElement,
  options: AssistantPanelOptions,
  openSettings: () => void,
): AssistantPanelHandle {
  let root: Root | null = null;
  let state: AssistantRuntimeState = emptyAssistantState(getAssistantSettings(), false);

  const optionsWithState: AssistantPanelOptions = {
    ...options,
    onStateChange: (next) => {
      state = { ...next, mounted: root !== null };
      options.onStateChange?.(state);
    },
  };

  const mount = (): void => {
    if (root) return;
    root = createRoot(host);
    root.render(
      <AssistantPanelRoot options={optionsWithState} openSettings={openSettings} />,
    );
  };

  const unmount = (): void => {
    if (!root) return;
    root.unmount();
    root = null;
    state = emptyAssistantState(getAssistantSettings(), false);
    options.onStateChange?.(state);
  };

  return {
    get mounted() {
      return root !== null;
    },
    mount,
    unmount,
    refreshLanguage: () => notifyAssistantLanguageChange(),
    getRuntimeState: () => state,
  };
}