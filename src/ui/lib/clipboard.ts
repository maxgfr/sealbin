/** Copying, with the toast that says what really happened. */
import { toast } from "../components/Toast";

/** For browsers and in-app views that refuse the clipboard API: select a hidden field and copy. */
function copyFromField(text: string): boolean {
  const field = document.createElement("textarea");
  const focused = document.activeElement;
  field.value = text;
  field.readOnly = true;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  try {
    field.select();
    return document.execCommand("copy");
  } catch {
    // Same outcome as a refusal: the caller says so.
    return false;
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

/** Copies `text` and says so; false, with an error toast, when the browser refused. */
export async function copyText(text: string, what: string): Promise<boolean> {
  let copied: boolean;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    copied = copyFromField(text);
  }
  if (copied) toast(`${what} copied`);
  else toast("Could not copy: the browser refused. Select the text and copy it by hand.", "error");
  return copied;
}
