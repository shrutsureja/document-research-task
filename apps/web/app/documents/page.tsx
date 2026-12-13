"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import type { PublicUser } from "@app/shared";
import { getMe, logOut } from "@/lib/api";

type State = { kind: "loading" } | { kind: "ready"; user: PublicUser } | { kind: "error"; message: string };

export default function DocumentsPage(): ReactNode {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    getMe()
      .then((user) => {
        if (user) setState({ kind: "ready", user });
        else router.replace("/login/");
      })
      .catch(() => setState({ kind: "error", message: "Couldn't load your account. Please refresh." }));
  }, [router]);

  async function onLogout(): Promise<void> {
    try {
      await logOut();
    } finally {
      router.replace("/login/");
    }
  }

  if (state.kind === "loading") return <p className="p-6 text-sm text-slate-500">Loading…</p>;
  if (state.kind === "error")
    return (
      <p role="alert" className="p-6 text-sm text-red-700">
        {state.message}
      </p>
    );

  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <span className="font-semibold">Document research</span>
        <div className="flex items-center gap-4 text-sm">
          <span className="text-slate-600">{state.user.email}</span>
          <button
            type="button"
            onClick={() => {
              void onLogout();
            }}
            className="rounded-md border border-slate-300 px-3 py-1.5 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-10">
        <h1 className="mb-2 text-xl font-semibold">Your documents</h1>
        <p className="text-sm text-slate-600">Uploading and asking questions come next. You are signed in.</p>
      </main>
    </div>
  );
}
