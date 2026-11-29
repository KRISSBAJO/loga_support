import { Paperclip } from "lucide-react";
import { useRef, useState } from "react";
import { ApiError } from "./api.ts";

// Attachments, shared by the agent desk and the customer help center. Each
// surface supplies its own upload and link functions and its own wording.

export interface Attachment {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  scan_status: "pending" | "clean" | "quarantined";
}

export interface AttachmentLabels {
  add: string;
  uploading: string;
  checking: string;
  blocked: string;
  remove: string;
  failed: string;
}

export const ACCEPTED_FILES = "image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain";

/** Sends a file as the raw request body, the way the upload endpoints expect it. */
export async function uploadFile(path: string, file: File, headers: Record<string, string> = {}): Promise<Attachment> {
  const response = await fetch(`${path}?filename=${encodeURIComponent(file.name)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { ...headers, "content-type": "application/octet-stream" },
    body: file,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(response.status, error?.code ?? "unknown", error?.message ?? "");
  }
  return payload as Attachment;
}

function size(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Files chosen for the message being written. */
export function useUploads(upload: (file: File) => Promise<Attachment>) {
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(chosen: FileList | null) {
    if (!chosen || chosen.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of [...chosen]) {
        const stored = await upload(file);
        setFiles((current) => [...current, stored]);
      }
    } catch (caught) {
      // The server's message says exactly why: too large, wrong type.
      setError(caught instanceof ApiError && caught.message ? caught.message : "");
    } finally {
      setUploading(false);
    }
  }

  return {
    files,
    uploading,
    error,
    add,
    remove: (id: string) => setFiles((current) => current.filter((file) => file.id !== id)),
    clear: () => setFiles([]),
  };
}

export function AttachButton(props: { labels: AttachmentLabels; uploading: boolean; onPick: (files: FileList | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPTED_FILES}
        className="hidden"
        onChange={(event) => {
          props.onPick(event.target.files);
          event.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={props.uploading}
        onClick={() => input.current?.click()}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-muted transition-colors hover:bg-ink/5 hover:text-ink disabled:opacity-60"
      >
        <Paperclip size={14} aria-hidden="true" />
        {props.uploading ? props.labels.uploading : props.labels.add}
      </button>
    </>
  );
}

/**
 * Files on a message, or waiting to be sent. A file opens only once it has
 * been checked; opening asks the server for a short-lived download link.
 */
export function AttachmentList(props: {
  attachments: Attachment[];
  labels: AttachmentLabels;
  getLink: (id: string) => Promise<{ url: string }>;
  onRemove?: (id: string) => void;
}) {
  if (props.attachments.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-2">
      {props.attachments.map((file) => (
        <li key={file.id} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1 text-xs">
          {file.scan_status === "clean" ? (
            <button
              type="button"
              className="font-medium text-primary-ink underline-offset-2 hover:underline"
              onClick={() => void props.getLink(file.id).then(({ url }) => window.location.assign(url))}
            >
              {file.filename}
            </button>
          ) : (
            <span className="font-medium">{file.filename}</span>
          )}
          <span className="text-muted">{size(file.size_bytes)}</span>
          {file.scan_status === "pending" && <span className="text-muted">{props.labels.checking}</span>}
          {file.scan_status === "quarantined" && <span className="font-medium text-danger">{props.labels.blocked}</span>}
          {props.onRemove && (
            <button type="button" aria-label={`${props.labels.remove} ${file.filename}`} className="text-muted hover:text-danger" onClick={() => props.onRemove!(file.id)}>
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
