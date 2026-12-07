import { EditorState, StateEffect } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeAiEditInput, showAiEditInput } from "../commands.js";
import { aiExtension, inputPromptDecoration } from "../inline-edit.js";
import {
  type CompleteFunction,
  completionState,
  inputState,
  inputValueState,
  loadingState,
  optionsFacet,
} from "../state.js";

describe("inline edit requests", () => {
  let view: EditorView;
  const prompt = vi.fn<CompleteFunction>();
  const onError = vi.fn<(error: Error) => void>();

  function input() {
    return view.dom.querySelector<HTMLInputElement>(".cm-ai-input");
  }

  function open(value: string, from = 0) {
    view.dispatch({ selection: { anchor: from, head: from + 3 } });
    expect(showAiEditInput(view)).toBe(true);
    const field = input();
    if (!field) throw new Error("Expected the inline edit prompt to be open");
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function submit() {
    input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }

  function isGenerating() {
    const loading = view.dom.querySelector(".cm-ai-loading-container");
    return loading !== null && getComputedStyle(loading).display !== "none";
  }

  beforeEach(() => {
    prompt.mockReset();
    onError.mockReset();
    view = new EditorView({
      parent: document.body,
      doc: "old code",
      extensions: aiExtension({ prompt, onError }),
    });
  });

  afterEach(() => view.destroy());

  it("keeps the prompt and typed text after a rejection and remount", async () => {
    const error = new Error("provider unavailable");
    prompt.mockRejectedValueOnce(error);
    open("  rewrite this  ");
    submit();
    expect(view.state.field(loadingState)).toBe(true);
    expect(isGenerating()).toBe(true);
    await Promise.resolve();

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(view.state.field(loadingState)).toBe(false);
    expect(view.state.doc.toString()).toBe("old code");
    expect(input()?.value).toBe("  rewrite this  ");
    expect(isGenerating()).toBe(false);

    const state = view.state;
    view.destroy();
    view = new EditorView({ parent: document.body, state });
    expect(input()?.value).toBe("  rewrite this  ");
    expect(isGenerating()).toBe(false);
  });

  it("allows a successful retry from the same prompt", async () => {
    prompt
      .mockRejectedValueOnce(new Error("first attempt failed"))
      .mockResolvedValueOnce("new code");
    open("rewrite this");
    submit();
    await Promise.resolve();

    view.dom.querySelector<HTMLButtonElement>(".cm-ai-generate-button")?.click();
    expect(isGenerating()).toBe(true);
    await Promise.resolve();

    expect(prompt.mock.calls.map(([request]) => request.prompt)).toEqual([
      "rewrite this",
      "rewrite this",
    ]);
    expect(view.state.doc.toString()).toBe("new code");
    expect(view.state.field(completionState)).toMatchObject({
      oldCode: "old code",
      newCode: "new code",
    });
    expect(view.state.field(loadingState)).toBe(false);
    expect(input()).toBeNull();
  });

  it.each(["resolve", "reject"] as const)(
    "ignores a canceled request that settles with %s",
    async (settle) => {
      const canceled = Promise.withResolvers<string>();
      const current = Promise.withResolvers<string>();
      prompt
        .mockImplementationOnce(({ editorView, signal }) => {
          signal?.addEventListener("abort", () =>
            editorView.dispatch({ selection: { anchor: 2 } }),
          );
          return canceled.promise;
        })
        .mockReturnValueOnce(current.promise);
      open("first prompt");
      submit();
      const canceledSignal = prompt.mock.calls[0]?.[0].signal;

      if (settle === "resolve") {
        view.dom.querySelector<HTMLButtonElement>(".cm-ai-cancel-button")?.click();
      } else {
        closeAiEditInput(view);
      }
      expect(canceledSignal?.aborted).toBe(true);
      expect(view.state.selection.main.anchor).toBe(2);
      expect(view.state.field(loadingState)).toBe(false);
      expect(input()).toBeNull();

      open("second prompt");
      submit();

      if (settle === "resolve") {
        canceled.resolve("stale code");
      } else {
        canceled.reject(new Error("late failure"));
      }
      await Promise.resolve();
      expect(onError).not.toHaveBeenCalled();
      expect(view.state.doc.toString()).toBe("old code");
      expect(view.state.field(loadingState)).toBe(true);
      expect(input()?.value).toBe("second prompt");
      expect(isGenerating()).toBe(true);

      submit();
      expect(prompt).toHaveBeenCalledTimes(2);
      current.resolve("current code");
      await Promise.resolve();
      expect(view.state.doc.toString()).toBe("current code");
      expect(view.state.field(loadingState)).toBe(false);
    },
  );

  it("aborts on destruction and clears the abandoned loading state on remount", async () => {
    const pending = Promise.withResolvers<string>();
    prompt.mockReturnValueOnce(pending.promise);
    open("rewrite this");
    submit();

    const state = view.state;
    view.destroy();
    expect(prompt.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    view = new EditorView({ parent: document.body, state });
    pending.resolve("stale code");
    await Promise.resolve();

    expect(view.state.doc.toString()).toBe("old code");
    expect(view.state.field(loadingState)).toBe(false);
    expect(input()?.value).toBe("rewrite this");
    expect(isGenerating()).toBe(false);
  });

  it("cancels when CodeMirror removes the prompt widget", async () => {
    const pending = Promise.withResolvers<string>();
    prompt.mockReturnValueOnce(pending.promise);
    view.dispatch({ changes: { from: 0, to: 8, insert: "first\nsecond\nthird" } });
    open("rewrite the second line", 6);
    submit();

    const replacement = Decoration.replace({ block: true }).range(0, 12);
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.decorations.of(Decoration.set([replacement])),
      ),
    });
    pending.resolve("stale code");
    await Promise.resolve();

    expect(input()).toBeNull();
    expect(prompt.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(view.state.field(loadingState)).toBe(false);
    expect(view.state.doc.toString()).toBe("first\nsecond\nthird");
  });

  it("submits with the prompt decoration installed on its own", async () => {
    view.setState(
      EditorState.create({
        doc: "old code",
        extensions: [
          optionsFacet.of({ prompt, onError }),
          inputState,
          inputValueState,
          loadingState,
          completionState,
          inputPromptDecoration,
        ],
      }),
    );
    prompt.mockResolvedValueOnce("new code");
    open("rewrite this");
    submit();
    await Promise.resolve();

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(view.state.doc.toString()).toBe("new code");
  });
});
