import { type EditorView, WidgetType } from "@codemirror/view";
import { ce, formatKeymap } from "../utils.js";
import { acceptAiEdit, rejectAiEdit } from "./commands.js";
import { inlineEditRequest } from "./request.js";
import {
  defaultKeymaps,
  inputValueState,
  optionsFacet,
  setInputFocus,
  setInputValue,
  setLoading,
  showInput,
} from "./state.js";

/**
 * This is the accept / reject UI that shows when you've
 * gotten a recommended change and can decide on it.
 *
 * Also shows the 'old code' in red by adding
 * it manually as a div.
 */
export class OldCodeWidget extends WidgetType {
  constructor(private oldCode: string) {
    super();
  }

  toDOM(view: EditorView) {
    /**
     * div.cm-old-code-container
     * -- div.cm-old-code.cm-line
     * -- div.cm-floating-buttons
     * ---- div.cm-floating-button.cm-floating-accept
     * ---- div.cm-floating-button.cm-floating-reject
     */

    const container = ce("div", "cm-old-code-container");
    container.setAttribute("role", "region");
    container.setAttribute("aria-label", "Previous code version");

    const oldCodeEl = ce("div", "cm-old-code cm-line");
    oldCodeEl.textContent = this.oldCode;

    const buttonsContainer = ce("div", "cm-floating-buttons");

    const options = view.state.facet(optionsFacet);
    const keymaps = { ...defaultKeymaps, ...options.keymaps };

    const acceptButton = ce("button", "cm-floating-button cm-floating-accept");
    acceptButton.innerHTML = `<span class="hotkey">${formatKeymap(keymaps.acceptEdit)}</span> Accept`;
    acceptButton.setAttribute("aria-label", "Accept changes");
    acceptButton.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.focus();
      acceptAiEdit(view);
    });

    const rejectButton = ce("button", "cm-floating-button cm-floating-reject");
    rejectButton.innerHTML = `<span class="hotkey">${formatKeymap(keymaps.rejectEdit)}</span> Reject`;
    rejectButton.setAttribute("aria-label", "Reject changes");
    rejectButton.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.focus();
      rejectAiEdit(view);
    });

    buttonsContainer.append(acceptButton, rejectButton);
    container.append(oldCodeEl, buttonsContainer);

    return container;
  }

  updateDOM(_dom: HTMLElement, _view: EditorView) {
    // Don't update the DOM
    return true;
  }
}

/**
 * Input widget. This contains the text area in which
 * people can type prompts.
 */
export class InputWidget extends WidgetType {
  private static readonly widgetViews = new WeakMap<HTMLElement, EditorView>();

  constructor(private readonly loading: boolean) {
    super();
  }

  toDOM(view: EditorView) {
    const inputValue = view.state.field(inputValueState);

    /**
     * div.cm-ai-input-container
     * -- form.cm-ai-input-form
     * ---- input.cm-ai-input
     * -- div.cm-ai-loading-container
     * ---- button.cm-ai-cancel-button
     * ---- div.cm-ai-loading-indicator
     * -- div.cm-ai-help-info
     * ---- button.cm-ai-help-info-button
     * ---- button.cm-ai-generate-button
     */

    const inputContainer = ce("div", "cm-ai-input-container");
    InputWidget.widgetViews.set(inputContainer, view);

    const form = ce("form", "cm-ai-input-form");
    form.setAttribute("role", "search");
    form.setAttribute("aria-label", "AI editing instructions");
    form.addEventListener("submit", (e) => e.preventDefault());

    const input = ce("input", "cm-ai-input");
    form.append(input);
    input.placeholder = "Editing instructions...";
    input.setAttribute("aria-label", "AI editing instructions");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "true");
    // Set initial value
    input.value = inputValue.inputValue;

    const loadingContainer = ce("div", "cm-ai-loading-container");

    function cancel() {
      view.plugin(inlineEditRequest)?.cancel();
      view.dispatch({
        effects: [showInput.of({ show: false, lineFrom: 0, lineTo: 0 }), setLoading.of(false)],
      });
      view.focus();
    }

    function submit() {
      input.focus();
      void view.plugin(inlineEditRequest)?.submit(input.value, inputContainer);
    }

    const loadingIndicator = ce("div", "cm-ai-loading-indicator");
    loadingIndicator.setAttribute("role", "status");
    loadingIndicator.setAttribute("aria-live", "polite");
    loadingIndicator.textContent = "Generating";

    const cancelButton = ce("button", "cm-ai-cancel-button");
    cancelButton.textContent = "Cancel";
    cancelButton.setAttribute("aria-label", "Cancel code generation");
    cancelButton.addEventListener("click", cancel);

    loadingContainer.append(cancelButton, loadingIndicator);

    const helpInfo = ce("div", "cm-ai-help-info");

    const helpInfoButton = helpInfo.appendChild(document.createElement("button"));
    helpInfoButton.className = "cm-ai-help-info-button";
    helpInfoButton.textContent = "Esc to close";
    helpInfoButton.addEventListener("click", cancel);

    const generateButton = ce("button", "cm-ai-generate-button");
    generateButton.textContent = "⏎ Generate";
    generateButton.setAttribute("aria-label", "Generate code");
    generateButton.addEventListener("click", (event) => {
      event.stopPropagation();
      submit();
    });

    inputContainer.append(form, loadingContainer, helpInfo);
    this.updateDOM(inputContainer);

    // Focus if not the first render
    if (inputValue.shouldFocus) {
      requestAnimationFrame(() => {
        if (!view.dom.contains(input)) return;
        input.focus();
        view.dispatch({ effects: setInputFocus.of(false) });
      });
    }

    renderHelpInfo(input.value);

    input.addEventListener("input", handleInput);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      } else if (event.key === "Escape") {
        cancel();
      }
    });

    // Show the generate button if there's a value,
    // or the help/cancel button if there isn't.
    function renderHelpInfo(value: string) {
      helpInfo.replaceChildren(value ? generateButton : helpInfoButton);
    }

    // Handle input changes
    let lastValue = "";
    function handleInput() {
      view.dispatch({ effects: setInputValue.of(input.value) });
      const value = input.value.trim();
      if (value === lastValue) return;
      lastValue = value;
      renderHelpInfo(value);
    }

    return inputContainer;
  }

  updateDOM(dom: HTMLElement) {
    dom.querySelector(".cm-ai-loading-container")?.toggleAttribute("hidden", !this.loading);
    dom.querySelector(".cm-ai-help-info")?.toggleAttribute("hidden", this.loading);
    return true;
  }

  destroy(dom: HTMLElement) {
    const view = InputWidget.widgetViews.get(dom);
    InputWidget.widgetViews.delete(dom);
    view?.plugin(inlineEditRequest)?.detachWidget(dom);
  }
}
