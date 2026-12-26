// One place to hand over files: drop them anywhere on the page, or choose
// them. Works with the keyboard and on a phone. A file dropped beside the
// box is taken too, so the browser never opens it and leaves the app.
import { useEffect, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { api } from "./api";
import type { PdfReader } from "./statement";

export const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** A PDF is opened by this app's own server, which keeps nothing of it. */
export const readPdf: PdfReader = async (bytes, password) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32_768) text += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return api.readPdf({ base64: btoa(text), password: password ?? "" });
};

export function FileDrop({ label, hint, accept, multiple = false, onFiles, onError }: {
  label: string; hint: string; accept: string; multiple?: boolean;
  onFiles: (files: File[]) => void; onError: (text: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const take = (list: FileList | null | undefined): void => {
    const files = Array.from(list ?? []).slice(0, multiple ? 20 : 1);
    const big = files.filter((f) => f.size > MAX_FILE_BYTES);
    if (big.length > 0) onError(`${big[0]!.name} is larger than 8 MB, which is too large for a statement.`);
    const fine = files.filter((f) => f.size <= MAX_FILE_BYTES);
    if (fine.length > 0) onFiles(fine);
  };
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const isFile = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const drag = (e: DragEvent): void => {
      if (!isFile(e)) return;
      e.preventDefault();
      setOver(true);
      clearTimeout(leaving);
      leaving = setTimeout(() => setOver(false), 250);
    };
    const drop = (e: DragEvent): void => {
      if (!isFile(e)) return;
      e.preventDefault();
      setOver(false);
      latest.current(e.dataTransfer?.files);
    };
    window.addEventListener("dragover", drag);
    window.addEventListener("drop", drop);
    return () => { clearTimeout(leaving); window.removeEventListener("dragover", drag); window.removeEventListener("drop", drop); };
  }, []);
  return (
    <div className={`flex flex-col items-center gap-2 rounded-card border-2 border-dashed px-4 py-6 text-center transition-colors ${over ? "border-primary bg-primary-container" : "border-outline bg-surface-subtle"}`}>
      <FileUp size={24} aria-hidden className="text-on-surface-muted" />
      <p className="t-body text-on-surface max-[899px]:hidden">{over ? "Let go to add it" : label}</p>
      <button type="button" onClick={() => input.current?.click()}
        className="t-label inline-flex min-h-11 items-center rounded-control border border-outline bg-surface px-4 text-on-surface hover:bg-surface-muted">
        {multiple ? "Choose files" : "Choose a file"}
      </button>
      <p className="t-body-sm text-on-surface-muted">{hint}</p>
      <input ref={input} type="file" accept={accept} multiple={multiple} className="sr-only" tabIndex={-1} aria-label={label}
        onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
    </div>
  );
}
