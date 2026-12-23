"use client";

/**
 * Makes the PDF, then hands the file to the device's share sheet or downloads it. Nothing is sent
 * automatically and no link to the statement is created.
 */
import * as React from "react";
import { Download, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface PdfRequest {
  dealerId: string;
  dealerName: string;
  from: string;
  to: string;
  expanded: string[];
}

type State = { kind: "working" } | { kind: "failed"; message: string } | { kind: "ready"; file: File; canShare: boolean };

async function makePdf(request: PdfRequest, signal: AbortSignal): Promise<File> {
  const response = await fetch(`/api/dealer-ledger/dealers/${encodeURIComponent(request.dealerId)}/pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: request.from, to: request.to, expanded: request.expanded }),
    signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `The PDF could not be made (error ${response.status}).`);
  }
  const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "ledger.pdf";
  return new File([await response.blob()], name, { type: "application/pdf" });
}

export function ShareDialog({ request, onClose }: { request: PdfRequest | null; onClose: () => void }) {
  const [state, setState] = React.useState<State>({ kind: "working" });
  const [note, setNote] = React.useState("");
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    setState({ kind: "working" });
    setNote("");
    makePdf(request, controller.signal)
      .then((file) => setState({ kind: "ready", file, canShare: !!navigator.canShare?.({ files: [file] }) }))
      .catch((error: Error) => {
        if (!controller.signal.aborted) setState({ kind: "failed", message: error.message });
      });
    return () => controller.abort();
  }, [request, attempt]);

  const download = (file: File) => {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    setNote("Downloaded. To send it, open the chat in WhatsApp, choose Attach → Document and pick this file.");
  };
  const share = async (file: File) => {
    setNote("");
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (error) {
      setNote((error as Error).name === "AbortError"
        ? "Sharing was cancelled. Nothing was sent."
        : "This device could not share the file. Use Download, then attach it in WhatsApp.");
    }
  };

  return (
    <Dialog open={!!request} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Share statement</DialogTitle>
          <DialogDescription>
            {request && `${request.dealerName}, ${request.from.split("-").reverse().join("/")} to ${request.to.split("-").reverse().join("/")}`}
          </DialogDescription>
        </DialogHeader>
        {state.kind === "working" && <p role="status" className="text-sm text-muted-foreground">Making the PDF…</p>}
        {state.kind === "failed" && (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-destructive">{state.message}</p>
            <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </div>
        )}
        {state.kind === "ready" && (
          <div className="space-y-3">
            <p className="break-all text-sm">{state.file.name} · {Math.max(1, Math.round(state.file.size / 1024))} KB</p>
            {state.file.name.includes("_INCOMPLETE") && (
              <p className="text-sm text-amber-700">This statement is incomplete and says so on the PDF.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {state.canShare && (
                <Button onClick={() => share(state.file)}><Share2 className="mr-2 h-4 w-4" />Share PDF</Button>
              )}
              <Button variant={state.canShare ? "outline" : "default"} onClick={() => download(state.file)}>
                <Download className="mr-2 h-4 w-4" />Download PDF
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {state.canShare
                ? "Choose WhatsApp in the share list, then pick who to send it to."
                : "This browser cannot attach a file to WhatsApp directly. Download the PDF, then attach it in WhatsApp."}
            </p>
            {note && <p role="status" className="text-sm">{note}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
