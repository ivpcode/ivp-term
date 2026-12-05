/** A small themed context menu: keyboard navigable, closes on Escape, blur or outside click. */

export type MenuItem =
    | {label: string; shortcut?: string; disabled?: boolean; hint?: string; danger?: boolean; run: () => unknown}
    | "-";

let open: {el: HTMLElement; close: () => void} | null = null;

export function closeMenu(): void {
    open?.close();
}

export function showMenu(x: number, y: number, items: MenuItem[], onClose?: () => void): void {
    closeMenu();
    const el = document.createElement("div");
    el.className = "ctx-menu";
    el.setAttribute("role", "menu");
    const buttons: HTMLButtonElement[] = [];

    for (const item of items) {
        if (item === "-") {
            if (el.lastElementChild && !el.lastElementChild.classList.contains("sep")) {
                const sep = document.createElement("div");
                sep.className = "sep";
                el.appendChild(sep);
            }
            continue;
        }
        const b = document.createElement("button");
        b.className = "ctx-item" + (item.danger ? " danger" : "");
        b.setAttribute("role", "menuitem");
        b.disabled = !!item.disabled;
        if (item.hint) b.title = item.hint;
        b.innerHTML = `<span class="ctx-label"></span><span class="ctx-key"></span>`;
        b.querySelector(".ctx-label")!.textContent = item.label;
        b.querySelector(".ctx-key")!.textContent = item.shortcut ?? "";
        b.onclick = () => {
            close();
            void item.run();
        };
        b.onmouseenter = () => b.focus({preventScroll: true});
        el.appendChild(b);
        if (!b.disabled) buttons.push(b);
    }
    if (el.lastElementChild?.classList.contains("sep")) el.lastElementChild.remove();

    document.body.appendChild(el);
    // Keep the menu on screen.
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;

    const onKey = (e: KeyboardEvent) => {
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "Escape") close();
        else if (e.key === "ArrowDown") buttons[(i + 1) % buttons.length]?.focus();
        else if (e.key === "ArrowUp") buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
        else if (e.key === "Enter" || e.key === " ") (document.activeElement as HTMLElement)?.click?.();
        else return;
        e.preventDefault();
        e.stopPropagation();
    };
    const onDown = (e: MouseEvent) => {
        if (!el.contains(e.target as Node)) close();
    };
    function close(): void {
        if (open?.el !== el) return;
        open = null;
        el.remove();
        document.removeEventListener("keydown", onKey, true);
        document.removeEventListener("mousedown", onDown, true);
        window.removeEventListener("blur", close);
        window.removeEventListener("resize", close);
        onClose?.();
    }
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    open = {el, close};
    buttons[0]?.focus({preventScroll: true});
}
