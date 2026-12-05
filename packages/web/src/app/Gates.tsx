// Said once, at the top of the page, rather than as a failure on every panel: the core is not answering, or it
// wants the key this tab does not hold. The key is the per-launch token `githubai serve` printed (it rides in the
// link's #fragment and lands in this tab's sessionStorage) or the operator's access key on a network bind; it is
// typed into a password field, kept in this tab only and never shown again (constitution I4).
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { getTransport } from "../api/client";
import { useSession } from "../api/hooks";
import type { HttpTransport } from "../api/transport";
import { Banner } from "../components/page";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { when } from "../lib/format";

export function ConnectionLost() {
  const session = useSession();
  const err = session.error as { status?: number } | null;
  if (!session.isError || err?.status !== 0) return null;
  return (
    <Banner tone="warn" title="The githubai core is not answering">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {session.dataUpdatedAt ? `Last heard from ${when(new Date(session.dataUpdatedAt).toISOString())}. ` : ""}
          Pages keep showing what they last read, and this clears by itself when it answers again.
        </span>
        <Button size="xs" variant="outline" disabled={session.isFetching} onClick={() => void session.refetch()}>
          Retry now
        </Button>
      </div>
    </Banner>
  );
}

export function AccessKeyGate() {
  const session = useSession();
  const qc = useQueryClient();
  const id = useId();
  const [value, setValue] = useState("");
  const transport = getTransport();
  const err = session.error as { status?: number; code?: string } | null;
  if (transport.kind !== "http" || !session.isError || err?.status !== 401) return null;
  const http = transport as HttpTransport;
  const held = http.hasAccessKey();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    http.setAccessKey(value);
    setValue("");
    void qc.invalidateQueries();
  };
  return (
    <Banner tone="warn" title={held ? "This key was not accepted" : "This githubai wants its key"}>
      <p className="mb-2">
        Open the link <code className="font-mono">githubai serve</code> printed (it carries the key after the #), or
        paste the key here. On a server that is shared, the key is the operator's access key. It stays in this tab only.
      </p>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="sr-only">
          Key
        </label>
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.currentTarget.value)}
          className="w-full max-w-80"
          placeholder="Key"
        />
        <Button type="submit" size="sm" disabled={!value.trim()}>
          Use this key
        </Button>
      </form>
    </Banner>
  );
}
