import { useLayoutEffect, useRef } from "react";

export const reduceMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// The dialog keeps its focus trap and backdrop until the exit transition finishes.
export function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  function close() {
    const dialog = ref.current;
    if (!dialog?.open || dialog.classList.contains("leaving")) return;
    if (reduceMotion() || !dialog.getAnimations) return dialog.close();
    dialog.classList.add("leaving");
    const animation = dialog.getAnimations().find((a) => "animationName" in a);
    if (!animation) return dialog.close();
    void animation.finished.then(
      () => dialog.close(),
      () => dialog.close(),
    );
  }
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const dismiss = (event: Event) => {
      event.preventDefault();
      close();
    };
    dialog.addEventListener("cancel", dismiss);
    window.addEventListener("imsit-back", dismiss);
    return () => {
      window.removeEventListener("imsit-back", dismiss);
      dialog.removeEventListener("cancel", dismiss);
      dialog.close();
    };
  }, []);
  return { ref, close };
}
