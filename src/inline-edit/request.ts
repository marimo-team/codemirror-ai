import type { Transaction } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import {
  inputState,
  loadingState,
  optionsFacet,
  setLoading,
  showCompletion,
  showInput,
} from "./state.js";

interface ActiveRequest {
  controller: AbortController;
  widget: HTMLElement;
}

class InlineEditRequest {
  private activeRequest: ActiveRequest | null = null;

  constructor(private readonly view: EditorView) {
    if (view.state.field(loadingState)) this.clearLoadingWhenIdle();
  }

  update({ state }: ViewUpdate) {
    if (!state.field(inputState).show || !state.field(loadingState)) {
      this.abortAfterUpdate();
    }
  }

  destroy() {
    this.cancel();
  }

  cancel() {
    this.takeRequest()?.controller.abort();
  }

  detachWidget(widget: HTMLElement) {
    if (this.activeRequest?.widget !== widget) return;
    this.clearLoadingWhenIdle();
    this.abortAfterUpdate();
  }

  private takeRequest() {
    const request = this.activeRequest;
    this.activeRequest = null;
    return request;
  }

  private abortAfterUpdate() {
    const request = this.takeRequest();
    // Abort listeners can dispatch editor transactions.
    if (request) queueMicrotask(() => request.controller.abort());
  }

  private clearLoadingWhenIdle() {
    queueMicrotask(() => {
      const view = this.view;
      if (
        !this.activeRequest &&
        view.plugin(inlineEditRequest) === this &&
        view.state.field(loadingState)
      ) {
        view.dispatch({ effects: setLoading.of(false) });
      }
    });
  }

  async submit(value: string, widget: HTMLElement) {
    const view = this.view;
    const { state } = view;
    const { show, lineFrom, lineTo } = state.field(inputState);
    const prompt = value.trim();
    if (!show || !prompt || this.activeRequest) return;

    const { from } = state.doc.line(lineFrom);
    const { to } = state.doc.line(lineTo);
    const oldCode = state.sliceDoc(from, to);
    const options = state.facet(optionsFacet);
    const request = { controller: new AbortController(), widget };
    this.activeRequest = request;
    view.dispatch({ effects: setLoading.of(true) });

    let transaction: Transaction;
    try {
      const result = await options.prompt({
        prompt,
        selection: oldCode,
        codeBefore: state.sliceDoc(0, from),
        codeAfter: state.sliceDoc(to),
        editorView: view,
        signal: request.controller.signal,
      });

      if (this.activeRequest !== request) return;
      if (!result || typeof result !== "string") {
        throw new Error("Invalid completion result");
      }

      transaction = view.state.update({
        changes: { from, to, insert: result },
        effects: [
          showInput.of({ show: false, lineFrom: 0, lineTo: 0 }),
          showCompletion.of({ from, to: from + result.length, oldCode, newCode: result }),
          setLoading.of(false),
        ],
      });
    } catch (error) {
      if (this.activeRequest !== request) return;
      this.activeRequest = null;
      view.dispatch({ effects: setLoading.of(false) });
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        options.onError?.(error as Error);
      }
      return;
    }

    this.activeRequest = null;
    view.dispatch(transaction);
    view.focus();
  }
}

export const inlineEditRequest = ViewPlugin.fromClass(InlineEditRequest);
