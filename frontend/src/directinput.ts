// Accented letters (and any character the system input method composes by itself)
// on WebKitGTK / Linux. Ported from Brainy-Dev (packages/ui/src/components/inputDiretto.ts).
//
// With the system input method (GTK/IBus), WebKitGTK delivers an already composed
// letter ("è") outside a key's own filter: it synthesises a keydown with keyCode 229
// and, IN THE SAME TASK, an `input` (insertFromComposition) and a `compositionend`,
// WITHOUT a `compositionstart`. xterm.js handles both events and also re-reads its
// hidden textarea, so the letter is sent twice; and at the 229 keydown xterm takes a
// snapshot of the textarea and compares it on the next tick
// (CompositionHelper._handleAnyTextareaChanges): finding it shorter, it sends DEL.
// That is the doubled letters and stray spaces.
//
// A "direct" input is recognised by the 229 keydown that opens it (not by the text
// being non-ASCII: an input after a real key, like space or a capital, xterm already
// sends from keypress) and is sent ONCE with Terminal.input. The hidden textarea is
// NOT emptied but put back as it was before the key: emptying it when it already
// held something (a space, a capital, a selection) triggered xterm's DEL, which
// deleted the letter just sent. A real composition (Chinese, Japanese, Korean IMEs;
// dead keys: there IS a compositionstart) stays entirely with xterm, which shows the
// provisional text.

import type {Terminal} from "@xterm/xterm";

type WithInput = Pick<Terminal, "input" | "textarea">;

/** Installs the fix on the element xterm was opened in; returns a function removing it. */
export function fixDirectInput(t: WithInput, root: HTMLElement): () => void {
    let composing = false;
    let before: string | null = null; // the textarea at the 229 keydown; null = no direct input under way
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const box = () => t.textarea ?? null;

    const onKeyDown = (e: Event) => {
        const c = box();
        if (c === null || e.target !== c) return;
        clearTimeout(expiry);
        before = (e as KeyboardEvent).keyCode === 229 && !composing ? c.value : null;
        // The input and compositionend of a direct input come in the same task as
        // the 229 keydown: after it, the snapshot no longer applies.
        if (before !== null) expiry = setTimeout(() => (before = null), 0);
    };
    const onCompositionStart = (e: Event) => {
        if (e.target !== box()) return;
        composing = true;
        before = null;
    };
    const onInput = (e: Event) => {
        const c = box();
        if (c === null || e.target !== c || composing || before === null) return;
        const ev = e as InputEvent;
        // WebKitGTK calls this commit insertFromComposition; other engines insertText.
        if (ev.inputType !== "insertText" && ev.inputType !== "insertCompositionText" && ev.inputType !== "insertFromComposition") return;
        if (typeof ev.data !== "string" || ev.data === "") return;
        ev.stopPropagation(); // xterm never sees it: it is sent once, here
        t.input(ev.data, true);
        c.value = before; // as before the key: xterm's deferred comparison finds no change (no double, no DEL)
    };
    const onCompositionEnd = (e: Event) => {
        const c = box();
        if (c === null || e.target !== c) return;
        if (composing) {
            composing = false; // a real composition: xterm closes it
            return;
        }
        if (before === null) return;
        e.stopPropagation(); // a direct input's compositionend carries nothing xterm should send
        c.value = before;
    };

    // Capture phase on the container: before the listeners xterm puts on its textarea.
    root.addEventListener("keydown", onKeyDown, true);
    root.addEventListener("compositionstart", onCompositionStart, true);
    root.addEventListener("input", onInput, true);
    root.addEventListener("compositionend", onCompositionEnd, true);
    return () => {
        clearTimeout(expiry);
        root.removeEventListener("keydown", onKeyDown, true);
        root.removeEventListener("compositionstart", onCompositionStart, true);
        root.removeEventListener("input", onInput, true);
        root.removeEventListener("compositionend", onCompositionEnd, true);
    };
}
